import type { AgentHostEvent } from "../runtime/agentEvents.js";
import { readPersonalMainPointer } from "../runtime/personalMain.js";
import { readSessionEvents, readSessionHistoryPage } from "../session/events.js";
import type { SessionEvent } from "../session/recorder.js";
import { resolveSessionFile } from "../session/store.js";
import { toolDisplayName } from "../tools/presentation.js";
import { redactSecrets, redactSensitiveValue } from "../utils/secrets.js";
import { mergeLiveTimelineEvent, createSessionTimelineProjector, type TimelineTool, type TimelineTurn } from "../desktop/renderer/src/sessionTimeline.js";
import { collectSessionChanges, type SessionFileChange } from "../desktop/renderer/src/sessionChanges.js";
import { resolveSessionContextUsage, type ContextUsage } from "../desktop/renderer/src/usagePresentation.js";
import type { ContextBudgetStatus } from "../agent/context/types.js";
import { messageReactions, type MessageReaction } from "../session/reactions.js";

/** 手机端的轮次另带两条消息上的表情；桌面端从会话事件另算，不进共享的轮次结构。 */
export type RemoteTimelineTurn = TimelineTurn & { userReactions?: MessageReaction[]; assistantReactions?: MessageReaction[] };

const terminalEvents = new Set(["run.completed", "run.blocked", "run.incomplete", "run.cancelled", "run.aborted", "run.failed"]);
const flushDelayMs = 150;
const messageBudget = 768 * 1024;

export function compactTimelineValue<T>(value: T, maxString: number): T {
  const walk = (input: unknown): unknown => {
    if (typeof input === "string") return input.length > maxString ? `${input.slice(0, maxString)}\n…[已截断 ${input.length - maxString} 字符]` : input;
    if (Array.isArray(input)) return input.map(walk);
    if (input && typeof input === "object") return Object.fromEntries(Object.entries(input).map(([key, item]) => [key, walk(item)]));
    return input;
  };
  return walk(value) as T;
}

// 加密上限按 UTF-8 字节计算；按字符数估算时中文等多字节文本会超出上限，加密失败并关闭整条通道。
const jsonBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value));

/** 单条回复超出预算时逐级截断其中的字符串；未超出时原样返回。 */
export function fitRemoteValue<T>(value: T, budget = messageBudget): T {
  if (jsonBytes(value) <= budget) return value;
  for (const maxString of [8_000, 2_000, 500]) {
    const fitted = compactTimelineValue(value, maxString);
    if (jsonBytes(fitted) <= budget) return fitted;
  }
  return compactTimelineValue(value, 200);
}

interface CachedRedactedTool {
  status: TimelineTool["status"];
  args: unknown;
  result: unknown;
  updatesCount: number;
  error?: string;
  diff?: string;
  commandStdoutLen: number;
  commandStderrLen: number;
  permissionResolved?: boolean;
  children?: TimelineTool[];
  childCount: number;
  value: TimelineTool & { label: string };
}

interface CompactedToolEntry {
  value: TimelineTool;
  bytes: number;
}

const redactedToolCache = new WeakMap<TimelineTool, CachedRedactedTool>();
const compactedToolCache = new WeakMap<object, Map<number, CompactedToolEntry>>();

function isTerminalToolSnapshot(tool: TimelineTool): boolean {
  if (tool.status === "running" || tool.status === "waiting") return false;
  if (tool.children) {
    for (let i = 0; i < tool.children.length; i++) {
      if (!isTerminalToolSnapshot(tool.children[i]!)) return false;
    }
  }
  return true;
}

function sameChildrenRef(prev: TimelineTool[] | undefined, next: TimelineTool[] | undefined, prevCount: number): boolean {
  if (prev === next) return (next?.length ?? 0) === prevCount;
  if (!prev || !next || prev.length !== prevCount || next.length !== prevCount) return false;
  for (let i = 0; i < prevCount; i++) {
    if (prev[i] !== next[i]) return false;
  }
  return true;
}

