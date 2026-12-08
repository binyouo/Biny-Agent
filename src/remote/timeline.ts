import type { AgentHostEvent } from "../runtime/agentEvents.js";
import { readSessionEvents } from "../session/events.js";
import type { SessionEvent } from "../session/recorder.js";
import { resolveSessionFile } from "../session/store.js";
import { toolDisplayName } from "../tools/presentation.js";
import { redactSensitiveValue } from "../utils/secrets.js";
import { appendLiveTimelineEvents, createSessionTimelineProjector, type TimelineTool, type TimelineTurn } from "../desktop/renderer/src/sessionTimeline.js";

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

function labelTool(tool: TimelineTool): TimelineTool & { label: string } {
  return { ...tool, label: toolDisplayName(tool.tool), children: tool.children?.map(labelTool) };
}

function labelTimelineTurn(turn: TimelineTurn): TimelineTurn {
  return { ...turn, tools: turn.tools.map(labelTool),
    steps: turn.steps.map(step => step.kind === "tool" ? { ...step, tool: labelTool(step.tool) } : step) };
}

export function fitTimelineTurns(input: TimelineTurn[], budget = messageBudget): TimelineTurn[] {
  const last = input.at(-1);
  if (!last) return [];
  const newest = redactSensitiveValue(labelTimelineTurn(last)) as TimelineTurn;
  for (const maxString of [8_000, 2_000, 500]) {
    const fitted = [compactTimelineValue(newest, maxString)];
    let bytes = jsonBytes(fitted);
    if (bytes > budget) continue;
    // 只保留连续的最近轮次。数组已有方括号，每加入一轮只多一个逗号和该轮的 JSON。
    for (let index = input.length - 2; index >= 0; index--) {
      const older = redactSensitiveValue(labelTimelineTurn(input[index]!)) as TimelineTurn;
      const turn = compactTimelineValue(older, maxString);
      bytes += 1 + jsonBytes(turn);
      if (bytes > budget) break;
      fitted.push(turn);
    }
    return fitted.reverse();
  }
  return [compactTimelineValue(newest, 200)];
}

export interface RemoteSessionTimeline {
  /**
   * 最近 count 轮，或 `before` 指定轮次之前的 count 轮；首次调用时读取已落盘事件。
   * `hasEarlier` 按预算裁剪后的实际起点计算，裁掉的较早轮次留给下一页。
   */
  read(count: number, before?: string): Promise<{ turns: TimelineTurn[]; total: number; hasEarlier: boolean }>;
  observe(event: AgentHostEvent): void;
  close(): void;
}

export function createRemoteSessionTimeline(workspaceRoot: string, sessionId: string, push: (turn: TimelineTurn) => void): RemoteSessionTimeline {
  const projector = createSessionTimelineProjector();
  let events: SessionEvent[] | undefined;
  let liveEvents: AgentHostEvent[] = [];
  let loading: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let firstAnswerRunId: string | undefined;
  let closed = false;
  const reload = (): Promise<void> => {
    const current = (async () => { events = await readSessionEvents(await resolveSessionFile(workspaceRoot, sessionId)); })();
    loading = current;
    void current.catch(() => undefined).finally(() => { if (loading === current) loading = undefined; });
    return current;
  };
  const project = (): TimelineTurn[] => projector.update({ sessionId, events: events ?? [], liveEvents });
  const flush = (): void => {
    timer = undefined;
    if (closed || !events) return;
    const last = project().at(-1);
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
      const turns = project();
      // 较早的轮次都已落盘，id 稳定；按 id 或用户消息 id 定位，找不到说明记录已变化，由客户端整页重读。
      const end = before === undefined ? turns.length : turns.findIndex(turn => turn.id === before || turn.userMessageId === before);
      if (end < 0) throw new Error("Earlier turns changed. Reload the session.");
      const fitted = fitTimelineTurns(turns.slice(Math.max(0, end - count), end));
      return { turns: fitted, total: turns.length, hasEarlier: end - fitted.length > 0 };
    },
    observe(event) {
      if (closed) return;
      liveEvents = appendLiveTimelineEvents(liveEvents, [event]);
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
