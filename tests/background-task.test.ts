/** 后台任务的共同部分：一轮的结局、会话闲下来才算完、记录按顺序落盘且坏文件不影响其余。 */
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { z } from "zod";
import type { AgentHostEvent, InteractiveRuntimeSnapshot } from "../src/runtime/agentEvents.js";
import { BackgroundRecords, BackgroundTurns } from "../src/runtime/backgroundTask.js";

const event = (value: Record<string, unknown>): AgentHostEvent => ({ runId: "r1", sessionId: "s", timestamp: "", ...value }) as unknown as AgentHostEvent;
const snapshot = (kind: "idle" | "runs", queued = 0): InteractiveRuntimeSnapshot =>
  ({ state: { kind }, queuedMessages: Array.from({ length: queued }, () => ({})) }) as unknown as InteractiveRuntimeSnapshot;

test("a task ends with its last turn, only once the conversation is idle with nothing queued", () => {
  const turns = new BackgroundTurns();
  turns.receive(event({ type: "run.started" }));
  turns.receive(event({ type: "assistant.completed", content: "第一轮" }));
  turns.receive(event({ type: "run.completed", usage: { costUsd: 0.25 } }));
  assert.equal(turns.settled(snapshot("runs")), undefined);
  assert.equal(turns.settled(snapshot("idle", 1)), undefined, "a queued message starts another turn");
  turns.receive(event({ type: "run.started", runId: "r2" }));
  assert.equal(turns.settled(snapshot("idle")), undefined, "the previous turn's result does not count for the new one");
  assert.equal(turns.output, undefined);
  turns.receive(event({ type: "run.blocked", runId: "r2", summary: "缺凭据", usage: { costUsd: 0.5 } }));
  assert.deepEqual(turns.settled(snapshot("idle")), { status: "failed", reason: "缺凭据" });
  assert.equal(turns.runId, "r2");
  assert.equal(turns.costUsd, 0.75);
});

test("a turn that ran out is a failure, one that was stopped is a cancellation", () => {
  const outcome = (value: Record<string, unknown>): unknown => {
    const turns = new BackgroundTurns();
    turns.receive(event(value));
    return turns.settled(snapshot("idle"));
  };
  assert.deepEqual(outcome({ type: "run.incomplete", reason: "步数用完" }), { status: "failed", reason: "步数用完" });
  assert.deepEqual(outcome({ type: "run.aborted", reason: "stop" }), { status: "cancelled", reason: "stop" });
  assert.deepEqual(outcome({ type: "run.failed", error: "模型不可用" }), { status: "failed", reason: "模型不可用" });
});

test("records keep the latest state, skip unreadable files, and prune the oldest finished ones", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-background-records-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const records = new BackgroundRecords({
    directory: () => path.join(root, "runs"), schema: z.object({ id: z.string(), at: z.string(), state: z.string() }).strict(),
    id: (record) => record.id, time: (record) => record.at
  });
  assert.deepEqual(await records.list(), []);
  let current = { id: "a", at: "1", state: "running" };
  const first = records.save("a", () => current);
  current = { ...current, state: "waiting" };
  const second = records.save("a", () => current);
  current = { ...current, state: "done" };
  await Promise.all([first, second]);
  assert.equal((await records.read("a"))?.state, "done", "an earlier save never overwrites a later state");

  await assert.rejects(records.save("a", () => ({ id: "a" }) as never));
  await records.write({ id: "b", at: "2", state: "done" });
  await records.write({ id: "c", at: "3", state: "done" });
  await writeFile(path.join(root, "runs", "broken.json"), "{");
  assert.deepEqual((await records.list()).map(({ id }) => id), ["c", "b", "a"]);
  await records.prune(1, ({ id }) => id === "a");
  assert.deepEqual((await readdir(path.join(root, "runs"))).sort(), ["a.json", "broken.json", "c.json"]);
});
