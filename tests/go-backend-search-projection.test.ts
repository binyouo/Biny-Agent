import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { workspaceAgentDir } from "../src/config/paths.js";
import { defaultConfig, type AgentConfig, type GoBackendConfig } from "../src/config/schema.js";
import type { AgentConfigStore } from "../src/config/store.js";
import { createCommandRuntime } from "../src/runtime/CommandRuntime.js";
import { GoBackend } from "../src/runtime/goBackend/backend.js";
import { GoBackendFallbackLog } from "../src/runtime/goBackend/fallbackLog.js";
import { createGoSearchProjector, searchProjectTimeoutMs } from "../src/runtime/goBackend/searchProjection.js";
import { SessionSearchIndex, sessionSearchDatabaseFileName } from "../src/session/searchIndex.js";
import type { SessionSearchBatchProjector } from "../src/session/searchProjection.js";

const serverScript = fileURLToPath(new URL("./go-backend-client-server.mjs", import.meta.url));
const ownerScript = fileURLToPath(new URL("./go-backend-search-projection-owner.ts", import.meta.url));
const limit = { timeout: 30_000 };
const modules = { usageScan: false, workspaceScan: false, searchProjection: true };

interface ServerOptions {
  searchProject?: { hang?: boolean; error?: string; result?: unknown };
  workspaceScan?: { hang?: boolean; error?: string; result?: unknown };
  revisions?: Record<string, number> | null;
}

const event = (value: object) => `${JSON.stringify(value)}\n`;
/** 五行，TypeScript 算出两行索引内容（第 1 行和第 5 行）。 */
const session = [
  event({ type: "user_message", messageId: "u1", time: "2026-12-31T00:00:00.000Z", content: "第一条 projection marker" }),
  "not json\n", "\n",
  event({ type: "tool_result", content: "ignored" }),
  event({ type: "assistant_message", messageId: "a1", content: "<think>hidden</think>可见的回答 visible answer" })
].join("");
const hex = (text: string) => Buffer.from(text).toString("hex").toUpperCase();

async function fixture(context: TestContext, server: ServerOptions = {}, settings: Partial<GoBackendConfig> = {}, timeoutMs?: number) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "go-search-projection-")));
  const logs = path.join(base, "logs");
  await fs.mkdir(logs);
  const markerFile = path.join(base, "started");
  const requestsFile = path.join(base, "requests");
  const options = { settings: { enabled: true, modules, binaryPath: process.execPath, ...settings }, args: [serverScript, JSON.stringify({ searchProject: {}, ...server, markerFile, requestsFile })] };
  const log = new GoBackendFallbackLog(logs);
  const backend = new GoBackend({ ...options, onFallback: fallback => log.record(fallback) });
  const lines = async (file: string) => (await fs.readFile(file, "utf8").catch(() => "")).split("\n").filter(Boolean);
  const pids = async () => (await lines(markerFile)).map(Number);
  context.after(async () => {
    await backend.close();
    await log.close();
    for (const pid of (await pids()).filter(isAlive)) process.kill(pid, "SIGKILL");
    await fs.rm(base, { recursive: true, force: true });
  });
  let roots = 0;
  /** 在一个新的数据目录里建一次索引，返回库里保存的内容。 */
  const indexed = async (text: string, project?: SessionSearchBatchProjector, signal?: AbortSignal) => {
    const root = path.join(base, `agent-${String(roots += 1)}`);
    await fs.mkdir(root);
    const file = path.join(root, "session.jsonl");
    await fs.writeFile(file, text);
    const index = new SessionSearchIndex(root, project);
    try { await index.indexSessionFile("session", file, signal); } finally { await index.close(); }
    return stored(root);
  };
  return {
    base, options, backend, indexed, pids, project: createGoSearchProjector(backend, timeoutMs),
    requests: async () => (await lines(requestsFile)).map(line => JSON.parse(line) as { bytes: number; deadlineMs: number }),
    records: async () => { await log.close(); return (await lines(path.join(logs, "go-backend.jsonl"))).map(line => JSON.parse(line) as { module: string; reason: string; count: number }); }
  };
}