function labelAndRedactTool(
  tool: TimelineTool,
  localMemo: Map<TimelineTool, TimelineTool & { label: string }>
): TimelineTool & { label: string } {
  const inTurn = localMemo.get(tool);
  if (inTurn) return inTurn;

  const terminal = isTerminalToolSnapshot(tool);
  const updatesCount = tool.updates?.length ?? 0;
  const commandStdoutLen = tool.command?.stdout.length ?? 0;
  const commandStderrLen = tool.command?.stderr.length ?? 0;
  const permissionResolved = tool.permission?.resolved;
  if (terminal) {
    const cached = redactedToolCache.get(tool);
    if (
      cached
      && cached.status === tool.status
      && cached.args === tool.args
      && cached.result === tool.result
      && cached.updatesCount === updatesCount
      && cached.error === tool.error
      && cached.diff === tool.diff
      && cached.commandStdoutLen === commandStdoutLen
      && cached.commandStderrLen === commandStderrLen
      && cached.permissionResolved === permissionResolved
      && sameChildrenRef(cached.children, tool.children, cached.childCount)
    ) {
      localMemo.set(tool, cached.value);
      return cached.value;
    }
  }

  const children = tool.children?.map(child => labelAndRedactTool(child, localMemo));
  const { children: _ignoredChildren, ...rest } = tool;
  const redactedRest = redactSensitiveValue({ ...rest, label: toolDisplayName(tool.tool) }) as TimelineTool & { label: string };
  const value: TimelineTool & { label: string } = children ? { ...redactedRest, children } : redactedRest;
  localMemo.set(tool, value);
  if (terminal) {
    redactedToolCache.set(tool, {
      status: tool.status,
      args: tool.args,
      result: tool.result,
      updatesCount,
      error: tool.error,
      diff: tool.diff,
      commandStdoutLen,
      commandStderrLen,
      permissionResolved,
      children: tool.children ? [...tool.children] : undefined,
      childCount: tool.children?.length ?? 0,
      value
    });
  }
  return value;
}

function labelAndRedactTurn(turn: TimelineTurn): TimelineTurn {
  const localMemo = new Map<TimelineTool, TimelineTool & { label: string }>();
  const tools = turn.tools.map(tool => labelAndRedactTool(tool, localMemo));
  const steps = turn.steps.map(step => step.kind === "tool"
    ? { ...step, tool: labelAndRedactTool(step.tool, localMemo) }
    : redactSensitiveValue(step) as typeof step);
  const { tools: _ignoredTools, steps: _ignoredSteps, ...rest } = turn;
  const redactedRest = redactSensitiveValue(rest) as Omit<TimelineTurn, "tools" | "steps">;
  return { ...redactedRest, tools, steps };
}

function compactRedactedTool(tool: TimelineTool, maxString: number): CompactedToolEntry {
  let byBudget = compactedToolCache.get(tool);
  const cached = byBudget?.get(maxString);
  if (cached) return cached;
  const value = compactTimelineValue(tool, maxString);
  const entry: CompactedToolEntry = { value, bytes: jsonBytes(value) };
  if (!byBudget) {
    byBudget = new Map();
    compactedToolCache.set(tool, byBudget);
  }
  byBudget.set(maxString, entry);
  return entry;
}

function compactRedactedTurn(turn: TimelineTurn, maxString: number): { turn: TimelineTurn; bytes: number } {
  const toolEntries = turn.tools.map(tool => compactRedactedTool(tool, maxString));
  const tools = toolEntries.map(entry => entry.value);
  let toolArrayBytes = toolEntries.length > 1 ? toolEntries.length - 1 : 0;
  for (let i = 0; i < toolEntries.length; i++) toolArrayBytes += toolEntries[i]!.bytes;

  let stepToolDeltaBytes = 0;
  const steps: TimelineTurn["steps"] = new Array(turn.steps.length);
  const shellSteps: unknown[] = new Array(turn.steps.length);
  for (let i = 0; i < turn.steps.length; i++) {
    const step = turn.steps[i]!;
    if (step.kind === "tool") {
      const entry = compactRedactedTool(step.tool, maxString);
      steps[i] = { ...step, tool: entry.value };
      // shell 中用 null (4 bytes) 占位，精确字节差为 entry.bytes - 4，避免每次 flush 重复 JSON.stringify 已完成工具。
      shellSteps[i] = { ...step, tool: null };
      stepToolDeltaBytes += entry.bytes - 4;
    } else {
      const compactedStep = compactTimelineValue(step, maxString);
      steps[i] = compactedStep;
      shellSteps[i] = compactedStep;
    }
  }
  const { tools: _ignoredTools, steps: _ignoredSteps, ...rest } = turn;
  const compactedRest = compactTimelineValue(rest, maxString);
  const shellBytes = jsonBytes({ ...compactedRest, tools: [], steps: shellSteps });
  return {
    turn: { ...compactedRest, tools, steps },
    bytes: shellBytes + toolArrayBytes + stepToolDeltaBytes
  };
}

