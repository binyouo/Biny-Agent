import assert from "node:assert/strict";
import test from "node:test";
import type { SessionEvent } from "../src/session/events.js";
import { replaySessionEvents, sessionEventsToConversation } from "../src/session/replay.js";

test("recovery visits recorded calls linearly and keeps results within each turn", () => {
  const count = 512;
  for (const persisted of [true, false]) {
    let lookups = 0;
    const events: SessionEvent[] = [];
    const results: SessionEvent[] = [];
    for (let index = 0; index < count; index++) {
      const id = "call-" + index;
      events.push({ type: "user_message", content: id }, {
        type: "tool_call", tool: "Read", args: {},
        get toolCallId() { lookups++; return id; }
      });
      if (persisted) results.push({ type: "tool_result", tool: "Read", toolCallId: id, result: id, recovered: true });
    }
    const replay = replaySessionEvents([...events, ...results.reverse()]);
    assert.ok(lookups < count * 40, `unexpected call scans: ${lookups}`);
    assert.equal(replay.messages.length, count * 3);
    for (let index = 0; index < count; index++) {
      const result = replay.messages[3 * index + 2];
      assert.equal(result?.role, "toolResult");
      assert.equal(result.toolCallId, "call-" + index);
    }
  }
});

test("recovery uses the last matching call and the next visible boundary, including legacy audit records", () => {
  const first = { type: "tool_call", tool: "Read", args: {}, toolCallId: "a", sequence: 1 } as const;
  const second = { ...first, sequence: 2, toolCallId: "b" };
  const assistant: SessionEvent = { type: "agent_message", message: { role: "assistant", content: [
    { type: "toolCall", id: "a", name: "Read", arguments: {} }
  ] } };
  const audit = { type: "assistant_message", content: "audit", auditOnly: true } as const;
  const user = { type: "user_message", content: "continue" } as const;
  const legacy = { type: "tool_result", tool: "Read", result: "ok", auditOnly: true, recovered: true } as const;
  const specific = { ...legacy, sequence: 1 };
  const unmatched = { ...legacy, sequence: 42 };
  const result = { ...legacy, toolCallId: "a", auditOnly: false };
  const other = { ...legacy, toolCallId: "b", auditOnly: false };
  const { events } = replaySessionEvents([first, second, assistant, audit, user, result, other, legacy, specific, unmatched, result]);
  assert.deepEqual(events, [first, second, other, legacy, specific, assistant, audit, result, user, unmatched]);
});

test("separate recovery results keep ledger order across interruptions and repeated calls", () => {
  const call = (toolCallId: string) => ({ type: "tool_call", tool: "Read", toolCallId, args: {} } as const);
  const result = (toolCallId: string, value: string) => ({
    type: "tool_result", tool: "Read", toolCallId, result: value, recovered: true
  } as const);
  const a = result("a", "a1");
  const b = result("b", "b1");
  const next = result("a", "a2");
  const messages = sessionEventsToConversation([
    call("a"), call("b"), { type: "user_message", content: "continue" }, call("a"), a, b
  ], { recoveredToolResults: [b, a, a, next] });
  assert.deepEqual(messages.flatMap(message => message.role === "toolResult" ? [message.details] : []), ["b1", "a1", "a2"]);
});