/** 按字节读出，Node 22 的 node:sqlite 读文字时在 U+0000 处截断。 */
function stored(root: string): Array<Record<string, unknown>> {
  const database = new DatabaseSync(path.join(root, "search", sessionSearchDatabaseFileName));
  try {
    return database.prepare("SELECT message_id, role, time, hex(CAST(body AS BLOB)) AS body, hex(CAST(tokens AS BLOB)) AS tokens FROM session_transcripts ORDER BY rowid").all().map(row => ({ ...row }));
  } finally {
    database.close();
  }
}

function isAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function waitForExit(pid: number): Promise<void> {
  for (let attempt = 0; attempt < 100 && isAlive(pid); attempt += 1) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(isAlive(pid), false, `process ${String(pid)} is still running`);
}

test("两个开关都打开时索引写入 Go 算出的行，一批一个请求，共用一个子进程", limit, async context => {
  const rows = [
    { line: 1, messageId: "g1", role: "user", time: "t", content: "from go one", tokens: "from go one" },
    { line: 5, role: "assistant", content: "from go five", tokens: "from go five" }
  ];
  const { indexed, project, requests, pids, records } = await fixture(context, { searchProject: { result: { rows } } });
  const expected = [
    { message_id: "g1", role: "user", time: "t", body: hex("from go one"), tokens: hex("from go one") },
    { message_id: null, role: "assistant", time: null, body: hex("from go five"), tokens: hex("from go five") }
  ];
  assert.deepEqual(await indexed(session, project), expected);
  assert.deepEqual(await indexed(session, project), expected);
  assert.deepEqual(await requests(), Array.from({ length: 2 }, () => ({ bytes: Buffer.byteLength(session), deadlineMs: searchProjectTimeoutMs })));
  assert.equal((await pids()).length, 1);
  assert.deepEqual(await records(), []);
});

for (const [name, settings] of [
  ["总开关", { enabled: false }],
  ["模块开关", { modules: { usageScan: true, workspaceScan: true, searchProjection: false } }]
] as const) {
  test(`${name}关闭时不起子进程、不写记录，索引内容来自 TypeScript`, limit, async context => {
    const { indexed, project, pids, records } = await fixture(context, { searchProject: { result: { rows: [{ line: 1, role: "user", content: "from go", tokens: "from go" }] } } }, settings);
    const typescript = await indexed(session);
    assert.equal(typescript.length, 2);
    assert.deepEqual(await indexed(session, project), typescript);
    assert.deepEqual(await pids(), []);
    assert.deepEqual(await records(), []);
  });
}

const row = { line: 1, role: "user", content: "from go", tokens: "from go" };
for (const [name, result] of [
  ["行号为 0", { rows: [{ ...row, line: 0 }] }],
  ["行号不是整数", { rows: [{ ...row, line: 1.5 }] }],
  ["行号超出这一批", { rows: [{ ...row, line: 6 }] }],
  ["行号重复", { rows: [row, row] }],
  ["行号倒序", { rows: [{ ...row, line: 5 }, row] }],
  ["行数超过输入行数", { rows: [1, 2, 3, 4, 5, 6].map(line => ({ ...row, line })) }],
  ["role 不在允许的集合", { rows: [{ ...row, role: "system" }] }],
  ["tokens 是数组", { rows: [{ ...row, tokens: ["from", "go"] }] }],
  ["content 缺失", { rows: [{ line: 1, role: "user", tokens: "from go" }] }],
  ["messageId 为 null", { rows: [{ ...row, messageId: null }] }],
  ["time 不是文字", { rows: [{ ...row, time: 1 }] }],
  ["行里有多余字段", { rows: [{ ...row, extra: true }] }],
  ["结果里有多余字段", { rows: [row], more: 1 }],
  ["rows 不是数组", { rows: {} }],
  ["没有 rows", {}]
] as const) {
  test(`Go 的结果不合格（${name}）时整批作废，改由 TypeScript 计算并留记录`, limit, async context => {
    const { indexed, project, requests, records } = await fixture(context, { searchProject: { result } });
    assert.deepEqual(await indexed(session, project), await indexed(session));
    assert.equal((await requests()).length, 1);
    assert.deepEqual((await records()).map(({ module, reason, count }) => ({ module, reason, count })), [{ module: "searchProjection", reason: "invalid_result", count: 1 }]);
  });
}

