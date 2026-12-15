/** 主对话每日日记：只在主对话所在的数据根里写，前一天写过就跳过，电脑关了几天只补最近三天。 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { PersonalDiary } from "../src/runtime/personalDiary.js";
import { personalStateDir, writePersonalMainPointer } from "../src/runtime/personalMain.js";
import { createSessionFile, ensureAgentDirs } from "../src/session/store.js";

async function setup(t: { after(fn: () => Promise<void>): void }): Promise<{ root: string; other: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-personal-diary-"));
  const other = await mkdtemp(path.join(os.tmpdir(), "biny-personal-diary-other-"));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
    await rm(other, { recursive: true, force: true });
    await rm(personalStateDir(), { recursive: true, force: true });
  });
  await rm(personalStateDir(), { recursive: true, force: true });
  await ensureAgentDirs(root);
  await ensureAgentDirs(other);
  await createSessionFile(root, "main-chat", new Uint8Array());
  await writePersonalMainPointer(root, "main-chat");
  return { root, other };
}

function diary(root: string, now: { value: Date }, written: string[], canStart = () => true): PersonalDiary {
  return new PersonalDiary({
    persistenceRoot: () => root,
    refresh: async (sessionId, dateKey) => { written.push(`${sessionId}:${dateKey}`); return { written: true }; },
    canStart,
    now: () => now.value
  });
}

test("第一次只写前一天，同一天不再写，过了几天补最近三天", async t => {
  const { root } = await setup(t);
  const now = { value: new Date(2026, 11, 11, 9, 0) };
  const written: string[] = [];
  const job = diary(root, now, written);
  assert.deepEqual(await job.tick(), ["2026-12-10"]);
  assert.deepEqual(await job.tick(), []);
  now.value = new Date(2026, 11, 12, 0, 30);
  assert.deepEqual(await job.tick(), ["2026-12-11"]);
  now.value = new Date(2026, 11, 20, 8, 0);
  assert.deepEqual(await job.tick(), ["2026-12-17", "2026-12-18", "2026-12-19"]);
  assert.deepEqual(written, ["main-chat:2026-12-10", "main-chat:2026-12-11", "main-chat:2026-12-17", "main-chat:2026-12-18", "main-chat:2026-12-19"]);
});

test("主对话不在这个数据根里、Host 不能开工或写失败时不记为写过", async t => {
  const { root, other } = await setup(t);
  const now = { value: new Date(2026, 11, 11, 9, 0) };
  const written: string[] = [];
  assert.deepEqual(await diary(other, now, written).tick(), []);
  assert.deepEqual(await diary(root, now, written, () => false).tick(), []);
  const failing = new PersonalDiary({
    persistenceRoot: () => root,
    refresh: async () => { throw new Error("disk full"); },
    canStart: () => true,
    now: () => now.value
  });
  await assert.rejects(failing.tick(), /disk full/u);
  assert.deepEqual(written, []);
  assert.deepEqual(await diary(root, now, written).tick(), ["2026-12-10"]);
});

test("自动日记只回填指定主对话，不混入其他项目和手工日报", async t => {
  const { root, other } = await setup(t);
  const { refreshChatDailyDiary } = await import("../src/agent/context/chatDiary.js");
  const { readDailyMemoryNote } = await import("../src/activity/dailyNotes.js");
  const { sessionFilePath } = await import("../src/session/store.js");
  const { writeFile } = await import("node:fs/promises");
  const day = "2026-12-10";
  for (const [directory, id] of [[root, "main-chat"], [other, "private-chat"]] as const) {
    const events = [{ type: "user_message", content: id }, { type: "assistant_message", content: "答复" },
      { type: "turn_status", status: "completed", stopReason: "model_stop", steps: 1 }];
    await writeFile(sessionFilePath(directory, id), events.map(event => JSON.stringify({ ...event, time: day + "T12:00:00" })).join("\n") + "\n");
  }
  const options = { configDir: personalStateDir(), sessionFile: sessionFilePath(root, "main-chat") };
  await refreshChatDailyDiary(day, options);
  const note = await readDailyMemoryNote(day, options);
  assert.match(note ?? "", /main-chat/u);
  assert.doesNotMatch(note ?? "", /private-chat/u);
});
