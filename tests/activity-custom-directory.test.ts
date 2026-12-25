import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { handleActivityHttpRequest } from "../src/activity/httpServer.js";
import { defaultActivitySettings } from "../src/activity/settings.js";
import { ActivityStore } from "../src/activity/store.js";
import { AGENT_DATABASE_FILE } from "../src/config/paths.js";

const orphanName = "2026-09-07T01-02-03.004Z-0123abcd.jpg";

test("截图目录选在用户已有的文件夹时，清理只动 Biny 写入的截图", async () => {
  await withFolders(async ({ agentDir, custom, store }) => {
    const mine = ["snapshots/生日.jpg", "snapshots/2025-01-01/旅行.jpg", "snapshots/2025-01-01/raw/IMG_1.jpg", "snapshots/notes/2026-09-07T01-02-03.004Z-0123abcd.jpg", "报税.pdf"];
    for (const file of mine) {
      await mkdir(path.dirname(path.join(custom, file)), { recursive: true });
      await writeFile(path.join(custom, file), file);
    }
    await chmod(custom, 0o755);
    const orphan = path.join(custom, "snapshots", "2026-09-07", orphanName);
    await mkdir(path.dirname(orphan), { recursive: true });
    await writeFile(orphan, "orphan");

    await store.open(custom, agentDir);
    const kept = await capture(store, "2026-12-01T10:00:00.000Z");
    await store.reconcileSnapshotFiles();
    assert.equal(existsSync(orphan), false, "没有记录的截图应清理");
    assert.ok(existsSync(kept.file), "有记录的截图不能清理");
    await store.clear();
    assert.equal(existsSync(kept.file), false);
    for (const file of mine) assert.equal(await readFile(path.join(custom, file), "utf8"), file, "用户自己的文件必须保留");
    assert.equal((await stat(custom)).mode & 0o777, 0o755, "不改用户文件夹的权限");
  });
});

test("更换截图目录后，旧目录里的截图仍能查看、删除和清空", async () => {
  await withFolders(async ({ agentDir, custom, store }) => {
    const settings = { ...defaultActivitySettings };
    const image = async (file: string) => await handleActivityHttpRequest(
      { method: "GET", pathname: "/api/activity-recorder/snapshot-file", searchParams: new URLSearchParams({ path: file }) },
      { agentDir, loadSettings: async () => settings }
    );
    await store.open(settings.outputDirectory, agentDir);
    const first = await capture(store, "2026-12-01T10:00:00.000Z");
    const second = await capture(store, "2026-12-01T11:00:00.000Z");
    await store.close();

    settings.outputDirectory = custom;
    await store.open(custom, agentDir);
    const third = await capture(store, "2026-12-01T12:00:00.000Z");
    await store.reconcileSnapshotFiles();
    assert.equal(store.getSnapshotPath(first.id), first.file);
    assert.equal(store.getSessionDetail(first.sessionId)?.snapshots[0]?.filePath, first.file);
    assert.ok(third.file.startsWith(custom));
    assert.deepEqual((await image(first.file)).body, Buffer.from("2026-12-01T10:00:00.000Z"));
    await writeFile(path.join(custom, "报税.pdf"), "private");
    assert.equal((await image(path.join(custom, "报税.pdf"))).status, 403, "截图目录里的其他文件不能经接口读取");

    store.endSession(first.sessionId, "2026-12-01T10:30:00.000Z");
    assert.equal(await store.deleteSession(first.sessionId), "deleted");
    assert.equal(existsSync(first.file), false);
    await store.clear();
    assert.equal(existsSync(second.file), false, "清空要包括换目录之前的截图");
    assert.equal(existsSync(third.file), false);
  });
});

test("默认目录随数据目录搬动，旧版本写入的截图归到当前目录", async () => {
  await withFolders(async ({ agentDir, custom, store }) => {
    await store.open(defaultActivitySettings.outputDirectory, agentDir);
    const moved = await capture(store, "2026-12-01T10:00:00.000Z");
    await store.close();
    const nextAgentDir = `${agentDir}-moved`;
    await rename(agentDir, nextAgentDir);
    try {
      await store.open(custom, nextAgentDir);
      assert.equal(store.getSnapshotPath(moved.id), moved.file.replace(agentDir, nextAgentDir));
      const legacy = await capture(store, "2026-12-01T11:00:00.000Z");
      const database = new DatabaseSync(path.join(nextAgentDir, AGENT_DATABASE_FILE));
      database.prepare("UPDATE activity_snapshots SET directory = NULL WHERE id = ?").run(legacy.id);
      database.close();
      assert.equal(store.getSnapshotPath(legacy.id), legacy.file);
      await store.open(custom, nextAgentDir);
      await store.open(defaultActivitySettings.outputDirectory, nextAgentDir);
      assert.equal(store.getSnapshotPath(legacy.id), legacy.file, "换目录后仍指向写入时的位置");
      await store.reconcileSnapshotFiles();
      assert.ok(existsSync(legacy.file));
    } finally {
      await store.close();
      await rm(nextAgentDir, { recursive: true, force: true });
    }
  });
});

test("清空时访问不到旧目录要告诉用户，记录仍然清除", async () => {
  await withFolders(async ({ agentDir, custom, store }) => {
    await store.open(custom, agentDir);
    await capture(store, "2026-12-01T10:00:00.000Z");
    await store.open(defaultActivitySettings.outputDirectory, agentDir);
    await rename(custom, `${custom}-unmounted`);
    await assert.rejects(store.clear(), (error: Error) => error.message.includes(custom));
    assert.equal(store.snapshot().sessions, 0);
    await store.clear();
  });
});

async function capture(store: ActivityStore, occurredAt: string) {
  const sessionId = store.startSession(occurredAt);
  const stored = await store.recordFallbackCapture({ sessionId, occurredAt, eventType: "fallback_capture", jpeg: Buffer.from(occurredAt) });
  return { id: stored.snapshotId!, sessionId, file: store.getSnapshotPath(stored.snapshotId!)! };
}

async function withFolders(run: (folders: { agentDir: string; custom: string; store: ActivityStore }) => Promise<void>): Promise<void> {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "biny-activity-custom-")));
  const store = new ActivityStore();
  const custom = path.join(root, "图片");
  await mkdir(custom);
  try {
    await run({ agentDir: path.join(root, "agent"), custom, store });
  } finally {
    await store.close();
    await rm(root, { recursive: true, force: true });
  }
}