for (const [name, server, reason, sent] of [
  ["Go 拒绝这一批", { searchProject: { error: "unsupported_timestamp_format" } }, "unsupported_timestamp_format", 1],
  ["Go 内部出错", { searchProject: { error: "internal" } }, "internal", 1],
  ["二进制是旧的（修订号 1）", { revisions: { "search.project": 1 } }, "method_revision_mismatch", 0],
  ["二进制比客户端新（修订号 3）", { revisions: { "search.project": 3 } }, "method_revision_mismatch", 0],
  ["服务端没有报告修订号", { revisions: null }, "method_revision_mismatch", 0]
] as const) {
  test(`${name}时改由 TypeScript 计算，记录里只有原因`, limit, async context => {
    const { base, indexed, project, requests, records } = await fixture(context, server);
    assert.deepEqual(await indexed(session, project), await indexed(session));
    assert.equal((await requests()).length, sent);
    assert.deepEqual((await records()).map(({ module, reason, count }) => ({ module, reason, count })), [{ module: "searchProjection", reason, count: 1 }]);
    assert.doesNotMatch(await fs.readFile(path.join(base, "logs/go-backend.jsonl"), "utf8"), /marker|session text|visible/u);
  });
}

test("带 contextState 的一批照常发给 Go；旧二进制不会收到它，由 TypeScript 计算", limit, async context => {
  const contextState = { budget: { maxTokens: 1, usedTokens: 0, omitted: [], autoCompacted: false }, compactedMessages: 0 };
  const text = event({ type: "assistant_message", content: "final answer", contextState }) + event({ type: "assistant_message", content: "invalid state", contextState: {} });
  const current = await fixture(context, { searchProject: { result: { rows: [row] } } });
  assert.deepEqual(await current.indexed(text, current.project), [{ message_id: null, role: "user", time: null, body: hex("from go"), tokens: hex("from go") }]);
  assert.deepEqual((await current.requests()).map(({ bytes }) => bytes), [Buffer.byteLength(text)]);
  assert.deepEqual(await current.records(), []);
  const old = await fixture(context, { searchProject: { result: { rows: [row] } }, revisions: { "search.project": 1 } });
  assert.deepEqual(await old.indexed(text, old.project), [{ message_id: null, role: "assistant", time: null, body: hex("final answer"), tokens: hex("final answer") }]);
  assert.deepEqual(await old.requests(), []);
  assert.deepEqual((await old.records()).map(({ reason, count }) => ({ reason, count })), [{ reason: "method_revision_mismatch", count: 1 }]);
});

test("超过 4 MiB 的一批不发给 Go，也不起进程，原因单独记录；同一个文件里之后的批照常交给 Go", limit, async context => {
  const { indexed, project, requests, pids, records } = await fixture(context, { searchProject: { result: { rows: [row] } } });
  // 这一行 4.5 MB，自己成一批。
  const large = event({ type: "user_message", content: "word ".repeat(900_000) });
  const typescript = await indexed(large);
  assert.equal(typescript.length, 1);
  assert.deepEqual(await indexed(large, project), typescript);
  assert.deepEqual(await requests(), []);
  assert.deepEqual(await pids(), []);
  assert.deepEqual(await indexed(large + session, project), [...typescript, { message_id: null, role: "user", time: null, body: hex("from go"), tokens: hex("from go") }]);
  assert.deepEqual((await requests()).map(({ bytes }) => bytes), [Buffer.byteLength(session)]);
  assert.equal((await pids()).length, 1);
  assert.deepEqual((await records()).map(({ reason, count }) => ({ reason, count })), [{ reason: "search_batch_too_large", count: 1 }, { reason: "search_batch_too_large", count: 2 }]);
});

