import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import type { AgentConfigStore } from "../src/config/store.js";
import { workspaceAgentDir } from "../src/config/paths.js";
import { defaultConfig, type AgentConfig } from "../src/config/schema.js";
import { createCommandRuntime } from "../src/runtime/CommandRuntime.js";
import { GoBackend } from "../src/runtime/goBackend/backend.js";
import { GoBackendFallbackLog } from "../src/runtime/goBackend/fallbackLog.js";
import { openRuntimeGoBackend } from "../src/runtime/goBackend/runtimeBackend.js";
import { createGoWorkspaceScanner } from "../src/runtime/goBackend/workspaceScan.js";
import { createListFilesTool, type ListFilesArgs } from "../src/tools/file/listFiles.js";
import { createSearchFilesTool, type SearchFilesArgs } from "../src/tools/search/searchFiles.js";
import type { WorkspaceScanner } from "../src/workspace/workspaceScan.js";

const serverScript = fileURLToPath(new URL("./go-backend-client-server.mjs", import.meta.url));
const ownerScript = fileURLToPath(new URL("./go-backend-workspace-scan-owner.ts", import.meta.url));
const limit = { timeout: 30_000 };
const posixOnly = { ...limit, skip: process.platform === "win32" && "uses a shell script as the server" };
const modules = { usageScan: false, workspaceScan: true, searchProjection: false };

interface ServerOptions {
  workspaceScan?: { hang?: boolean; error?: string; result?: unknown };
  revisions?: Record<string, number> | null;
}

async function fixture(context: TestContext, server: ServerOptions = {}, timeoutMs?: number) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "go-workspace-scan-")));
  const root = path.join(base, "root");
  const logs = path.join(base, "logs");
  for (const file of ["a.ts", "b.md", "src/a.ts", "src/b.ts", ".env", "ignored/x.ts"]) {
    await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await fs.writeFile(path.join(root, file), "needle\n");
  }
  await fs.mkdir(logs);
  await fs.mkdir(path.join(base, "outside"));
  await fs.writeFile(path.join(base, "outside/secret.txt"), "needle\n");
  // junction 只影响 Windows，在那里建目录软链不需要额外权限。
  for (const [link, target] of [["l-out", path.join(base, "outside")], ["src/l-out", path.join(base, "outside")], ["l-in", path.join(root, "src")]] as const) await fs.symlink(target, path.join(root, link), "junction");
  const markerFile = path.join(base, "started");
  const requestsFile = path.join(base, "requests");
  const args = [serverScript, JSON.stringify({ workspaceScan: {}, ...server, markerFile, requestsFile })];
  const log = new GoBackendFallbackLog(logs);
  const backend = new GoBackend({ settings: { enabled: true, modules, binaryPath: process.execPath }, args, onFallback: fallback => log.record(fallback) });
  const scan = createGoWorkspaceScanner(backend, timeoutMs);
  context.after(async () => {
    await backend.close();
    await log.close();
    // 用例失败时进程可能还在，它持有的管道会让测试进程无法退出。
    for (const pid of (await lines(markerFile)).map(Number).filter(isAlive)) process.kill(pid, "SIGKILL");
    await fs.rm(base, { recursive: true, force: true });
  });
  const lines = async (file: string) => (await fs.readFile(file, "utf8").catch(() => "")).split("\n").filter(Boolean);
  /** 命令运行时只能从配置得到路径，用一个脚本代替二进制。 */
  const executable = async () => {
    const file = path.join(base, "biny-server");
    await fs.writeFile(file, `#!/bin/sh\nexec '${process.execPath}' '${args[0]!}' '${args[1]!}'\n`, { mode: 0o755 });
    return file;
  };
  return {
    base, root, logs, scan, executable,
    pids: async () => (await lines(markerFile)).map(Number),
    requests: async () => (await lines(requestsFile)).map(line => JSON.parse(line) as { method: string; params: Record<string, unknown>; deadlineMs: number }),
    records: async () => { await log.close(); return (await lines(path.join(logs, "go-backend.jsonl"))).map(line => JSON.parse(line) as Record<string, unknown>); }
  };
}

