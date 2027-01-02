import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentHostEvent } from "../src/runtime/agentEvents.js";
import type { SessionEvent } from "../src/session/recorder.js";
import { createSessionTimelineProjector, type TimelineTool } from "../src/presentation/sessionTimeline.js";
import { createInspectorSessionProjector } from "../src/presentation/inspectorSessionProjection.js";

test("inspector reuses tool and file projections for text deltas and publishes real data changes", () => {
  const project = createInspectorSessionProjector();
  const timeline = createSessionTimelineProjector();
  const base = { sessionId: "inspector", runId: "run", timestamp: "2026-11-14T00:00:00Z" };
  const events: SessionEvent[] = [];
  const liveEvents: AgentHostEvent[] = [
    { ...base, type: "message.user", messageId: "u", content: "Inspect" },
    { ...base, type: "tool.started", toolCallId: "read", tool: "Read", args: { path: "input.ts" } }
  ];
  const turns = () => timeline.update({ sessionId: base.sessionId, events, liveEvents });
  const first = project(turns());
  liveEvents.push({ ...base, type: "reasoning.delta", content: "thinking" });
  const reasoning = project(turns());
  assert.equal(reasoning.tools, first.tools);
  assert.equal(reasoning.changes, first.changes);
  assert.equal(reasoning.loadedSkills, first.loadedSkills);
  liveEvents.push({ ...base, type: "tool.completed", toolCallId: "read", tool: "Read", result: undefined, durationMs: 50 });
  const completed = project(turns());
  assert.equal(completed.tools[0]?.status, "success");
  const [turn] = turns();
  const fileTool: TimelineTool = { id: "write", tool: "Write", status: "success", updates: [], fileChange: { path: "output.ts", operation: "create" } };
  const changed = project([{ ...turn!, tools: [...turn!.tools, fileTool], skills: ["review"] }]);
  assert.deepEqual(changed.changes.map(change => change.path), ["output.ts"]);
  assert.deepEqual(changed.loadedSkills, ["review"]);
  assert.deepEqual(project([]), { changes: [], tools: [], loadedSkills: [] });
});
