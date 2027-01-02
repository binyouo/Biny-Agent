import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildSessionTimeline, createSessionTimelineProjector } from "../src/presentation/sessionTimeline.js";
import { readSessionEvents } from "../src/session/events.js";
import { SessionRecorder, type SessionEvent } from "../src/session/recorder.js";
import { ensureAgentDirs } from "../src/session/store.js";
import { saveAttachment } from "../src/attachments/store.js";
import type { AgentHostEvent } from "../src/runtime/agentEvents.js";

const runtime = (runId: string, seq: number) => ({ runId, eventId: `event-${seq}`, eventSeq: seq });
const user: SessionEvent = { type: "user_message", messageId: "user", content: "原始任务", runtime: runtime("original", 1) };
const answer = (id: string, runId: string, seq: number): SessionEvent[] => [
  { type: "agent_message", messageId: id, parentMessageId: "user", slotId: "answer", runtime: runtime(runId, seq),
    message: { role: "assistant", content: [{ type: "text", text: `回答 ${id}` }] } },
  { type: "assistant_message", messageId: id, replyToMessageId: "user", slotId: "answer", content: `回答 ${id}`,
    runtime: runtime(runId, seq + 1) }
];
const receipt = (id: string, runId: string, seq: number, content = `已保存 ${id}`): SessionEvent => ({
  type: "user_message", messageId: id, auditOnly: true, content, metadata: { queuedDelivery: "steer" }, runtime: runtime(runId, seq)
});
const terminal = (runId: string, seq: number): SessionEvent => ({ type: "turn_status", status: "cancelled", stopReason: "cancelled",
  steps: 1, summary: "用户已取消", runtime: runtime(runId, seq) });

async function persisted(run: (file: string, attachment: Awaited<ReturnType<typeof saveAttachment>>) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-queued-recovery-"));
  await ensureAgentDirs(root);
  const recorder = new SessionRecorder(root);
  await recorder.close();
  try { await run(recorder.filePath, await saveAttachment(root, "保存附件.txt", "text/plain", Buffer.from("fixture"))); }
  finally { await rm(root, { recursive: true, force: true }); }
}
async function roundTrip(file: string, events: SessionEvent[]): Promise<SessionEvent[]> {
  await writeFile(file, events.map((event) => JSON.stringify(event)).join("\n") + "\n");
  return await readSessionEvents(file);
}

test("合并发送的排队消息落在新一轮里，不截断上一轮，也不再列为未投递", async () => {
  await persisted(async (file) => {
    const queued = (id: string, seq: number) => ({ ...receipt(id, "original", seq), metadata: { queuedDelivery: "queue" } });
    const events = await roundTrip(file, [user, queued("one", 2), queued("two", 3), ...answer("answer", "original", 4)]);
    const content = "已保存 one\n\n已保存 two";
    const live: AgentHostEvent = { sessionId: "merged", runId: "next", timestamp: "2026-10-07T00:00:00Z", type: "message.user", messageId: "one", content, queuedMessageIds: ["one", "two"] };
    const delivered = await roundTrip(file, [...events,
      { type: "user_message", messageId: "one", parentMessageId: "answer", slotId: "one", content, metadata: { queuedMessageIds: ["one", "two"] }, runtime: runtime("next", 6) }]);
    for (const turns of [createSessionTimelineProjector().update({ sessionId: "merged", events, liveEvents: [live] }), buildSessionTimeline(delivered, []), buildSessionTimeline(delivered, [live])]) {
      assert.deepEqual(turns.map((turn) => [turn.user, turn.assistant, turn.savedMessages]), [["原始任务", "回答 answer", undefined], [content, "", undefined]]);
    }
  });
});

test("暂停后留下的排队消息插进新一轮时，显示在那一轮的待补充里", async () => {
  await persisted(async (file) => {
    const events = await roundTrip(file, [user, { ...receipt("held", "original", 2), metadata: { queuedDelivery: "queue" } }, ...answer("answer", "original", 3), terminal("original", 5),
      { type: "user_message", messageId: "next", parentMessageId: "answer", slotId: "next", content: "继续", runtime: runtime("next-run", 6) },
      { type: "message_metadata", messageId: "held", metadata: { queuedDelivery: "steer" }, runtime: runtime("next-run", 7) }]);
    const base = { sessionId: "held", runId: "next-run", timestamp: "2026-10-07T00:00:00Z" };
    const turns = createSessionTimelineProjector().update({ sessionId: "held", events, liveEvents: [{ ...base, type: "message.user", messageId: "next", content: "继续" },
      { ...base, type: "run.started", input: "继续", messageId: "reserved", skills: [], model: { alias: "fake", provider: "fake", label: "fake", reasoning: "off" } }] });
    assert.deepEqual(turns.map((turn) => [turn.user, turn.savedMessages, turn.pendingSteering?.map((item) => item.messageId)]), [["原始任务", undefined, undefined], ["继续", undefined, ["held"]]]);
  });
});
