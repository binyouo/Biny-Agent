import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

// 用安装包里的代码和默认位置的 biny-server 扫描一次，确认它随包发布、能启动，并且结果与 TypeScript 相同。
const runtime = process.env.BINY_MYGO_TEST_RUNTIME;

test("安装包里的 Go 后端可以使用", { skip: !runtime, timeout: 60_000 }, async context => {
  const load = async (file: string) => await import(pathToFileURL(path.join(runtime!, "dist", file)).href) as Record<string, any>;
  const { GoBackend } = await load("runtime/goBackend/backend.js");
  const { createGoWorkspaceScanner } = await load("runtime/goBackend/workspaceScan.js");
  const { scanWorkspace } = await load("workspace/workspaceScan.js");
  const { snapshotReadableRegularFile } = await load("tools/file/safeFileIo.js");
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "biny-go-")));
  context.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, "a.txt"), "a");
  const fallbacks: string[] = [];
  const backend = new GoBackend({ settings: { enabled: true, modules: { usageScan: false, workspaceScan: true } }, onFallback: ({ reason }: { reason: string }) => fallbacks.push(reason) });
  try {
    const request = { root, ignore: [], limit: 10, relativeRoot: "." };
    const { snapshots, ...listing } = await createGoWorkspaceScanner(backend)({ ...request, snapshots: true });
    assert.deepEqual(fallbacks, []);
    assert.deepEqual(listing, await scanWorkspace(request));
    if (process.platform !== "win32") assert.deepEqual(snapshots.get("a.txt"), await snapshotReadableRegularFile(path.join(root, "a.txt")));
  } finally {
    await backend.close();
  }
});