test("恰好 4 MiB 的一批发给 Go，多一个字节就不发", limit, async context => {
  const { indexed, project, requests, records } = await fixture(context, { searchProject: { result: { rows: [row] } } });
  const empty = Buffer.byteLength(event({ type: "user_message", content: "" }));
  /** 一行连同换行符恰好 bytes 字节，自己成一批。 */
  const lineOf = (bytes: number): string => {
    const words = Math.floor((bytes - empty) / 5);
    return event({ type: "user_message", content: "word ".repeat(words) + "a".repeat(bytes - empty - words * 5) });
  };
  const exact = lineOf(4 * 1024 * 1024);
  assert.equal(Buffer.byteLength(exact), 4_194_304);
  assert.deepEqual(await indexed(exact, project), [{ message_id: null, role: "user", time: null, body: hex("from go"), tokens: hex("from go") }]);
  assert.deepEqual((await requests()).map(({ bytes }) => bytes), [4_194_304]);
  const over = lineOf(4 * 1024 * 1024 + 1);
  assert.equal(Buffer.byteLength(over), 4_194_305);
  assert.deepEqual(await indexed(over, project), await indexed(over));
  assert.equal((await requests()).length, 1);
  assert.deepEqual((await records()).map(({ reason, count }) => ({ reason, count })), [{ reason: "search_batch_too_large", count: 1 }]);
});

test("计算方给出的行号不在这一批之内时，索引不使用这个结果，自己用 TypeScript 计算", limit, async context => {
  const { indexed } = await fixture(context);
  const typescript = await indexed(session);
  assert.equal(typescript.length, 2);
  for (const line of [0, -1, 6, 1.5]) {
    const outside: SessionSearchBatchProjector = async () => [
      { line: 1, role: "user", content: "from elsewhere", tokens: "from elsewhere" },
      { line, role: "user", content: "outside the batch", tokens: "outside the batch" }
    ];
    assert.deepEqual(await indexed(session, outside), typescript, `line ${String(line)}`);
  }
});

test("一批跨过多次读取时，交出去的字节和没有结果时的重算都用各行原来的内容", limit, async context => {
  const { indexed } = await fixture(context);
  // 100 行约 140 KB：不到一批的上限，但文件要分三次读（每次 64 KiB）。
  const text = Array.from({ length: 100 }, (_item, index) => event({ type: "user_message", messageId: `m${String(index)}`, content: `chunk marker ${String(index)} `.repeat(80) })).join("");
  assert.ok(Buffer.byteLength(text) > 2 * 64 * 1024 && Buffer.byteLength(text) < 256 * 1024);
  const typescript = await indexed(text);
  assert.equal(typescript.length, 100);
  const seen: Buffer[] = [];
  const observe: SessionSearchBatchProjector = async ({ bytes }) => {
    if (bytes) seen.push(Buffer.from(bytes));
    return undefined;
  };
  assert.deepEqual(await indexed(text, observe), typescript);
  assert.equal(seen.length, 1);
  assert.ok(Buffer.concat(seen).equals(Buffer.from(text)), "交出去的字节与文件内容不同");
});

