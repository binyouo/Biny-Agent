import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentHostEvent } from "../src/runtime/agentEvents.js";
import type { SessionEvent } from "../src/session/recorder.js";
import { appendLiveTimelineEvents, buildSessionTimeline, createSessionTimelineProjector, liveTimelineEvents } from "../src/presentation/sessionTimeline.js";

const base = { sessionId: "session", runId: "run", timestamp: "2026-10-02T00:00:00.000Z" };

test("continuous assistant deltas coalesce without crossing tool or session boundaries", () => {
  const events: AgentHostEvent[] = [
    { ...base, type: "assistant.delta", content: "first " },
    { ...base, type: "assistant.delta", content: "answer" },
    { ...base, type: "tool.started", toolCallId: "read", tool: "Read", args: {} },
    { ...base, type: "assistant.delta", content: "next" },
    { ...base, sessionId: "other", type: "assistant.delta", content: "other" }
  ];
  const compact = liveTimelineEvents(events);
  assert.equal(compact.length, 4);
  assert.equal(compact[0]?.type === "assistant.delta" ? compact[0].content : undefined, "first answer");
  assert.equal(compact[1]?.type, "tool.started");
  assert.equal(compact[3]?.sessionId, "other");
});

for (const type of ["assistant.delta", "reasoning.delta"] as const) {
  test(`coalesced ${type} preserves first token timing and decode duration`, () => {
    const events: AgentHostEvent[] = [
      { ...base, type: "run.started", messageId: "user", input: "inspect", model: { alias: "test", provider: "test", label: "test", reasoning: "off" }, skills: [] },
      { ...base, type, content: "first ", timestamp: "2026-10-02T00:00:01.000Z" },
      { ...base, type, content: "second", timestamp: "2026-10-02T00:00:02.000Z" },
      { ...base, type: "run.completed", durationMs: 3_000, timestamp: "2026-10-02T00:00:03.000Z" }
    ];
    const compact = buildSessionTimeline([], liveTimelineEvents(events))[0];
    assert.equal(compact?.ttftMs, 1_000);
    assert.equal(compact?.decodeMs, 2_000);
    const projector = createSessionTimelineProjector();
    const history: SessionEvent[] = [];
    const first = liveTimelineEvents(events.slice(0, 2));
    projector.update({ sessionId: "session", events: history, liveEvents: first });
    const incremental = projector.update({ sessionId: "session", events: history, liveEvents: appendLiveTimelineEvents(first, events.slice(2)) })[0];
    assert.equal(incremental?.ttftMs, 1_000);
    assert.equal(incremental?.decodeMs, 2_000);
  });
}

test("timeline projector applies the suffix when an accumulated reasoning tail grows", () => {
  const projector = createSessionTimelineProjector();
  const history: SessionEvent[] = [];
  const liveEvents: AgentHostEvent[] = [
    { ...base, type: "message.user", messageId: "user", content: "inspect" },
    { ...base, type: "reasoning.started", phase: "initial" },
    { ...base, type: "reasoning.delta", content: "first" }
  ];
  assert.equal(projector.update({ sessionId: "session", events: history, liveEvents })[0]?.reasoning, "first");
  const updated: AgentHostEvent[] = [...liveEvents.slice(0, -1), { ...base, type: "reasoning.delta", content: "first second" }];
  const turns = projector.update({ sessionId: "session", events: history, liveEvents: updated });
  assert.equal(turns[0]?.reasoning, "first second");
  assert.equal(projector.update({ sessionId: "session", events: history, liveEvents: updated })[0]?.reasoning, "first second", "the same document is idempotent");
});

test("timeline projector handles a growing assistant tail followed by structural events", () => {
  const projector = createSessionTimelineProjector();
  const history: SessionEvent[] = [];
  const liveEvents: AgentHostEvent[] = [
    { ...base, type: "message.user", messageId: "user", content: "inspect" },
    { ...base, type: "assistant.delta", content: "first" }
  ];
  projector.update({ sessionId: "session", events: history, liveEvents });
  const updated: AgentHostEvent[] = [
    liveEvents[0]!,
    { ...base, type: "assistant.delta", content: "first second" },
    { ...base, type: "tool.started", toolCallId: "read", tool: "Read", args: {} },
    { ...base, type: "tool.completed", toolCallId: "read", tool: "Read", result: { content: "done" } },
    { ...base, type: "assistant.delta", content: "final" }
  ];
  const turn = projector.update({ sessionId: "session", events: history, liveEvents: updated })[0];
  assert.equal(turn?.steps.find((step) => step.kind === "assistant")?.content, "first second");
  assert.equal(turn?.tools[0]?.status, "success");
  assert.equal(turn?.assistant, "final");
});

test("many delivery batches retain full reasoning in a small immutable event list", () => {
  const projector = createSessionTimelineProjector();
  const history: SessionEvent[] = [];
  let liveEvents: AgentHostEvent[] = [{ ...base, type: "message.user", messageId: "user", content: "inspect" }];
  let previous: AgentHostEvent[] = [];
  for (let index = 0; index < 3_000; index++) {
    previous = liveEvents;
    liveEvents = appendLiveTimelineEvents(liveEvents, [{ ...base, type: "reasoning.delta", content: "long reasoning " }]);
    projector.update({ sessionId: "session", events: history, liveEvents });
  }
  assert.ok(liveEvents.length < 10);
  assert.ok(liveEvents !== previous);
  assert.equal(projector.update({ sessionId: "session", events: history, liveEvents })[0]?.reasoning.length, 45_000);
  const completed = appendLiveTimelineEvents(liveEvents, [
    { ...base, type: "reasoning.completed" },
    { ...base, type: "assistant.delta", content: "done" },
    { ...base, type: "run.completed", durationMs: 10 }
  ]);
  const result = projector.update({ sessionId: "session", events: history, liveEvents: completed });
  assert.equal(result[0]?.reasoning, "long reasoning ".repeat(3_000));
  assert.equal(result[0]?.assistant, "done");
  assert.equal(result[0]?.status, "completed");
  assert.deepEqual(result, buildSessionTimeline(history, completed));
});

test("a canonical history refresh replaces live chunks without duplicate visible content", () => {
  const projector = createSessionTimelineProjector();
  const history: SessionEvent[] = [];
  const liveEvents: AgentHostEvent[] = [
    { ...base, type: "message.user", messageId: "user", content: "inspect" },
    { ...base, type: "reasoning.delta", content: "complete reasoning" },
    { ...base, type: "assistant.completed", content: "done" },
    { ...base, type: "run.completed", durationMs: 10 }
  ];
  assert.equal(projector.update({ sessionId: "session", events: history, liveEvents })[0]?.assistant, "done");
  const persisted: SessionEvent[] = [
    { type: "user_message", messageId: "user", content: "inspect", time: base.timestamp },
    { type: "assistant_message", content: "done", reasoningContent: "complete reasoning", time: base.timestamp }
  ];
  const result = projector.update({ sessionId: "session", events: persisted, liveEvents: [] });
  assert.equal(result.length, 1);
  assert.equal(result[0]?.assistant, "done");
  assert.equal(result[0]?.reasoning, "complete reasoning");
});
