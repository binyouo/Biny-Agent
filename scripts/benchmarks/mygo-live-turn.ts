// 量一帧流式更新在适配器里的耗时：长回合已有许多工具，回复每来一小段就重算一次画面。
// 用法：node --import tsx scripts/benchmarks/mygo-live-turn.ts
import { BridgeSessionView } from "../../src/desktop/bridge/sessionView.js";
import type { DesktopSessionDocument } from "../../src/desktop/protocol.js";
import type { AgentHostEvent } from "../../src/runtime/agentEvents.js";
import type { SessionEvent } from "../../src/session/recorder.js";

const base = { sessionId: "s", runId: "r", timestamp: "2026-01-01T00:00:00.000Z" };
const output = "line of command output with some text\n".repeat(400);

function open(tools: number, history: number): BridgeSessionView {
  const events: SessionEvent[] = [];
  for (let n = 0; n < history; n += 1) {
    events.push({ type: "user_message", content: "问题", messageId: `u${String(n)}` });
    for (let k = 0; k < 5; k += 1) {
      const call = { tool: "Bash", toolCallId: `h${String(n)}-${String(k)}` };
      events.push({ type: "tool_call", ...call, args: { command: "ls" } }, { type: "tool_result", ...call, result: { exitCode: 0, stdout: output } });
    }
    events.push({ type: "assistant_message", content: "回答".repeat(200), messageId: `a${String(n)}` });
  }
  const liveEvents: AgentHostEvent[] = [{ ...base, type: "message.user", messageId: "live", content: "开始" }];
  for (let n = 0; n < tools; n += 1) {
    const call = { ...base, toolCallId: `t${String(n)}`, tool: "Bash" };
    liveEvents.push({ ...base, type: "reasoning.delta", content: "想一想下一步要检查什么。".repeat(20) },
      { ...call, type: "tool.started", args: { command: `echo ${String(n)}` }, display: { kind: "command", command: `echo ${String(n)}` } },
      { ...call, type: "tool.progress", update: { kind: "stdout", text: output } },
      { ...call, type: "tool.completed", result: { exitCode: 0, stdout: output }, durationMs: 5 });
  }
  const view = new BridgeSessionView("p", "s", 1, false);
  view.completeLoad({ session: { id: "s" }, events, liveEvents } as unknown as DesktopSessionDocument);
  return view;
}

const median = (values: number[]): number => values.sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
for (const [tools, history] of [[10, 20], [100, 20], [400, 20], [10, 400], [400, 400]] as const) {
  const view = open(tools, history);
  const context = { run: { runId: "r", messageId: "live" }, readOnly: false };
  const start = performance.now();
  view.frame(context, []);
  const first = performance.now() - start;
  const times: number[] = [];
  const states: number[] = [];
  for (let n = 0; n < 300; n += 1) {
    view.receive({ ...base, type: "assistant.delta", content: "流式输出的一小段。" });
    const before = performance.now();
    void view.changes().summaries;
    const middle = performance.now();
    const frame = view.frame(context, []);
    times.push(performance.now() - middle);
    states.push(middle - before);
    if (!frame?.append && n > 0) throw new Error("应当只追加正文");
  }
  console.log(JSON.stringify({ tools, history, openMs: +first.toFixed(1), changesMs: +median(states).toFixed(3), frameMs: +median(times).toFixed(3) }));
}
