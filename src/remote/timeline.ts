/**
 * 远程客户端的会话时间线：复用桌面端 `createSessionTimelineProjector`，把已落盘事件与实时事件
 * 投影成同一套 TimelineTurn（工具、思考、授权、diff 与指标），保证移动端与桌面端展示语义一致。
 *
 * 加密通道单条消息上限 1 MiB：发送前截断超长字符串，整体超出预算时丢弃最早的轮次。
 * TODO: sessionTimeline 目前位于桌面渲染层目录；移动端稳定后迁到 src/session，供两端共享。
 */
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

/** 截断超长字符串并标注截断量；只影响远程展示，不改变会话记录。 */
export function compactTimelineValue<T>(value: T, maxString: number): T {
  const walk = (input: unknown): unknown => {
    if (typeof input === "string") return input.length > maxString ? `${input.slice(0, maxString)}\n…[已截断 ${input.length - maxString} 字符]` : input;
    if (Array.isArray(input)) return input.map(walk);
    if (input && typeof input === "object") return Object.fromEntries(Object.entries(input).map(([key, item]) => [key, walk(item)]));
    return input;
  };
  return walk(value) as T;
}

/** 附上桌面端同一份工具显示名，原生客户端不再维护第二份名称表。 */
function labelTool(tool: TimelineTool): TimelineTool & { label: string } {
  return { ...tool, label: toolDisplayName(tool.tool), children: tool.children?.map(labelTool) };
}

export function labelTimelineTurns(turns: TimelineTurn[]): TimelineTurn[] {
  return turns.map(turn => ({ ...turn, tools: turn.tools.map(labelTool),
    steps: turn.steps.map(step => step.kind === "tool" ? { ...step, tool: labelTool(step.tool) } : step) }));
}

/** 按预算逐级收紧：先截字符串，仍超出则从最早的轮次开始丢弃，至少保留最后一轮。 */
export function fitTimelineTurns(input: TimelineTurn[], budget = messageBudget): TimelineTurn[] {
  const turns = labelTimelineTurns(input);
  for (const maxString of [8_000, 2_000, 500]) {
    let fitted = compactTimelineValue(redactSensitiveValue(turns) as TimelineTurn[], maxString);
    while (fitted.length > 1 && JSON.stringify(fitted).length > budget) fitted = fitted.slice(1);
    if (JSON.stringify(fitted).length <= budget) return fitted;
  }
  return compactTimelineValue(redactSensitiveValue(turns.slice(-1)) as TimelineTurn[], 200);
}

export interface RemoteSessionTimeline {
  /** 最近 count 轮；首次调用时读取已落盘事件。 */
  read(count: number): Promise<{ turns: TimelineTurn[]; total: number }>;
  /** 接收该会话的实时事件，合并后节流推送当前轮次。 */
  observe(event: AgentHostEvent): void;
  close(): void;
}

export function createRemoteSessionTimeline(workspaceRoot: string, sessionId: string, push: (turn: TimelineTurn) => void): RemoteSessionTimeline {
  const projector = createSessionTimelineProjector();
  let events: SessionEvent[] | undefined;
  let liveEvents: AgentHostEvent[] = [];
  let loading: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  // 落盘事件由 Host 写入；新回合开始和回合结束时重读，实时事件与历史的去重交给投影器。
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
    async read(count) {
      if (!events) await (loading ?? reload());
      const turns = project();
      return { turns: fitTimelineTurns(turns.slice(-count)), total: turns.length };
    },
    observe(event) {
      if (closed) return;
      liveEvents = appendLiveTimelineEvents(liveEvents, [event]);
      if (terminalEvents.has(event.type)) {
        // 与桌面端终态读取一致：重读落盘事件后丢弃已落盘的实时事件，只保留读取期间新到的部分。
        const settled = liveEvents.length;
        void reload().then(() => { liveEvents = liveEvents.slice(settled); schedule(true); }, () => schedule());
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