test("Go 不回应时每批只等一个超时，连续超时后结束进程并暂停尝试，索引照常完成且不卡住调用方", limit, async context => {
  const { indexed, project, requests, pids, records } = await fixture(context, { searchProject: { hang: true } }, {}, 150);
  // 600 行分成 5 批。
  const text = Array.from({ length: 600 }, (_item, index) => event({ type: "user_message", messageId: `m${String(index)}`, content: `hang marker ${String(index)}` })).join("");
  const typescript = await indexed(text);
  assert.equal(typescript.length, 600);
  let previous = performance.now();
  let longestGap = 0;
  const tick = (): void => { const now = performance.now(); longestGap = Math.max(longestGap, now - previous); previous = now; };
  const heartbeat = setInterval(tick, 5);
  const started = performance.now();
  try { assert.deepEqual(await indexed(text, project), typescript); } finally { clearInterval(heartbeat); }
  const elapsed = performance.now() - started;
  context.diagnostic(`indexing with a hung server took ${String(Math.round(elapsed))} ms, longest caller gap ${String(Math.round(longestGap))} ms`);
  assert.ok(longestGap < 400, `caller timer blocked for ${String(Math.round(longestGap))} ms`);
  assert.ok(elapsed < 5_000, `indexing took ${String(Math.round(elapsed))} ms`);
  assert.equal((await requests()).length, 4);
  assert.deepEqual((await records()).map(({ reason, count }) => `${reason}:${String(count)}`), ["deadline_exceeded:1", "deadline_exceeded:2", "deadline_exceeded:4", "cooling_down:1"]);
  const started2 = await pids();
  assert.equal(started2.length, 2);
  for (const pid of started2) await waitForExit(pid);
});

test("只有 search.project 不回应、workspace.scan 照常成功时，同样在连续超时后结束进程，并且只暂停 search.project", limit, async context => {
  const { backend, indexed, project, requests, pids, records } = await fixture(
    context, { searchProject: { hang: true }, workspaceScan: {} }, { modules: { usageScan: false, workspaceScan: true, searchProjection: true } }, 150
  );
  const scan = async () => (await backend.run("workspaceScan", { method: "workspace.scan", timeoutMs: 10_000, parse: result => result, typescript: () => undefined })).source;
  // 2500 行分成 20 批。每一批之前都有一次成功的 workspace.scan：超时不按方法计数的话，每批都要等满一个超时。
  const text = Array.from({ length: 2_500 }, (_item, index) => event({ type: "user_message", messageId: `m${String(index)}`, content: `stall marker ${String(index)}` })).join("");
  const typescript = await indexed(text);
  assert.equal(typescript.length, 2_500);
  const scans: string[] = [];
  const interleaved: SessionSearchBatchProjector = async (batch, signal) => {
    scans.push(await scan());
    return await project(batch, signal);
  };
  const started = performance.now();
  assert.deepEqual(await indexed(text, interleaved), typescript);
  const elapsed = performance.now() - started;
  context.diagnostic(`indexing 20 batches with only search.project hung took ${String(Math.round(elapsed))} ms`);
  assert.deepEqual(scans, Array.from({ length: 20 }, () => "go"));
  // 两次超时结束进程，重建后再两次，之后的 16 批不再发给 Go。
  assert.equal((await requests()).filter(({ bytes }) => typeof bytes === "number").length, 4);
  assert.ok(elapsed < 5_000, `indexing took ${String(Math.round(elapsed))} ms`);
  assert.equal(await scan(), "go", "其他方法不受暂停影响");
  const [first, second, third, ...rest] = await pids() as [number, number, number, ...number[]];
  assert.deepEqual(rest, []);
  await waitForExit(first);
  await waitForExit(second);
  assert.equal(isAlive(third), true);
  assert.deepEqual((await records()).map(({ module, reason, count }) => `${module}:${reason}:${String(count)}`), [
    "searchProjection:deadline_exceeded:1", "searchProjection:deadline_exceeded:2", "searchProjection:deadline_exceeded:4",
    "searchProjection:cooling_down:1", "searchProjection:cooling_down:2", "searchProjection:cooling_down:4", "searchProjection:cooling_down:8", "searchProjection:cooling_down:16"
  ]);
});

test("取消时直接结束，不改用 TypeScript 重算，也不留记录", limit, async context => {
  const { base, indexed, project, requests, pids, records, backend } = await fixture(context, { searchProject: { hang: true } });
  const controller = new AbortController();
  const reason = new Error("caller cancelled indexing");
  const pending = indexed(session, project, controller.signal);
  pending.catch(() => undefined);
  while (!(await requests()).length) await new Promise(resolve => setTimeout(resolve, 20));
  controller.abort(reason);
  await assert.rejects(pending, error => error === reason);
  assert.deepEqual(stored(path.join(base, "agent-1")), []);
  assert.deepEqual(await records(), []);
  const [server] = await pids() as [number];
  assert.equal(isAlive(server), true, "取消一批不结束进程");
  await backend.close();
  await waitForExit(server);
});