export function fitTimelineTurns(input: TimelineTurn[], budget = messageBudget): TimelineTurn[] {
  const last = input.at(-1);
  if (!last) return [];
  const newest = labelAndRedactTurn(last);
  for (const maxString of [8_000, 2_000, 500]) {
    const newestCompacted = compactRedactedTurn(newest, maxString);
    // 外层数组 "[]" 占 2 字节，每多加一轮增加 1 字节逗号和该轮 JSON 字节数。
    let bytes = 2 + newestCompacted.bytes;
    if (bytes > budget) continue;
    const fitted = [newestCompacted.turn];
    for (let index = input.length - 2; index >= 0; index--) {
      const older = labelAndRedactTurn(input[index]!);
      const compacted = compactRedactedTurn(older, maxString);
      bytes += 1 + compacted.bytes;
      if (bytes > budget) break;
      fitted.push(compacted.turn);
    }
    return fitted.reverse();
  }
  return [compactRedactedTurn(newest, 200).turn];
}

type UsageInput = Parameters<typeof resolveSessionContextUsage>[0];

export interface RemoteSessionTimeline {
  /**
   * 最近 count 轮，或 `before` 指定轮次之前的 count 轮；首次调用时读取已落盘事件。
   * `hasEarlier` 按预算裁剪后的实际起点计算，裁掉的较早轮次留给下一页。
   */
  read(count: number, before?: string): Promise<{ turns: TimelineTurn[]; total: number; hasEarlier: boolean }>;
  /** 在整条对话当前显示的消息里找一段文字（不分大小写），从新到旧。 */
  find(query: string): Promise<{ hits: RemoteTimelineHit[]; total: number }>;
  /** 整条对话写过或编辑过的文件，最近改动的在前。 */
  changes(): Promise<SessionFileChange[]>;
  /** 上下文用了多少，与桌面端同一算法；还没有用量时为 undefined。 */
  usage(info: UsageInput["runtimeInfo"], models: UsageInput["models"]): Promise<ContextUsage | undefined>;
  observe(event: AgentHostEvent): void;
  close(): void;
}

export interface RemoteTimelineHit {
  /** 所在轮次：它的 userMessageId、assistantMessageId 或 id，手机据此翻到那一轮。 */
  turn: string;
  /** 轮次里的哪一段；命中本轮第一句用户消息时没有。 */
  step?: string;
  role: "user" | "assistant";
  excerpt: string;
  time?: string;
}

const maxHits = 200;
const excerptLead = 24;
const excerptLength = 120;

/** 命中处前后的一小段文字，合并成一行。 */
export function timelineExcerpt(text: string, at: number, length: number): string {
  const start = Math.max(0, at - excerptLead);
  const excerpt = text.slice(start, start + excerptLength + length).replace(/\s+/gu, " ").trim();
  return start > 0 ? `…${excerpt}` : excerpt;
}

export function findInTimeline(turns: readonly TimelineTurn[], query: string): { hits: RemoteTimelineHit[]; total: number } {
  const needle = query.toLowerCase();
  const hits: RemoteTimelineHit[] = [];
  let total = 0;
  for (const turn of [...turns].reverse()) {
    const parts: Array<Pick<RemoteTimelineHit, "role" | "step"> & { text: string }> = [];
    // 定时触发的轮次，用户消息是内部提示词，手机上不显示。
    if (!turn.automated && !turn.notice) parts.push({ role: "user", text: turn.user });
    for (const step of turn.steps) if (step.kind === "user" || step.kind === "assistant") parts.push({ role: step.kind, step: step.id, text: step.content });
    if (!turn.steps.some(step => step.kind === "assistant")) parts.push({ role: "assistant", text: turn.assistant });
    for (const part of parts.reverse()) {
      if (!part.text.toLowerCase().includes(needle)) continue;
      // 在脱敏后的文字里再找一次：被遮住的内容既不返回，也不能靠查找试出来。
      const text = redactSecrets(part.text);
      const at = text.toLowerCase().indexOf(needle);
      if (at < 0) continue;
      total += 1;
      if (hits.length >= maxHits) continue;
      hits.push({ turn: turn.userMessageId ?? turn.assistantMessageId ?? turn.id, step: part.step, role: part.role,
        excerpt: timelineExcerpt(text, at, query.length), time: turn.timestamp });
    }
  }
  return { hits, total };
}

