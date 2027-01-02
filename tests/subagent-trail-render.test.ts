import assert from "node:assert/strict";
import test from "node:test";
import { buildSessionTimeline } from "../src/presentation/sessionTimeline.js";

test("child inbox evidence does not split the parent chat into invented human turns", () => {
  const timeline = buildSessionTimeline([
    { type: "user_message", messageId: "human", content: "inspect" },
    { type: "user_message", messageId: "worker:attempt:report", parentMessageId: "human", content: "Subagent notice", metadata: { source: "subagent" } },
    { type: "assistant_message", content: "inspection done", replyToMessageId: "human", slotId: "human" }
  ], []);
  assert.equal(timeline.length, 1);
  assert.equal(timeline[0]?.user, "inspect");
  assert.match(JSON.stringify(timeline), /inspection done/);
});
import { subagentTaskRunId } from "../src/presentation/subagentPresentation.js";

test("legacy failed tool events retain the deterministic TaskRun identity when the result contains only an error", () => {
  const timeline = buildSessionTimeline([
    { type: "user_message", messageId: "human", content: "delegate" },
    { type: "tool_call", tool: "Task", toolCallId: "call-hello", args: { task: "create hello.py" } },
    { type: "tool_result", tool: "Task", toolCallId: "call-hello", result: { error: "Subagent did not complete (stopReason=step_limit)." } }
  ], []);
  const tool = timeline[0]!.tools[0]!;
  assert.equal(subagentTaskRunId(tool, "parent"), "agent-task:parent:call-hello");
  assert.equal(subagentTaskRunId({ ...tool, id: "agent-task:parent:call-hello" }, "parent"), "agent-task:parent:call-hello");
  assert.equal(subagentTaskRunId({ ...tool, id: "history-tool-0" }, "parent"), undefined, "synthetic replay ids cannot identify a task");
  assert.equal(subagentTaskRunId({ ...tool, id: "agent-task:foreign:call-hello" }, "parent"), undefined);
  assert.equal(subagentTaskRunId(tool), undefined);
  assert.equal(subagentTaskRunId({ ...tool, result: { taskRunId: "explicit-task" } }, "parent"), "explicit-task");
});

test("hiding a child receipt preserves the canonical ancestor chain and both timeline builders", async () => {
  const events = [
    { type: "user_message", messageId: "human", content: "inspect" },
    { type: "agent_message", messageId: "step", parentMessageId: "human", message: { role: "assistant", content: [{ type: "text", text: "working" }] } },
    { type: "user_message", messageId: "worker:attempt:report", parentMessageId: "step", content: "child evidence", metadata: { source: "subagent" } },
    { type: "agent_message", messageId: "answer", parentMessageId: "worker:attempt:report", slotId: "human", replyToMessageId: "human", message: { role: "assistant", content: [{ type: "text", text: "inspection done" }] } },
    { type: "assistant_message", messageId: "answer", parentMessageId: "worker:attempt:report", slotId: "human", replyToMessageId: "human", content: "inspection done" }
  ] as Parameters<typeof buildSessionTimeline>[0];
  const timeline = buildSessionTimeline(events, []);
  assert.equal(timeline.length, 1); assert.equal(timeline[0]?.user, "inspect"); assert.equal(timeline[0]?.assistant, "inspection done");
  const { createSessionTimelineProjector } = await import("../src/presentation/sessionTimeline.js");
  assert.deepEqual(createSessionTimelineProjector().update({ sessionId: "parent", events, liveEvents: [] }), timeline);
});
