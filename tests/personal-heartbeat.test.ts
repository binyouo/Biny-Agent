import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { readPersonalMainPointer, scheduleHeartbeatNote, writePersonalMainPointer } from "../src/runtime/personalHeartbeat.js";
import { agentDir, sessionFilePath } from "../src/session/store.js";
import { createHostTestStores } from "./helpers/hostStores.js";

async function temporaryRoot(t: { after(fn: () => Promise<void>): void }): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-personal-heartbeat-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  return root;
}

async function createSession(root: string, sessionId: string): Promise<void> {
  const file = sessionFilePath(root, sessionId);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, "");
}

test("only a workspace whose main conversation still exists is a heartbeat target", async t => {
  const root = await temporaryRoot(t);
  assert.equal(await readPersonalMainPointer(root), undefined, "an ordinary project has no pointer");

  await writePersonalMainPointer(root, "20261204-main");
  assert.equal(await readPersonalMainPointer(root), undefined, "a pointer to a deleted conversation is ignored");
  await createSession(root, "20261204-main");
  assert.equal(await readPersonalMainPointer(root), "20261204-main");

  await writeFile(path.join(agentDir(root), "personal-main"), "../escape\n");
  assert.equal(await readPersonalMainPointer(root), undefined, "a tampered pointer is not followed");
  await assert.rejects(writePersonalMainPointer(root, "../escape"), /Invalid/u);
});

test("a heartbeat note becomes a run in the main conversation and finished notes are cleared", async () => {
  const { automationStore: store } = await createHostTestStores();
  store.create({ automationId: "daily", name: "日报", triggerType: "cron", schedule: { cron: "0 9 * * *", timezone: "UTC" }, executionTemplate: { prompt: "写日报" } });

  scheduleHeartbeatNote(store, "main", "下午三点和设计评审，材料还没发。");
  const [first] = store.list().filter(automation => automation.automationId.startsWith("heartbeat-note-"));
  assert.ok(first);
  assert.equal(first.triggerType, "once");
  assert.equal(first.status, "active");
  assert.equal(first.executionTemplate.sessionId, "main");
  assert.match(first.executionTemplate.prompt, /<note>\n下午三点和设计评审，材料还没发。\n<\/note>/u);
  assert.ok(Date.parse(first.nextFireAt ?? "") <= Date.now(), "the note runs right away");

  const [fire] = store.claimDue(new Date(Date.now() + 1_000)).filter(candidate => candidate.automationId === first.automationId);
  assert.ok(fire);
  store.completeFire(store.claimFire(fire.fireId)!.fireId, "run-1");
  assert.equal(store.get(first.automationId)?.status, "completed");

  scheduleHeartbeatNote(store, "main", "第二条");
  const notes = store.list().filter(automation => automation.automationId.startsWith("heartbeat-note-"));
  assert.equal(notes.length, 1, "the finished note is removed");
  assert.notEqual(notes[0]!.automationId, first.automationId);
  assert.ok(store.get("daily"), "other tasks are left alone");

  scheduleHeartbeatNote(store, "main", "第三条");
  assert.equal(store.list().filter(automation => automation.automationId.startsWith("heartbeat-note-")).length, 2, "a note that has not run yet is kept");
});
