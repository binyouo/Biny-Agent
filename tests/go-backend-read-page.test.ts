import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { GoBackend } from "../src/runtime/goBackend/backend.js";
import { GoBackendFallbackLog } from "../src/runtime/goBackend/fallbackLog.js";
import { createGoPageReader, readPageTimeoutMs } from "../src/runtime/goBackend/readPage.js";
import { formatHashlineLine } from "../src/tools/file/hashline.js";
import { createReadFileTool, type ReadFileArgs } from "../src/tools/file/readFile.js";
import type { ReadPageProvider } from "../src/tools/types.js";

const serverScript = fileURLToPath(new URL("./go-backend-client-server.mjs", import.meta.url));
const limit = { timeout: 30_000 };
const on = { enabled: true, modules: { usageScan: false, workspaceScan: false, searchProjection: false, readPage: true } };

interface ServerOptions {
  readPage?: { hang?: boolean; error?: string; result?: unknown; generate?: { lines: number; width: number } };
  handshake?: string;
  revisions?: Record<string, number> | null;
}

async function fixture(context: TestContext, server: ServerOptions = {}, timeoutMs?: number, settings: Partial<typeof on> = {}) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "go-read-page-")));
  const root = path.join(base, "root");
  const logs = path.join(base, "logs");
  await fs.mkdir(root);
  await fs.mkdir(logs);
  await fs.writeFile(path.join(root, "file.txt"), "one\ntwo\r\nthree\nfour");
  const markerFile = path.join(base, "started");
  const requestsFile = path.join(base, "requests");
  const log = new GoBackendFallbackLog(logs);
  const backend = new GoBackend({
    settings: { ...on, binaryPath: process.execPath, ...settings },
    args: [serverScript, JSON.stringify({ readPage: {}, ...server, markerFile, requestsFile })],
    onFallback: fallback => log.record(fallback)
  });
  const lines = async (file: string) => (await fs.readFile(file, "utf8").catch(() => "")).split("\n").filter(Boolean);
  context.after(async () => {
    await backend.close();
    await log.close();
    for (const pid of (await lines(markerFile)).map(Number)) try { process.kill(pid, "SIGKILL"); } catch { /* 已经退出 */ }
    await fs.rm(base, { recursive: true, force: true });
  });
  return {
    root, readPage: createGoPageReader(backend, timeoutMs),
    pids: async () => (await lines(markerFile)).map(Number),
    requests: async () => (await lines(requestsFile)).map(line => JSON.parse(line) as { params: Record<string, unknown>; deadlineMs: number }),
    reasons: async () => { await log.close(); return (await lines(path.join(logs, "go-backend.jsonl"))).map(line => (JSON.parse(line) as { module: string; reason: string }).reason); }
  };
}

async function read(root: string, readPage: ReadPageProvider | undefined, args: ReadFileArgs = { path: "file.txt" }, hashline = false, signal?: AbortSignal) {
  const execution = await createReadFileTool({ workspaceRoot: root, ignore: [], readPage }, hashline).resolveExecution(args);
  if ("isError" in execution) throw new Error(execution.errorMessage);
  return await execution.execute({ toolCallId: "read", operationId: "read", signal });
}

for (const [name, settings] of [["总开关", { enabled: false }], ["模块开关", { modules: { ...on.modules, readPage: false } }], ["没写的模块开关", { modules: { usageScan: true, workspaceScan: true, searchProjection: true } }]] as const) {
  test(`${name}关着时不起进程，输出与没有 Go 时相同`, limit, async context => {
    const { root, readPage, pids, reasons } = await fixture(context, { readPage: { result: { content: "from go", lines: 1, hasMore: false } } }, undefined, settings);
    assert.deepEqual(await read(root, readPage), await read(root, undefined));
    await assert.rejects(read(root, readPage, { path: "missing.txt" }), /ENOENT/u);
    assert.deepEqual(await pids(), []);
    assert.deepEqual(await reasons(), []);
  });
}

test("Go 给出的页被采用，请求带绝对路径、填好的默认值和超时", limit, async context => {
  const { root, readPage, requests, reasons } = await fixture(context, { readPage: { result: { content: "from go\nsecond", lines: 2, hasMore: true } } });
  assert.deepEqual(await read(root, readPage, { path: "file.txt", startLine: 3, lineCount: 2 }), { path: "file.txt", content: "from go\nsecond", startLine: 3, endLine: 4, hasMore: true, nextStartLine: 5 });
  await read(root, readPage);
  assert.deepEqual(await requests(), [
    { params: { path: path.join(root, "file.txt"), startLine: 3, lineCount: 2 }, deadlineMs: readPageTimeoutMs },
    { params: { path: path.join(root, "file.txt"), startLine: 1, lineCount: 200 }, deadlineMs: readPageTimeoutMs }
  ]);
  assert.deepEqual(await reasons(), ["invalid_result"], "第二个请求要 200 行，两行的页不能还有更多");
});

test("空页被采用，endLine 在 startLine 之前", limit, async context => {
  const { root, readPage } = await fixture(context);
  assert.deepEqual(await read(root, readPage, { path: "file.txt", startLine: 9 }), { path: "file.txt", content: "", startLine: 9, endLine: 8, hasMore: false, nextStartLine: undefined });
});

