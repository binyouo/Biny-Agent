import assert from "node:assert/strict";
import { test } from "node:test";
import { appendLiveTimelineEvents, buildSessionTimeline, createSessionTimelineProjector } from "../src/presentation/sessionTimeline.js";
import type { AgentHostEvent } from "../src/runtime/agentEvents.js";

const base = { sessionId: "widget-session", runId: "widget-run", timestamp: "2026-10-04T00:00:00Z" };
const args = { title: "平方", description: "拖动滑块", html: '<input type="range"><output>4</output><script>window.value=4</script>' };

test("连续可视化快照只保留最新参数，增量投影与完整回放一致", () => {
  const history: Parameters<typeof buildSessionTimeline>[0] = [];
  let live: AgentHostEvent[] = [{ ...base, type: "message.user", messageId: "user", content: "可视化平方" }];
  const projection = createSessionTimelineProjector();
  for (let index = 0; index < 100; index++) {
    live = appendLiveTimelineEvents(live, [{ ...base, type: "tool.input", tool: "WidgetRenderer", toolCallId: "widget", args: { ...args, html: `<output>${index}</output>` } }]);
    assert.deepEqual(projection.update({ sessionId: base.sessionId, events: history, liveEvents: live }), buildSessionTimeline(history, live));
  }
  assert.equal(live.length, 2, "不积累重复的完整 HTML 快照");
  assert.equal((projection.update({ sessionId: base.sessionId, events: history, liveEvents: live })[0]?.tools[0]?.args as { html: string }).html, "<output>99</output>");
});