test("索引 worker 超时被强制终止时，还在计算的那一批被取消", limit, async context => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "go-search-projection-deadline-"));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, "session.jsonl");
  await fs.writeFile(file, session);
  let batchSignal: AbortSignal | undefined;
  let called: () => void = () => undefined;
  const reached = new Promise<void>(resolve => { called = resolve; });
  const index = new SessionSearchIndex(root, async (_batch, signal) => await new Promise((_resolve, reject) => {
    batchSignal = signal;
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    called();
  }));
  try {
    context.mock.timers.enable({ apis: ["setTimeout"] });
    const pending = index.indexSessionFile("session", file);
    pending.catch(() => undefined);
    await reached;
    assert.equal(batchSignal?.aborted, false);
    context.mock.timers.tick(30_000);
    await assert.rejects(pending, /indexing timed out/u);
    assert.equal(batchSignal?.aborted, true);
  } finally {
    context.mock.timers.reset();
    await index.close();
  }
  assert.deepEqual(stored(root), []);
});

test("索引 worker 超时被强制终止后，Go 进程收到取消并继续由后端持有，后端关闭时退出", limit, async context => {
  const { base, backend, requests, pids, records } = await fixture(context, { searchProject: { hang: true } });
  const root = path.join(base, "agent-deadline");
  await fs.mkdir(root);
  const file = path.join(root, "session.jsonl");
  await fs.writeFile(file, session);
  // 这一批的超时比 worker 的 30 秒上限长，先到的是 worker 被终止。
  const index = new SessionSearchIndex(root, createGoSearchProjector(backend, 600_000));
  context.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const pending = index.indexSessionFile("session", file);
    pending.catch(() => undefined);
    while (!(await requests()).length) await new Promise(resolve => setImmediate(resolve));
    context.mock.timers.tick(30_000);
    await assert.rejects(pending, /indexing timed out/u);
  } finally {
    context.mock.timers.reset();
    await index.close();
  }
  assert.deepEqual(stored(root), []);
  const [server] = await pids() as [number];
  assert.equal((await pids()).length, 1);
  assert.equal(isAlive(server), true, "进程属于后端，不随 worker 结束");
  await backend.close();
  await waitForExit(server);
  assert.deepEqual(await records(), [], "被取消的一批不算回退");
});

async function owner(context: TestContext, mode: "stay" | "close") {
  const value = await fixture(context);
  const root = path.join(value.base, "agent-owner");
  await fs.mkdir(root);
  const file = path.join(root, "session.jsonl");
  await fs.writeFile(file, session);
  const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), ownerScript, JSON.stringify({ options: value.options, root, file, mode })], { stdio: ["ignore", "pipe", "inherit"] });
  context.after(() => { child.kill("SIGKILL"); });
  return { ...value, child };
}

test("宿主进程被强制结束后，Go 进程读到标准输入关闭而退出", limit, async context => {
  const { child, pids } = await owner(context, "stay");
  await once(child.stdout, "data");
  const [server] = await pids() as [number];
  assert.equal(isAlive(server), true);
  child.kill("SIGKILL");
  await waitForExit(server);
});

test("索引和后端关闭后宿主进程自然结束，没有遗留的进程和句柄", limit, async context => {
  const { child, pids } = await owner(context, "close");
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => { output += chunk; });
  const [code] = await once(child, "exit") as [number | null];
  assert.equal(code, 0);
  assert.deepEqual(JSON.parse(output), { count: 0 });
  const started = await pids();
  assert.equal(started.length, 1);
  assert.deepEqual(started.filter(isAlive), []);
});