const fallbacks: [string, ServerOptions, string, number?][] = [
  ["Go 拒绝", { readPage: { error: "unsupported_text_encoding" } }, "unsupported_text_encoding"],
  ["Go 报内部错误", { readPage: { error: "internal" } }, "internal"],
  ["进程起不来", { handshake: "exit" }, "process_exited"],
  ["修订号不同", { revisions: { "read.page": 2 } }, "method_revision_mismatch"],
  ["等不到回复", { readPage: { hang: true } }, "deadline_exceeded", 50],
  ["行数与 content 不符", { readPage: { result: { content: "a\nb", lines: 1, hasMore: false } } }, "invalid_result"],
  ["空页带着内容", { readPage: { result: { content: "a", lines: 0, hasMore: false } } }, "invalid_result"],
  ["行数超过请求", { readPage: { result: { content: "a\nb\nc", lines: 3, hasMore: false } } }, "invalid_result"],
  ["没取满的页说还有更多", { readPage: { result: { content: "a", lines: 1, hasMore: true } } }, "invalid_result"],
  ["content 超过 1 MiB", { readPage: { result: { lines: 1, hasMore: false }, generate: { lines: 1, width: 1024 * 1024 + 1 } } }, "invalid_result"],
  ["hasMore 不是布尔值", { readPage: { result: { content: "a", lines: 1, hasMore: "no" } } }, "invalid_result"],
  ["缺少字段", { readPage: { result: { content: "a", lines: 1 } } }, "invalid_result"],
  ["多出字段", { readPage: { result: { content: "a", lines: 1, hasMore: false, path: "/x" } } }, "invalid_result"],
  ["行数不是整数", { readPage: { result: { content: "a", lines: 1.5, hasMore: false } } }, "invalid_result"],
  ["content 含孤立代理项", { readPage: { result: { content: "\ud800", lines: 1, hasMore: false } } }, "invalid_result"]
];
for (const [name, server, reason, timeoutMs] of fallbacks) {
  test(`${name}时回退，输出和报错与没有 Go 时相同`, limit, async context => {
    const { root, readPage, reasons } = await fixture(context, server, timeoutMs);
    const args = { path: "file.txt", startLine: 2, lineCount: 2 };
    assert.deepEqual(await read(root, readPage, args), await read(root, undefined, args));
    assert.deepEqual(await read(root, readPage, args, true), await read(root, undefined, args, true));
    // 假服务端不看路径，用同样的参数读一个不存在的文件：报错必须来自原有路径。
    const missing = { ...args, path: "missing.txt" };
    const expected = await read(root, undefined, missing).catch((error: unknown) => error as Error);
    await assert.rejects(read(root, readPage, missing), (error: Error) => error.message === expected.message && !error.message.includes("secret"));
    assert.equal((await reasons())[0], reason);
  });
}

test("hashline 打开时给 Go 的页逐行加前缀；加了前缀超过上限就不采用", limit, async context => {
  const { root, readPage } = await fixture(context, { readPage: { result: { content: "alpha\nbeta", lines: 2, hasMore: true } } });
  const args = { path: "file.txt", startLine: 7, lineCount: 2 };
  assert.equal((await read(root, readPage, args, true)).content, `${formatHashlineLine("alpha", 7)}\n${formatHashlineLine("beta", 8)}`);
  // 2000 行各 523 字节：不带前缀 1047999 字节，放得进一页；带前缀放不进。
  const content = Array.from({ length: 2000 }, () => "y".repeat(523)).join("\n");
  const full = await fixture(context, { readPage: { result: { lines: 2000, hasMore: false }, generate: { lines: 2000, width: 523 } } });
  const whole = { path: "file.txt", lineCount: 2000 };
  assert.equal((await read(full.root, full.readPage, whole)).content, content);
  assert.deepEqual(await read(full.root, full.readPage, whole, true), await read(full.root, undefined, whole, true));
  assert.deepEqual(await full.reasons(), [], "这不是 Go 的失败，不记回退");
});

test("取消传到请求上，取消后不回退重读", limit, async context => {
  const { root, readPage, reasons } = await fixture(context, { readPage: { hang: true } });
  const controller = new AbortController();
  setTimeout(() => controller.abort(new Error("stop reading")), 100);
  await assert.rejects(read(root, readPage, undefined, false, controller.signal), /stop reading/u);
  assert.deepEqual(await reasons(), []);
});

test("路径不是规范化的绝对路径、含孤立代理项或 NUL 时不发请求，也不起进程", limit, async context => {
  const { root, readPage, pids, requests, reasons } = await fixture(context);
  for (const file of [`${root}//file.txt`, `${root}/./file.txt`, `${root}/x/../file.txt`, `${root}/file.txt/`, "file.txt", `${root}/\ud800.txt`, `${root}/a\u0000b`]) {
    assert.equal(await readPage({ path: file, startLine: 1, lineCount: 1 }), undefined);
  }
  assert.deepEqual(await pids(), []);
  assert.deepEqual(await requests(), []);
  assert.deepEqual(new Set(await reasons()), new Set(["unsupported_path", "unsupported_lone_surrogate"]));
});

test("归档引用不交给 readPage", limit, async context => {
  const { root } = await fixture(context);
  let calls = 0;
  const spy: ReadPageProvider = async () => { calls += 1; return undefined; };
  await read(root, spy, { path: ".biny/tool-results/missing.json" }).catch(() => undefined);
  assert.equal(calls, 0);
  await read(root, spy);
  assert.equal(calls, 1);
});