const ignore = ["ignored"];

async function glob(root: string, scanWorkspace: WorkspaceScanner | undefined, args: ListFilesArgs = {}, signal?: AbortSignal) {
  const execution = await createListFilesTool({ workspaceRoot: root, ignore, scanWorkspace }).resolveExecution(args);
  if ("isError" in execution) throw new Error(execution.errorMessage);
  return await execution.execute({ toolCallId: "glob", operationId: "glob", signal });
}

async function grep(root: string, scanWorkspace: WorkspaceScanner | undefined, args: SearchFilesArgs) {
  const execution = await createSearchFilesTool({ workspaceRoot: root, ignore, scanWorkspace }).resolveExecution(args);
  if ("isError" in execution) throw new Error(execution.errorMessage);
  return await execution.execute({ toolCallId: "grep", operationId: "grep" });
}

function isAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function waitForExit(pid: number): Promise<void> {
  while (isAlive(pid)) await new Promise(resolve => setTimeout(resolve, 20));
}

test("Glob 使用 Go 返回的文件，分页和无法读取的目录照常处理", limit, async context => {
  const { root, scan, requests, records } = await fixture(context, { workspaceScan: { result: { files: ["from/go-1.ts", "from/go-2.ts", "from/go-3.ts"], skippedDirectories: ["locked"] } } });
  await fs.mkdir(path.join(root, "from"));
  assert.deepEqual(await glob(root, scan, { pattern: "**/*.ts", cursor: "from/go-0.ts", limit: 2 }), {
    files: ["from/go-1.ts", "from/go-2.ts"], hasMore: true, nextCursor: "from/go-2.ts", unreadableDirectories: ["locked"]
  });
  assert.deepEqual(await requests(), [{
    method: "workspace.scan",
    params: { root, ignore, limit: 3, relativeRoot: ".", glob: "**/*.ts", cursor: "from/go-0.ts", globIgnoreCase: path.matchesGlob("A", "a*") }, deadlineMs: 10_000
  }]);
  assert.deepEqual(await records(), []);
});

test("Grep 只搜索 Go 返回的候选文件", limit, async context => {
  const { root, scan, requests } = await fixture(context, { workspaceScan: { result: { files: ["src/b.ts"], skippedDirectories: ["src/locked"] } } });
  const result = await grep(root, scan, { query: "needle", path: "src", glob: "src/*.ts" });
  assert.deepEqual([result.matches.map(match => match.path), result.scannedFiles, result.unreadableDirectories], [["src/b.ts"], 1, ["src/locked"]]);
  const [{ params }] = await requests() as [{ params: Record<string, unknown> }];
  assert.deepEqual([params.limit, params.relativeRoot, params.glob], [10_001, "src", "src/*.ts"]);
});

