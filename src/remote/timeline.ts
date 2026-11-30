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

function labelTool(tool: TimelineTool): TimelineTool & { label: string } {
  return { ...tool, label: toolDisplayName(tool.tool), children: tool.children?.map(labelTool) };
}

export function labelTimelineTurns(turns: TimelineTurn[]): TimelineTurn[] {
  return turns.map(turn => ({ ...turn, tools: turn.tools.map(labelTool),
    steps: turn.steps.map(step => step.kind === "tool" ? { ...step, tool: labelTool(step.tool) } : step) }));
}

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
  read(count: number): Promise<{ turns: TimelineTurn[]; total: number }>;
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
