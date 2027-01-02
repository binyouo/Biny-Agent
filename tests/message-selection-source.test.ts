import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentHostEvent } from "../src/runtime/agentEvents.js";
import type { SessionEvent } from "../src/session/events.js";
import { buildSessionTimeline, createSessionTimelineProjector, type TimelineStep } from "../src/presentation/sessionTimeline.js";

const SESSION = "quote-source-session";
const RUN = "edit:run:user:opaque";
const EDIT_USER = "edit:user:canonical";
const ASSISTANT = "reserved:assistant:canonical";
const USER = "delivered:user:with:separators";
const EDIT_TEXT = "Edited request.";
const QUOTE = "Only change the title.";
const base = { sessionId: SESSION, runId: RUN, timestamp: "2026-10-17T20:00:00.000Z" };
const model = { alias: "primary", provider: "test", label: "test", reasoning: "default" };

function completedPair(userId: string, assistantId: string, parent?: string): SessionEvent[] {
  return [
    { type: "user_message", messageId: userId, slotId: userId, parentMessageId: parent, content: `Question ${userId}.` },
    { type: "agent_message", messageId: assistantId, slotId: assistantId, parentMessageId: userId,
      message: { role: "assistant", content: [{ type: "text", text: `Answer ${assistantId}.` }] } },
    { type: "assistant_message", messageId: assistantId, slotId: assistantId, parentMessageId: userId,
      replyToMessageId: userId, content: `Answer ${assistantId}.` }
  ];
}

function editedFixture(delivery: "steer" | "queue" = "steer") {
  const prefix = completedPair("earlier-user", "earlier-answer");
  const beforeEdit = [...prefix, ...completedPair("old-user", "old-answer", "earlier-answer")];
  const oldTurn = buildSessionTimeline(beforeEdit, []).find(turn => turn.userMessageId === "old-user");
  assert.ok(oldTurn, "the edited historical turn exists");
  const events: AgentHostEvent[] = [
    { ...base, type: "message.user", messageId: EDIT_USER, content: EDIT_TEXT },
    { ...base, type: "run.started", messageId: ASSISTANT, retryOfMessageId: "old-user", input: EDIT_TEXT, skills: [], model },
    { ...base, type: "assistant.completed", content: "I will update it." },
    { ...base, type: "message.user", messageId: USER, content: QUOTE, delivery }
  ];
  return { prefix, beforeEdit, events,
    editInFlight: { turnId: oldTurn.id, userMessageIndex: oldTurn.userMessageIndex, user: EDIT_TEXT } };
}

function stepMessageId(step: TimelineStep | undefined): unknown {
  return step === undefined ? undefined : Reflect.get(step, "messageId");
}

function projection(events: SessionEvent[], live: AgentHostEvent[]) {
  const projector = createSessionTimelineProjector();
  let turns = projector.update({ sessionId: SESSION, events, liveEvents: [] });
  for (let index = 1; index <= live.length; index++) {
    turns = projector.update({ sessionId: SESSION, events, liveEvents: live.slice(0, index) });
    assert.deepEqual(turns, buildSessionTimeline(events, live.slice(0, index)));
  }
  return { projector, turns };
}

test("replacement retry projection retains the delivered canonical ID through incremental and full folds", () => {
  const { prefix, events, editInFlight } = editedFixture();
  const before = JSON.stringify([prefix, events]);
  const { turns } = projection(prefix, events);
  const turn = turns.find(item => item.userMessageId === EDIT_USER);
  assert.ok(turn);
  assert.equal(turn.id, RUN);
  assert.notEqual(turn.id, editInFlight.turnId);
  assert.equal(turn.userMessageIndex, editInFlight.userMessageIndex);
  assert.equal(turn.user, editInFlight.user);
  assert.equal(turn.assistantMessageId, ASSISTANT);
  const step = turn.steps.find(item => item.kind === "user");
  assert.equal(stepMessageId(step), USER);
  assert.equal(step?.kind === "user" ? step.content : undefined, QUOTE);
  assert.notEqual(stepMessageId(step), step?.id, "canonical identity is not a rendering key");
  assert.equal(JSON.stringify([prefix, events]), before);
});

test("full-history retry merge preserves the delivered identity without relying on that shape for the App regression", () => {
  const { beforeEdit, events } = editedFixture();
  const before = JSON.stringify([beforeEdit, events]);
  const { turns } = projection(beforeEdit, events);
  const replacement = turns.find(turn => turn.userMessageId === EDIT_USER);
  assert.ok(replacement);
  assert.equal(replacement.id, "history-2");
  assert.equal(replacement.assistantMessageId, ASSISTANT);
  assert.equal(stepMessageId(replacement.steps.find(step => step.kind === "user")), USER);
  assert.equal(JSON.stringify([beforeEdit, events]), before);
});

test("terminal clearing of an unpersisted retry assistant ID leaves delivered user identity independent", () => {
  const { prefix, events } = editedFixture();
  const { projector } = projection(prefix, events);
  const terminal: AgentHostEvent[] = [...events, { ...base, type: "run.completed", durationMs: 1 }];
  const turns = projector.update({ sessionId: SESSION, events: prefix, liveEvents: terminal });
  assert.deepEqual(turns, buildSessionTimeline(prefix, terminal));
  const turn = turns.find(item => item.userMessageId === EDIT_USER);
  assert.ok(turn);
  assert.equal(turn.assistantMessageId, undefined);
  assert.equal(stepMessageId(turn.steps.find(step => step.kind === "user")), USER);
});
