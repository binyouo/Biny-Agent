import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { defaultActivitySettings } from "../src/activity/settings.js";
import { ActivityStore, resolveActivityDirectory } from "../src/activity/store.js";

test("独立数据目录使用自己的截图目录，清理时不动日常目录里的截图", async () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "biny-activity-home-"));
  const previousHome = process.env.HOME;
  process.env.HOME = home;
  const store = new ActivityStore();
  try {
    const daily = path.join(home, ".biny", "agent", "activity-records", "snapshots", "2026-01-01");
    mkdirSync(daily, { recursive: true });
    writeFileSync(path.join(daily, "kept.jpg"), "image");
    const isolated = path.join(home, "isolated");
    await store.open(defaultActivitySettings.outputDirectory, isolated);
    await store.reconcileSnapshotFiles();
    assert.ok(existsSync(path.join(daily, "kept.jpg")), "空数据库不得把别处的截图当成无主文件删除");
    assert.ok(existsSync(path.join(isolated, "activity-records", "snapshots")));
    assert.equal(resolveActivityDirectory(defaultActivitySettings.outputDirectory, path.join(home, ".biny", "agent")), path.join(home, ".biny", "agent", "activity-records"));
    assert.equal(resolveActivityDirectory("~/截图", isolated), path.join(home, "截图"));
  } finally {
    await store.close();
    process.env.HOME = previousHome;
    rmSync(home, { recursive: true, force: true });
  }
});