for (const [name, files, skippedDirectories, args] of [
  ["凭据文件", [".env", "a.ts"], []],
  ["凭据目录里的文件", ["a.ts", "src/.ssh/id"], []],
  ["反斜杠分隔的凭据文件", ["a.ts", "src\\.env"], []],
  ["被忽略的目录", ["a.ts", "ignored/x.ts"], []],
  ["上级目录", ["../outside.txt", "a.ts"], []],
  ["中途离开根目录", ["a.ts", "src/../../outside.txt"], []],
  ["绝对路径", ["/etc/passwd", "a.ts"], []],
  ["空路径", ["", "a.ts"], []],
  ["空的路径段", ["src//a.ts"], []],
  ["结尾的斜杠", ["src/"], []],
  ["当前目录", ["./a.ts"], []],
  ["重复的路径", ["a.ts", "a.ts"], []],
  ["顺序不对", ["b.md", "a.ts"], []],
  ["超过上限", ["a.ts", "b.md", "src/a.ts"], [], { limit: 1 }],
  ["游标之前的路径", ["a.ts", "src/b.ts"], [], { cursor: "src/a.ts" }],
  ["要求的目录之外", ["a.ts", "src/a.ts"], [], { path: "src" }],
  ["名字相近的目录", ["src-other/a.ts"], [], { path: "src" }],
  ["指向根外的软链目录里的文件", ["a.ts", "l-out/secret.txt"], []],
  ["深层软链目录里的文件", ["a.ts", "src/a.ts", "src/l-out/secret.txt"], []],
  ["指向根内的软链目录里的文件", ["a.ts", "l-in/a.ts"], []],
  ["不存在的目录里的文件", ["a.ts", "missing/a.ts"], []],
  ["跳过的目录是凭据目录", ["a.ts"], [".ssh"]],
  ["跳过的目录在根外", ["a.ts"], ["../outside"]],
  ["跳过的目录在范围外", ["src/a.ts"], ["other"], { path: "src" }]
] as [string, string[], string[], ListFilesArgs?][]) {
  test(`Go 的结果里有${name}时丢弃整个结果，以 invalid_result 回退并留下记录`, limit, async context => {
    const { root, scan, requests, records } = await fixture(context, { workspaceScan: { result: { files, skippedDirectories } } });
    assert.deepEqual(await glob(root, scan, args), await glob(root, undefined, args));
    assert.equal((await requests()).length, 1);
    assert.deepEqual((await records()).map(({ t: _time, ...record }) => record), [{ module: "workspaceScan", reason: "invalid_result", count: 1, serverVersion: "fake" }]);
  });
}

test("工作区根目录本身是软链时接受", limit, async context => {
  const { base, root, scan, records } = await fixture(context, { workspaceScan: { result: { files: ["a.ts", "src/b.ts"], skippedDirectories: [] } } });
  const linked = path.join(base, "linked-root");
  await fs.symlink(root, linked, "junction");
  assert.deepEqual((await scan({ root: linked, ignore, limit: 10, relativeRoot: "." })).files, ["a.ts", path.join("src", "b.ts")]);
  assert.deepEqual(await records(), []);
});

test("可读但不能进入的目录里的文件照常接受", { ...limit, skip: (process.platform === "win32" || process.getuid?.() === 0) && "needs POSIX permissions and a non-root user" }, async context => {
  const { root, scan, records } = await fixture(context, { workspaceScan: { result: { files: ["a.ts", "b.md", "locked/f.txt", "src/a.ts", "src/b.ts"], skippedDirectories: ["locked/sub"] } } });
  const locked = path.join(root, "locked");
  await fs.mkdir(path.join(locked, "sub"), { recursive: true });
  await fs.writeFile(path.join(locked, "f.txt"), "");
  await fs.chmod(locked, 0o600);
  try { assert.deepEqual(await glob(root, scan), await glob(root, undefined)); } finally { await fs.chmod(locked, 0o700); }
  assert.deepEqual(await records(), []);
});

test("核对结果期间取消时抛出原因，不回退也不留记录", limit, async context => {
  const { root, scan, records } = await fixture(context, { workspaceScan: { result: { files: ["a.ts", "src/a.ts"], skippedDirectories: [] } } });
  const controller = new AbortController();
  const reason = new Error("user stopped");
  const realpath = fs.realpath.bind(fs) as (file: string) => Promise<string>;
  context.mock.method(fs, "realpath", async (file: string) => { controller.abort(reason); return await realpath(file); });
  await assert.rejects(scan({ root, ignore, limit: 10, relativeRoot: "." }, controller.signal), error => error === reason);
  assert.deepEqual(await records(), []);
});

test("跳过的目录是所求目录的上级或根目录时接受", limit, async context => {
  const { root, scan, records } = await fixture(context, { workspaceScan: { result: { files: [], skippedDirectories: [".", "src"] } } });
  await fs.mkdir(path.join(root, "src/deep"));
  assert.deepEqual((await glob(root, scan, { path: "src/deep" })).unreadableDirectories, [".", "src"]);
  assert.deepEqual(await records(), []);
});

