import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DesktopPersonalService } from "../src/desktop/electron/main/DesktopPersonalService.js";
import { readSessionCatalogRecord } from "../src/session/catalog.js";
import { deleteSessionFile, ensureAgentDirs, listSessionFiles } from "../src/session/store.js";

async function fixture(): Promise<{ root: string; dataRoot: string; registered: string[]; service: DesktopPersonalService; statePath: string; cleanup(): Promise<void> }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-personal-"));
  const dataRoot = path.join(root, "data");
  const registered: string[] = [];
  const statePath = path.join(root, "state", "personal-assistant.json");
  const service = new DesktopPersonalService({
    createProject: async (projectPath, _icon, name) => { registered.push(`${projectPath}|${name}`); return { id: "personal-project", path: projectPath }; },
    // 与桌面项目存储一致：数据目录在交给会话存储前已经建好。
    dataRoot: async () => { await mkdir(dataRoot, { recursive: true }); await ensureAgentDirs(dataRoot); return dataRoot; }
  }, path.join(root, "personal"), statePath);
  return { root, dataRoot, registered, service, statePath, cleanup: () => rm(root, { recursive: true, force: true }) };
}

test("the main conversation is created once and reused across calls", async () => {
  const { root, dataRoot, registered, service, statePath, cleanup } = await fixture();
  try {
    const [first, concurrent] = await Promise.all([service.main(), service.main()]);
    assert.equal(first.projectId, "personal-project");
    assert.deepEqual(concurrent, first);
    assert.deepEqual(await listSessionFiles(dataRoot), [`${first.sessionId}.jsonl`]);
    assert.equal((await readSessionCatalogRecord(dataRoot, first.sessionId))?.title, "个人助手");
    assert.deepEqual(JSON.parse(await readFile(statePath, "utf8")), { version: 1, mainSessionId: first.sessionId });
    assert.deepEqual(await service.main(), first);
    assert.deepEqual(await listSessionFiles(dataRoot), [`${first.sessionId}.jsonl`]);
    assert.ok(registered.every(entry => entry === `${path.join(root, "personal")}|个人助手`));
  } finally { await cleanup(); }
});

test("a deleted main conversation is replaced by a new empty one", async () => {
  const { dataRoot, service, cleanup } = await fixture();
  try {
    const first = await service.main();
    await deleteSessionFile(dataRoot, first.sessionId);
    const second = await service.main();
    assert.notEqual(second.sessionId, first.sessionId);
    assert.deepEqual(await listSessionFiles(dataRoot), [`${second.sessionId}.jsonl`]);
  } finally { await cleanup(); }
});

test("an unreadable pointer is reported instead of silently starting another conversation", async () => {
  const { dataRoot, service, statePath, cleanup } = await fixture();
  try {
    await service.main();
    const before = await listSessionFiles(dataRoot);
    await writeFile(statePath, "{not json");
    await assert.rejects(service.main(), /个人助手状态文件无法识别/u);
    assert.deepEqual(await listSessionFiles(dataRoot), before);
  } finally { await cleanup(); }
});
