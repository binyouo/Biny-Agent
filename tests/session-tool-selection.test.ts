/** 会话保存的工具选择：随分支复制、非法值拒绝写入、只改工具选择时不发布外部索引。 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { listSessionCatalog, updateSessionCatalogMetadata } from "../src/session/catalog.js";
import { forkSession } from "../src/session/fork.js";
import { SessionRecorder } from "../src/session/recorder.js";
import { ensureAgentDirs } from "../src/session/store.js";

async function withSession(run: (root: string, sessionId: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-session-tool-selection-"));
  try {
    await ensureAgentDirs(root);
    const recorder = new SessionRecorder(root);
    recorder.record({ type: "user_message", content: "hello" });
    recorder.record({ type: "assistant_message", content: "hi" });
    await recorder.close();
    await run(root, recorder.sessionId);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("工具选择写入会话目录并随分支复制", async () => {
  await withSession(async (root, sessionId) => {
    const selection = { tools: ["Read", "github__search"], mcpServers: ["github"], layout: "grid" as const };
    await updateSessionCatalogMetadata(root, sessionId, { toolSelection: selection });
    assert.deepEqual((await listSessionCatalog(root)).find((item) => item.id === sessionId)?.toolSelection, selection);

    const branch = await forkSession(root, sessionId);
    assert.deepEqual((await listSessionCatalog(root)).find((item) => item.id === branch.sessionId)?.toolSelection, selection);
  });
});

test("非法工具选择不会写入目录", async () => {
  await withSession(async (root, sessionId) => {
    await assert.rejects(updateSessionCatalogMetadata(root, sessionId, { toolSelection: { tools: "auto", mcpServers: [""] } }));
    assert.equal((await listSessionCatalog(root)).find((item) => item.id === sessionId)?.toolSelection, undefined);
  });
});

test("只改工具选择时不发布外部索引，其他元数据照常发布", async () => {
  await withSession(async (root, sessionId) => {
    let refreshes = 0;
    const onIndexRefresh = (completion: Promise<void>): void => { refreshes += 1; void completion; };
    await updateSessionCatalogMetadata(root, sessionId, { toolSelection: { tools: "auto", mcpServers: [] } }, undefined, { onIndexRefresh });
    assert.equal(refreshes, 0);
    await updateSessionCatalogMetadata(root, sessionId, { title: "renamed" }, undefined, { onIndexRefresh });
    assert.equal(refreshes, 1);
  });
});