export function createRemoteSessionTimeline(workspaceRoot: string, sessionId: string, push: (turn: TimelineTurn) => void): RemoteSessionTimeline {
  const projector = createSessionTimelineProjector();
  let events: SessionEvent[] | undefined;
  let earlierCursor: string | undefined;
  let paged = false;
  let liveEvents: AgentHostEvent[] = [];
  let loading: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let firstAnswerRunId: string | undefined;
  let liveBudget: ContextBudgetStatus | undefined;
  let closed = false;
  let cachedReactionEvents: SessionEvent[] | undefined;
  let cachedReactions = new Map<string, MessageReaction[]>();
  let cachedCompleteKey: { events: SessionEvent[] | undefined; liveCount: number; lastLive: AgentHostEvent | undefined } | undefined;
  let cachedCompleteTurns: TimelineTurn[] | undefined;

  const reactionsFor = (source: SessionEvent[]): Map<string, MessageReaction[]> => {
    if (source === cachedReactionEvents) return cachedReactions;
    cachedReactionEvents = source;
    cachedReactions = messageReactions(source);
    return cachedReactions;
  };
  const decorateTurn = (turn: TimelineTurn, reactions: Map<string, MessageReaction[]>): RemoteTimelineTurn => {
    const id = paged ? (turn.userMessageId ?? turn.assistantMessageId) : undefined;
    const normalized = id && turn.id.startsWith("history-") ? { ...turn, id: `history:${id}` } : turn;
    if (!reactions.size) return normalized;
    const userReactions = normalized.userMessageId ? reactions.get(normalized.userMessageId) : undefined;
    const assistantReactions = normalized.assistantMessageId ? reactions.get(normalized.assistantMessageId) : undefined;
    return userReactions || assistantReactions ? { ...normalized, userReactions, assistantReactions } : normalized;
  };
  const reload = (): Promise<void> => {
    const current = (async () => {
      if (await readPersonalMainPointer(workspaceRoot) === sessionId) {
        const page = await readSessionHistoryPage(workspaceRoot, sessionId);
        events = page.events;
        earlierCursor = page.earlierCursor;
        paged = true;
      } else {
        events = await readSessionEvents(await resolveSessionFile(workspaceRoot, sessionId));
        earlierCursor = undefined;
        paged = false;
      }
      cachedCompleteKey = undefined;
      cachedCompleteTurns = undefined;
    })();
    loading = current;
    void current.catch(() => undefined).finally(() => { if (loading === current) loading = undefined; });
    return current;
  };
  const project = (): RemoteTimelineTurn[] => {
    const currentEvents = events ?? [];
    const projected = projector.update({ sessionId, events: currentEvents, liveEvents });
    const reactions = reactionsFor(currentEvents);
    if (!paged && !reactions.size) return projected;
    return projected.map(turn => decorateTurn(turn, reactions));
  };
  const projectLast = (): RemoteTimelineTurn | undefined => {
    const currentEvents = events ?? [];
    const projected = projector.update({ sessionId, events: currentEvents, liveEvents });
    const last = projected.at(-1);
    return last ? decorateTurn(last, reactionsFor(currentEvents)) : undefined;
  };
  /** 主对话按页读取；查找和改动汇总要看完整记录，临时投影一次，不改动已读到的页。 */
  const complete = async (): Promise<TimelineTurn[]> => {
    if (!events) await (loading ?? reload());
    if (earlierCursor === undefined) return project();
    const lastLive = liveEvents.at(-1);
    if (cachedCompleteTurns && cachedCompleteKey
      && cachedCompleteKey.events === events
      && cachedCompleteKey.liveCount === liveEvents.length
      && cachedCompleteKey.lastLive === lastLive) {
      return cachedCompleteTurns;
    }
    const allEvents = await readSessionEvents(await resolveSessionFile(workspaceRoot, sessionId));
    const projected = createSessionTimelineProjector().update({ sessionId, events: allEvents, liveEvents });
    cachedCompleteKey = { events, liveCount: liveEvents.length, lastLive: liveEvents.at(-1) };
    cachedCompleteTurns = projected;
    return projected;
  };
  const flush = (): void => {
    timer = undefined;
    if (closed || !events) return;
    const last = projectLast();
    if (last) push(fitTimelineTurns([last])[0]!);
  };
  const schedule = (immediate = false): void => {
    if (closed) return;
    if (immediate) { if (timer) clearTimeout(timer); flush(); return; }
    timer ??= setTimeout(flush, flushDelayMs);
  };
  return {
    async read(count, before) {
      if (!events) await (loading ?? reload());
      let turns = project();
      const endIndex = (): number => before === undefined ? turns.length : turns.findIndex(turn => turn.id === before || turn.userMessageId === before);
      let end = endIndex();
      if (earlierCursor && end >= 0 && end < count) {
        const prepended: SessionEvent[][] = [];
        let snapshot = events;
        let currentCursor: string | undefined = earlierCursor;
        let needed = count - end;
        while (currentCursor && needed > 0) {
          const page = await readSessionHistoryPage(workspaceRoot, sessionId, currentCursor);
          if (closed || snapshot !== events) throw new Error("Earlier turns changed. Reload the session.");
          prepended.push(page.events);
          currentCursor = page.earlierCursor;
          // 粗略估算已补足的轮数；不够时下面会按实际投影结果继续补读。
          let pageUsers = 0;
          for (const item of page.events) if (item.type === "user_message" && !item.auditOnly) pageUsers++;
          needed -= Math.max(1, pageUsers);
        }
        if (prepended.length) {
          events = [...prepended.reverse().flat(), ...(events ?? [])];
          earlierCursor = currentCursor;
          cachedCompleteKey = undefined;
          cachedCompleteTurns = undefined;
          turns = project();
          end = endIndex();
        }
        while (earlierCursor && end >= 0 && end < count) {
          snapshot = events;
          const page = await readSessionHistoryPage(workspaceRoot, sessionId, earlierCursor);
          if (closed || snapshot !== events) throw new Error("Earlier turns changed. Reload the session.");
          events = [...page.events, ...(events ?? [])];
          earlierCursor = page.earlierCursor;
          turns = project();
          end = endIndex();
        }
      }
      if (end < 0) throw new Error("Earlier turns changed. Reload the session.");
      const fitted = fitTimelineTurns(turns.slice(Math.max(0, end - count), end));
      return { turns: fitted, total: turns.length, hasEarlier: earlierCursor !== undefined || end - fitted.length > 0 };
    },
    async find(query) { return findInTimeline(await complete(), query); },
    async changes() { return collectSessionChanges(await complete()); },
    async usage(info, models) {
      if (!events) await (loading ?? reload());
      return resolveSessionContextUsage({ sessionId, document: { session: { id: sessionId }, events: events ?? [] }, runtimeInfo: info, models, liveBudget });
    },
    observe(event) {
      if (closed) return;
      if (event.type === "context.updated" || event.type === "compact.completed") liveBudget = event.context.budget;
      // 表情由客户端按推送更新；这里只重读落盘事件，下次读取时带上。
      if (event.type === "message.reactions") { void reload().catch(() => undefined); return; }
      const merged = mergeLiveTimelineEvent(liveEvents.at(-1), event);
      if (merged) liveEvents[liveEvents.length - 1] = merged;
      else liveEvents.push(event);
      if (terminalEvents.has(event.type)) {
        const settled = liveEvents.length;
        void reload().then(() => { liveEvents = liveEvents.slice(settled); schedule(true); }, () => schedule());
        return;
      }
      if (event.type === "assistant.delta" && event.content && event.runId !== firstAnswerRunId) {
        firstAnswerRunId = event.runId;
        if (events) schedule(true);
        else void (loading ?? reload()).then(() => schedule(true), () => undefined);
        return;
      }
      if (!events && !loading) void reload().then(() => schedule(), () => undefined);
      schedule();
    },
    close() {
      closed = true;
      if (timer) clearTimeout(timer);
      timer = undefined;
    }
  };
}