for (const result of [{ files: [] }, { files: null, skippedDirectories: [] }, { files: [1], skippedDirectories: [] }, { files: [], skippedDirectories: [], truncated: true }]) {
  test(`结果结构不符时回退：${JSON.stringify(result)}`, limit, async context => {
    const { root, scan, records } = await fixture(context, { workspaceScan: { result } });
    assert.deepEqual(await glob(root, scan), await glob(root, undefined));
    assert.deepEqual((await records()).map(({ reason }) => reason), ["invalid_result"]);
  });
}

for (const [reason, args] of [["unsupported_glob", { pattern: "+(a).ts" }], ["unsupported_glob", { pattern: "src\\*.ts" }], ["unsupported_lone_surrogate", { cursor: "\ud800" }], ["unsupported_lone_surrogate", { pattern: "\ud800" }]] as const) {
  test(`Go 不支持的输入不启动进程，直接以 ${reason} 回退：${JSON.stringify(args)}`, limit, async context => {
    const { root, scan, pids, records } = await fixture(context);
    assert.deepEqual(await glob(root, scan, args), await glob(root, undefined, args));
    assert.deepEqual(await pids(), []);
    assert.deepEqual((await records()).map(({ t: _time, ...record }) => record), [{ module: "workspaceScan", reason, count: 1 }]);
  });
}

test("服务端报错、超时和修订号不符时回退，结果与 TypeScript 相同", limit, async context => {
  for (const [server, reason] of [
    [{ workspaceScan: { error: "unsupported_filename_encoding" } }, "unsupported_filename_encoding"],
    [{ workspaceScan: { hang: true } }, "deadline_exceeded"],
    [{ revisions: { "workspace.scan": 2 } }, "method_revision_mismatch"],
    [{ revisions: null }, "method_revision_mismatch"]
  ] as [ServerOptions, string][]) {
    const { root, scan, records } = await fixture(context, server, 200);
    assert.deepEqual(await glob(root, scan), await glob(root, undefined), reason);
    assert.deepEqual((await records()).map(record => record.reason), [reason]);
  }
});

test("调用方取消时抛出原因，不回退也不留记录", limit, async context => {
  const { root, scan, requests, records } = await fixture(context, { workspaceScan: { hang: true } });
  const controller = new AbortController();
  const reason = new Error("user stopped");
  const running = glob(root, scan, {}, controller.signal);
  let settled = false;
  running.then(() => { settled = true; }, () => { settled = true; });
  while (!settled && !(await requests()).length) await new Promise(resolve => setTimeout(resolve, 10));
  const readdir = context.mock.method(fs, "readdir");
  controller.abort(reason);
  await assert.rejects(running, error => error === reason);
  assert.equal(readdir.mock.callCount(), 0, "取消之后不能再用 TypeScript 扫描");
  assert.deepEqual(await records(), []);
});

test("反复回退时按次数稀疏写入记录，关闭时补写最后的次数", limit, async context => {
  const { root, scan, records } = await fixture(context, { workspaceScan: { error: "internal" } });
  for (let index = 0; index < 7; index += 1) await glob(root, scan, { path: "src", pattern: "src/*.ts" });
  const written = await records();
  assert.deepEqual(written.map(({ count }) => count), [1, 2, 4, 7]);
  assert.doesNotMatch(JSON.stringify(written), /secret|src/u);
});

test("记录写不进去时工具照常返回", limit, async context => {
  const { base, root } = await fixture(context);
  await fs.writeFile(path.join(base, "target"), "");
  const linked = path.join(base, "linked");
  await fs.mkdir(linked);
  await fs.symlink(path.join(base, "target"), path.join(linked, "go-backend.jsonl"));
  for (const directory of [path.join(base, "missing"), linked]) {
    const { scanWorkspace, close } = openRuntimeGoBackend({ enabled: true, modules, binaryPath: "missing" }, directory);
    assert.deepEqual(await glob(root, scanWorkspace), await glob(root, undefined));
    await close();
  }
  assert.equal(await fs.readFile(path.join(base, "target"), "utf8"), "", "不能顺着软链写到别处");
});