async function runtimeFixture(context: TestContext, goBackend: Omit<GoBackendConfig, "binaryPath">) {
  const rows = [{ line: 1, role: "user", content: "from go runtime", tokens: "from go runtime" }];
  const value = await fixture(context, { searchProject: { result: { rows } }, workspaceScan: {} } as ServerOptions);
  const workspace = path.join(value.base, "workspace");
  await fs.mkdir(workspace);
  await fs.writeFile(path.join(workspace, "a.ts"), "needle\n");
  // 命令运行时只能从配置得到路径，用一个脚本代替二进制。
  const binaryPath = path.join(value.base, "biny-server");
  await fs.writeFile(binaryPath, `#!/bin/sh\nexec '${process.execPath}' '${value.options.args[0]!}' '${value.options.args[1]!}'\n`, { mode: 0o755 });
  const agentRoot = path.join(value.base, "agent");
  const previous = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = agentRoot;
  context.after(() => { if (previous === undefined) delete process.env.BINY_AGENT_DIR; else process.env.BINY_AGENT_DIR = previous; });
  const config: AgentConfig = {
    ...structuredClone(defaultConfig),
    goBackend: { ...goBackend, binaryPath },
    defaultModel: "local-test",
    providers: { local: { type: "ollama", baseUrl: "http://127.0.0.1:1/v1", requiresApiKey: false } },
    models: { "local-test": { ...defaultConfig.models["deepseek-v4-flash"]!, provider: "local", model: "local-test" } }
  };
  config.checkpoints.enabled = false;
  const configStore: AgentConfigStore = { load: async () => structuredClone(config), save: async () => undefined };
  const runtime = await createCommandRuntime(workspace, { configStore });
  /** 写一条用户消息并让会话更新索引，返回索引里这个会话的正文。 */
  const indexMessage = async (content: string) => {
    const recorder = runtime.agent.getSessionRecorder();
    recorder.record({ type: "user_message", content });
    await recorder.flush();
    await runtime.agent.flushSessionSearchIndex();
    return stored(agentRoot).map(({ body }) => Buffer.from(String(body), "hex").toString("utf8"));
  };
  return { ...value, runtime, indexMessage, log: path.join(workspaceAgentDir(workspace), "logs/go-backend.jsonl") };
}

const posixOnly = { ...limit, skip: process.platform === "win32" && "uses a shell script as the server" };

test("运行时的会话索引和文件扫描共用一个 Go 进程，首次用到才启动，关闭后进程退出", posixOnly, async context => {
  const { runtime, indexMessage, pids, requests, log } = await runtimeFixture(context, { enabled: true, modules: { usageScan: false, workspaceScan: true, searchProjection: true } });
  try {
    assert.deepEqual(await pids(), [], "没有用到之前不启动进程");
    assert.deepEqual(await indexMessage("runtime marker one"), ["from go runtime"]);
    await runtime.sessionCommand("ToolCall", { name: "Glob", input: {} });
    assert.equal((await indexMessage("runtime marker two")).length, 2);
    assert.equal((await requests()).length, 3);
    assert.equal((await pids()).length, 1);
    assert.equal(isAlive((await pids())[0]!), true);
  } finally {
    await runtime.close();
  }
  assert.deepEqual((await pids()).filter(isAlive), []);
  await assert.rejects(fs.stat(log), { code: "ENOENT" });
});

for (const [name, goBackend] of [
  ["总开关", { enabled: false, modules: { usageScan: true, workspaceScan: true, searchProjection: true } }],
  ["模块开关", { enabled: true, modules: { usageScan: true, workspaceScan: false, searchProjection: false } }],
  ["只开文件扫描", { enabled: true, modules: { usageScan: false, workspaceScan: true, searchProjection: false } }]
] as const) {
  test(`${name}时运行时的会话索引不起进程、不写记录，索引内容来自 TypeScript`, posixOnly, async context => {
    const { runtime, indexMessage, pids, requests, log } = await runtimeFixture(context, goBackend);
    try {
      assert.deepEqual(await indexMessage("runtime marker off"), ["runtime marker off"]);
    } finally { await runtime.close(); }
    assert.deepEqual(await pids(), []);
    assert.deepEqual(await requests(), []);
    await assert.rejects(fs.stat(log), { code: "ENOENT" });
  });
}
