import assert from "node:assert/strict";
import { mkdtemp, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { SharedActivityStore } from "../src/activity/sharedStore.js";
import { ActivityStore } from "../src/activity/store.js";
import { AGENT_DATABASE_FILE } from "../src/config/paths.js";

test("the activity database is opened once and reopened only when its location changes", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-activity-shared-"));
  const agentDir = path.join(root, "agent");
  const shared = new SharedActivityStore();
  try {
    assert.equal(await shared.acquire("activity", agentDir), undefined, "reading must not create a database");
    const writer = new ActivityStore();
    await writer.open("activity", agentDir); await writer.close();
    const open = t.mock.method(ActivityStore.prototype, "open");
    const stores = await Promise.all([1, 2, 3].map(async () => await shared.acquire("activity", agentDir)));
    assert.ok(stores[0]);
    assert.ok(stores.every(store => store === stores[0]));
    assert.equal(await shared.acquire("activity", agentDir), stores[0]);
    assert.equal(open.mock.callCount(), 1);

    assert.notEqual(await shared.acquire("elsewhere", agentDir), stores[0]);
    assert.equal(open.mock.callCount(), 2);

    // 数据库被换成另一个文件后，不能继续读旧文件。
    for (const suffix of ["", "-wal", "-shm"]) await rename(path.join(agentDir, AGENT_DATABASE_FILE + suffix), path.join(root, `old${suffix}`)).catch(() => undefined);
    assert.equal(await shared.acquire("elsewhere", agentDir), undefined);
    const replacement = new ActivityStore();
    await replacement.open("elsewhere", agentDir); await replacement.close();
    const before = open.mock.callCount();
    assert.ok(await shared.acquire("elsewhere", agentDir));
    assert.equal(open.mock.callCount(), before + 1);
    await shared.close();
    assert.equal(await shared.acquire("elsewhere", agentDir), undefined, "a closed store must not reopen");
  } finally { await shared.close(); await rm(root, { recursive: true, force: true }); }
});