async function runtimeFixture(context: TestContext, server: ServerOptions, goBackend: (binaryPath: string) => AgentConfig["goBackend"]) {
  const value = await fixture(context, server);
  const previous = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = path.join(value.base, "agent");
  context.after(() => { if (previous === undefined) delete process.env.BINY_AGENT_DIR; else process.env.BINY_AGENT_DIR = previous; });
  const config: AgentConfig = {
    ...structuredClone(defaultConfig),
    goBackend: goBackend(await value.executable()),
    defaultModel: "local-test",
    providers: { local: { type: "ollama", baseUrl: "http://127.0.0.1:1/v1", requiresApiKey: false } },
    models: { "local-test": { ...defaultConfig.models["deepseek-v4-flash"]!, provider: "local", model: "local-test" } }
  };
  config.checkpoints.enabled = false;
  config.workspace.ignore = ignore;
  const configStore: AgentConfigStore = { load: async () => structuredClone(config), save: async () => undefined };
  const runtime = await createCommandRuntime(value.root, { configStore });
  const call = async (name: string, args: object) => await runtime.sessionCommand("ToolCall", { name, input: args });
  return { ...value, runtime, call, log: path.join(workspaceAgentDir(value.root), "logs/go-backend.jsonl") };
}

const snapshotOnly = { ...limit, skip: process.platform === "win32" && "Go 在 Windows 上不取快照" };
const snapshotText = async (file: string) => {
  const stat = await fs.stat(file, { bigint: true });
  return [stat.dev, stat.ino, stat.size, stat.mode, stat.nlink, stat.mtimeNs, stat.ctimeNs].join(":");
};

test("Grep 采用 Go 的快照，不再逐个打开没有命中的文件；没有快照的文件自己检查", snapshotOnly, async context => {
  const result = { files: ["a.ts", "gone.ts", "src/a.ts", "src/b.ts"], skippedDirectories: [], snapshots: [] as (string | null)[] };
  const { root } = await fixture(context);
  await fs.writeFile(path.join(root, "src/a.ts"), "nothing here\n");
  result.snapshots = [await snapshotText(path.join(root, "a.ts")), null, await snapshotText(path.join(root, "src/a.ts")), null];
  // 目录树要先建好才有快照，所以用第二个后端返回它。
  const backend = new GoBackend({ settings: { enabled: true, modules, binaryPath: process.execPath }, args: [serverScript, JSON.stringify({ workspaceScan: { result } })] });
  const open = context.mock.method(fs, "open");
  try {
    const found = await grep(root, createGoWorkspaceScanner(backend), { query: "needle" });
    assert.deepEqual([found.matches.map(match => match.path), found.unreadableFiles, found.scannedFiles], [["a.ts", "src/b.ts"], ["gone.ts"], 4]);
    const opened = open.mock.calls.map(call => path.relative(root, String(call.arguments[0])));
    assert.equal(opened.includes(path.join("src", "a.ts")), false);
  } finally { await backend.close(); }
});

test("取快照之后文件变了，Grep 不返回它的内容", snapshotOnly, async context => {
  const { root } = await fixture(context);
  const file = path.join(root, "a.ts");
  const result = { files: ["a.ts", "src/b.ts"], skippedDirectories: [], snapshots: [await snapshotText(file), await snapshotText(path.join(root, "src/b.ts"))] };
  await fs.appendFile(file, "needle again\n");
  const backend = new GoBackend({ settings: { enabled: true, modules, binaryPath: process.execPath }, args: [serverScript, JSON.stringify({ workspaceScan: { result } })] });
  try {
    const found = await grep(root, createGoWorkspaceScanner(backend), { query: "needle" });
    assert.deepEqual([found.matches.map(match => match.path), found.unreadableFiles], [["src/b.ts"], ["a.ts"]]);
  } finally { await backend.close(); }
});

for (const [name, snapshots] of [["数量不符", ["1:2:3:4:5:6:7"]], ["格式不符", ["1:2:3", null]], ["缺少快照", undefined]] as const) {
  test(`快照${name}时整个结果作废并回退`, snapshotOnly, async context => {
    const { root, scan, records } = await fixture(context, { workspaceScan: { result: { files: ["a.ts", "src/b.ts"], skippedDirectories: [], snapshots: snapshots ?? 0 } } });
    assert.deepEqual(await grep(root, scan, { query: "needle" }), await grep(root, undefined, { query: "needle" }));
    assert.deepEqual((await records()).map(({ reason }) => reason), ["invalid_result"]);
  });
}

test("运行时的 Glob 和 Grep 共用一个 Go 进程，关闭后进程退出", posixOnly, async context => {
  const { runtime, call, pids, requests, log } = await runtimeFixture(context, { workspaceScan: { result: { files: ["src/b.ts"], skippedDirectories: [] } } }, binaryPath => ({ enabled: true, modules, binaryPath }));
  try {
    assert.deepEqual(await pids(), [], "没有扫描之前不启动进程");
    assert.match(JSON.stringify(await call("Glob", {})), /src\/b\.ts/u);
    await call("Glob", {});
    await call("Grep", { query: "needle" });
    assert.equal((await requests()).length, 3);
    assert.equal((await pids()).length, 1);
    assert.equal(isAlive((await pids())[0]!), true);
  } finally {
    await runtime.close();
  }
  assert.deepEqual((await pids()).filter(isAlive), []);
  await assert.rejects(fs.stat(log), { code: "ENOENT" });
});

test("运行时把回退写进工作区的 logs 目录", posixOnly, async context => {
  const { runtime, call, log } = await runtimeFixture(context, { workspaceScan: { error: "internal" } }, binaryPath => ({ enabled: true, modules, binaryPath }));
  try { await call("Glob", {}); } finally { await runtime.close(); }
  const text = await fs.readFile(log, "utf8");
  assert.equal(JSON.parse(text).reason, "internal");
  assert.doesNotMatch(text, /secret|root/u);
});

for (const [name, goBackend] of [
  ["总开关", { enabled: false, modules }],
  ["模块开关", { enabled: true, modules: { usageScan: true, workspaceScan: false, searchProjection: false } }]
] as const) {
  test(`${name}关闭时运行时不起进程、不写记录，结果来自 TypeScript`, posixOnly, async context => {
    const { root, runtime, call, pids, log } = await runtimeFixture(context, { workspaceScan: { result: { files: ["from-go"], skippedDirectories: [] } } }, binaryPath => ({ ...goBackend, binaryPath }));
    try {
      const text = JSON.stringify(await call("Glob", { pattern: "+(a).ts" })) + JSON.stringify(await call("Glob", {}));
      assert.doesNotMatch(text, /from-go/u);
      for (const file of (await glob(root, undefined)).files) assert.ok(text.includes(file), file);
    } finally { await runtime.close(); }
    assert.deepEqual(await pids(), []);
    await assert.rejects(fs.stat(log), { code: "ENOENT" });
  });
}

test("宿主进程被强制结束后，Go 进程读到标准输入关闭而退出", limit, async context => {
  const { root, base, pids } = await fixture(context);
  const options = { settings: { enabled: true, modules, binaryPath: process.execPath }, args: [serverScript, JSON.stringify({ workspaceScan: {}, markerFile: path.join(base, "started") })] };
  const owner = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), ownerScript, JSON.stringify({ options, root })], { stdio: ["ignore", "pipe", "inherit"] });
  context.after(() => { owner.kill("SIGKILL"); });
  await once(owner.stdout, "data");
  const [server] = await pids() as [number];
  assert.equal(isAlive(server), true);
  owner.kill("SIGKILL");
  await waitForExit(server);
});
