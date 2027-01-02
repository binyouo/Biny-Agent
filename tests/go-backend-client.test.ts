import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { loadConfig, loadConfigFile, saveConfigFile } from "../src/config/loader.js";
import { configSchema, defaultConfig, type GoBackendConfig } from "../src/config/schema.js";
import { GoBackend, type GoBackendCall, type GoBackendOptions, type GoBackendOutcome } from "../src/runtime/goBackend/backend.js";
import { GoBackendClient } from "../src/runtime/goBackend/client.js";
import { FrameDecoder, GoBackendError, goBackendMaxFrameBytes, type GoBackendFailureReason } from "../src/runtime/goBackend/protocol.js";

const serverScript = fileURLToPath(new URL("./go-backend-client-server.mjs", import.meta.url));
const exitScript = fileURLToPath(new URL("./go-backend-client-exit.ts", import.meta.url));
const limit = { timeout: 20_000 };

interface ServerOptions {
  handshake?: "mismatch" | "lateMismatch" | "reject" | "emptyId" | "silent" | "exit";
  replyVersion?: number;
  ignoreEof?: boolean;
  revisions?: Record<string, unknown> | null;
}

async function fixture(context: TestContext, server: ServerOptions = {}, settings: Partial<GoBackendConfig> = {}, extra: Partial<GoBackendOptions> = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "go-backend-client-"));
  const markerFile = path.join(root, "started");
  const options: GoBackendOptions = {
    settings: { enabled: true, modules: { usageScan: true, workspaceScan: false, searchProjection: false }, binaryPath: process.execPath, ...settings },
    projectRoot: root,
    args: [serverScript, JSON.stringify({ ...server, markerFile })],
    ...extra
  };
  const backend = new GoBackend(options);
  context.after(async () => {
    await backend.close();
    await rm(root, { recursive: true, force: true });
  });
  const pids = async (): Promise<number[]> => (await readFile(markerFile, "utf8").catch(() => "")).split("\n").filter(Boolean).map(Number);
  return { root, options, backend, pids };
}

function call(method: string, { params, ...extra }: Partial<Omit<GoBackendCall<unknown>, "params">> & { params?: Record<string, unknown> } = {}): GoBackendCall<unknown> {
  return { method, params: () => params ?? {}, timeoutMs: 10_000, parse: result => result, typescript: () => "typescript result", ...extra };
}

function assertFallback(outcome: GoBackendOutcome<unknown>, reason: GoBackendFailureReason): string {
  assert.equal(outcome.source, "typescript");
  assert.equal(outcome.value, "typescript result");
  assert.ok(outcome.source === "typescript" && outcome.fallback);
  assert.equal(outcome.fallback.reason, reason);
  return outcome.fallback.message;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("配置默认全部关闭，旧配置和部分配置都能补齐", () => {
  const { goBackend: _goBackend, ...older } = defaultConfig;
  const off = { enabled: false, modules: { usageScan: false, workspaceScan: false, searchProjection: false }, binaryPath: undefined };
  assert.deepEqual(defaultConfig.goBackend, off);
  assert.deepEqual(configSchema.parse(older).goBackend, off);
  assert.deepEqual({ binaryPath: undefined, ...configSchema.parse({ ...older, goBackend: { enabled: true } }).goBackend }, { ...off, enabled: true });
});

test("项目设置不能打开 Go 后端或指定要执行的程序", async context => {
  const root = await mkdtemp(path.join(os.tmpdir(), "go-backend-config-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, ".biny"));
  await writeFile(path.join(root, ".biny/settings.json"), JSON.stringify({ format: "biny-project-settings", configVersion: 2, goBackend: { enabled: true, binaryPath: "./evil" } }));
  await assert.rejects(loadConfig(root, { globalDir: path.join(root, "global") }), /Invalid project .*goBackend/su);
  for (const modules of [{ workspaceScan: true }, { searchProjection: true }, { sessionSummary: true }, { sessionMessages: true }]) {
    await writeFile(path.join(root, ".biny/settings.json"), JSON.stringify({ format: "biny-project-settings", configVersion: 2, goBackend: { modules } }));
    await assert.rejects(loadConfig(root, { globalDir: path.join(root, "global") }), /Invalid project .*goBackend/su);
  }
});

test("goBackend 为默认值时不写入配置文件，其他值照常写入并读回", async context => {
  const root = await mkdtemp(path.join(os.tmpdir(), "go-backend-config-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const stored = async () => JSON.parse(await readFile(path.join(root, "config.json"), "utf8")) as Record<string, unknown>;
  await saveConfigFile(root, defaultConfig);
  assert.equal(Object.hasOwn(await stored(), "goBackend"), false, "不认识这个键的旧版本要能继续读取共用的配置");
  assert.deepEqual((await loadConfigFile(root)).goBackend, defaultConfig.goBackend);
  for (const goBackend of [
    { enabled: true, modules: { usageScan: false, workspaceScan: false, searchProjection: false } }, { enabled: false, modules: { usageScan: true, workspaceScan: false, searchProjection: false } },
    { enabled: false, modules: { usageScan: false, workspaceScan: true, searchProjection: false } },
    { enabled: false, modules: { usageScan: false, workspaceScan: false, searchProjection: true } },
    { enabled: false, modules: { usageScan: false, workspaceScan: false, searchProjection: false, sessionSummary: true } },
    { enabled: false, modules: { usageScan: false, workspaceScan: false, searchProjection: false, sessionMessages: true } },
    { enabled: false, modules: { usageScan: false, workspaceScan: false, searchProjection: false }, binaryPath: "/opt/biny-server" }
  ]) {
    await saveConfigFile(root, { ...defaultConfig, goBackend });
    assert.deepEqual((await stored()).goBackend, goBackend);
    assert.deepEqual((await loadConfigFile(root)).goBackend, goBackend);
  }
  await saveConfigFile(root, defaultConfig);
  assert.equal(Object.hasOwn(await stored(), "goBackend"), false);
});

for (const [name, settings] of [
  ["总开关", { enabled: false }],
  ["模块开关", { modules: { usageScan: false, workspaceScan: true, searchProjection: true } }]
] as const) {
  test(`${name}关闭时不起子进程，结果和异常与 TS 实现一致`, limit, async context => {
    const { backend, pids } = await fixture(context, {}, settings);
    const value = { total: 3 };
    const outcome = await backend.run("usageScan", call("ping", { typescript: () => value }));
    assert.deepEqual(outcome, { source: "typescript", value });
    assert.equal(outcome.value, value);
    const failure = new Error("typescript failed");
    await assert.rejects(backend.run("usageScan", call("ping", { typescript: () => { throw failure; } })), error => error === failure);
    assert.deepEqual(await pids(), []);
  });
}

test("握手成功后走 Go，并发调用共用一个子进程，乱序响应按 id 对应", limit, async context => {
  const { backend, pids } = await fixture(context);
  let typescriptRuns = 0;
  const typescript = () => { typescriptRuns += 1; };
  const order: string[] = [];
  const run = async (ms: number) => {
    const outcome = await backend.run("usageScan", call("debug.sleep", { params: { ms }, typescript }));
    order.push(String(ms));
    return outcome;
  };
  const text = "中文🙂".repeat(100_000);
  const [slow, fast, echo] = await Promise.all([run(300), run(1), backend.run("usageScan", call("test.echo", { params: { text }, typescript }))]);
  assert.deepEqual(slow, { source: "go", value: { sleptMs: 300 } });
  assert.deepEqual(fast, { source: "go", value: { sleptMs: 1 } });
  assert.deepEqual(echo, { source: "go", value: { text } });
  assert.deepEqual(order, ["1", "300"]);
  assert.equal(typescriptRuns, 0);
  assert.equal((await pids()).length, 1);
});

test("发出的 hello 与业务请求符合协议 v1", limit, async context => {
  const { backend } = await fixture(context);
  const outcome = await backend.run("usageScan", call("test.seen", { timeoutMs: 4_321 }));
  const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  assert.deepEqual(outcome, { source: "go", value: { seen: [
    { id: "1", method: "hello", params: { protocolVersion: 1, clientVersion: version } },
    { id: "2", method: "test.seen", params: {}, deadlineMs: 4_321 }
  ] } });
});

test("未配置 binaryPath 时使用根目录下的 out/native/biny-server", limit, async context => {
  const { root, backend, pids } = await fixture(context, {}, { binaryPath: undefined });
  assertFallback(await backend.run("usageScan", call("ping")), "binary_not_found");
  const windows = process.platform === "win32";
  const binary = path.join(root, "out/native", windows ? "biny-server.exe" : "biny-server");
  await mkdir(path.dirname(binary), { recursive: true });
  await (windows ? copyFile : symlink)(process.execPath, binary);
  assert.deepEqual(await backend.run("usageScan", call("ping")), { source: "go", value: { pong: true } });
  assert.equal((await pids()).length, 1);
});

test("配置的 binaryPath 不存在时回退，不改用默认位置", limit, async context => {
  const { root, backend } = await fixture(context, {}, { binaryPath: "missing/biny-server" });
  await mkdir(path.join(root, "out/native"), { recursive: true });
  await writeFile(path.join(root, "out/native/biny-server"), "");
  assert.match(assertFallback(await backend.run("usageScan", call("ping")), "binary_not_found"), /missing/u);
});

test("文件存在但无法执行时为 spawn_failed", limit, async context => {
  const { root, backend } = await fixture(context, {}, { binaryPath: "not-executable" });
  await writeFile(path.join(root, "not-executable"), "plain text");
  await chmod(path.join(root, "not-executable"), 0o600);
  assertFallback(await backend.run("usageScan", call("ping")), "spawn_failed");
});

for (const [name, server, reason] of [
  ["服务端拒绝协议版本并退出", { handshake: "mismatch" }, "protocol_version_mismatch"],
  ["服务端退出后才读到版本不符的响应", { handshake: "lateMismatch" }, "protocol_version_mismatch"],
  ["服务端返回了别的协议版本", { replyVersion: 2 }, "protocol_version_mismatch"],
  ["服务端拒绝 hello", { handshake: "reject" }, "handshake_failed"],
  ["服务端不回应 hello", { handshake: "silent" }, "handshake_timeout"],
  ["服务端启动后立即退出", { handshake: "exit" }, "process_exited"]
] as const) {
  test(`${name}时以 ${reason} 回退并回收进程`, limit, async context => {
    const { backend, pids } = await fixture(context, server, {}, reason === "handshake_timeout" ? { handshakeTimeoutMs: 1_000 } : {});
    const message = assertFallback(await backend.run("usageScan", call("ping")), reason);
    if (reason === "process_exited") assert.match(message, /code 3.*refused to start/u);
    if (reason === "handshake_failed") assert.match(message, /invalid_request/u, "要能看出服务端给的错误码");
    await backend.close();
    assert.deepEqual((await pids()).filter(isAlive), []);
  });
}

test("握手返回的 methods 不含所需方法时不发请求", limit, async context => {
  const { backend } = await fixture(context);
  assertFallback(await backend.run("usageScan", call("usage.scan")), "method_not_available");
  const seen = await backend.run("usageScan", call("test.seen", { parse: result => (result as { seen: { method: string }[] }).seen.map(({ method }) => method) }));
  assert.deepEqual(seen.value, ["hello", "test.seen"]);
});

for (const [name, revisions] of [
  ["旧二进制没有 revisions", null],
  ["revisions 里没有这个方法", { "workspace.scan": 1 }],
  ["服务端较旧或较新", { "usage.scan": 2 }]
] as const) {
  test(`${name}时以 method_revision_mismatch 回退，不发请求，连接仍可用`, limit, async context => {
    const { backend, pids } = await fixture(context, { usageScan: {}, revisions });
    assertFallback(await backend.run("usageScan", call("usage.scan", { params: { contentBase64: "" } })), "method_revision_mismatch");
    const seen = await backend.run("usageScan", call("test.seen", { parse: result => (result as { seen: { method: string }[] }).seen.map(({ method }) => method) }));
    assert.deepEqual(seen, { source: "go", value: ["hello", "test.seen"] });
    assert.equal((await pids()).length, 1);
  });
}

test("修订号不是正整数时握手失败", limit, async context => {
  const { backend } = await fixture(context, { usageScan: {}, revisions: { "usage.scan": "1" } });
  assertFallback(await backend.run("usageScan", call("usage.scan")), "handshake_failed");
});

test("请求超时：服务端报告和客户端自己的计时都给出 deadline_exceeded，连接仍可用", limit, async context => {
  const { backend, pids } = await fixture(context, {}, {}, { maxConsecutiveTimeouts: 3 });
  assertFallback(await backend.run("usageScan", call("debug.sleep", { params: { ms: 60_000 }, timeoutMs: 50 })), "deadline_exceeded");
  assert.match(assertFallback(await backend.run("usageScan", call("test.hang", { timeoutMs: 50 })), "deadline_exceeded"), /within 50 ms/u);
  assert.equal((await backend.run("usageScan", call("ping"))).source, "go");
  assert.equal((await pids()).length, 1);
});

test("取消在途请求时通知服务端，抛出调用方的原因且不回退", limit, async context => {
  const { backend } = await fixture(context);
  await backend.run("usageScan", call("ping"));
  let typescriptRuns = 0;
  const typescript = () => { typescriptRuns += 1; };
  const controller = new AbortController();
  const reason = new Error("user stopped");
  const running = backend.run("usageScan", call("debug.sleep", { params: { ms: 60_000 }, signal: controller.signal, typescript }));
  // 等服务端确认收到之后再取消，这时请求一定在途。
  const received = async () => ((await backend.run("usageScan", call("test.seen"))).value as { seen: { method: string }[] }).seen.some(({ method }) => method === "debug.sleep");
  while (!await received());
  controller.abort(reason);
  await assert.rejects(running, error => error === reason);
  await assert.rejects(backend.run("usageScan", call("ping", { signal: controller.signal, typescript })), error => error === reason);
  assert.equal(typescriptRuns, 0);
  const seen = await backend.run("usageScan", call("test.seen"));
  const requests = (seen.value as { seen: { id: string; method: string; params: unknown }[] }).seen;
  const target = requests.find(({ method }) => method === "debug.sleep");
  assert.deepEqual(requests.find(({ method }) => method === "cancel")?.params, { targetId: target?.id });
});

test("握手期间取消不等握手结束", limit, async context => {
  const { backend, pids } = await fixture(context, { handshake: "silent" }, {}, { handshakeTimeoutMs: 15_000 });
  const controller = new AbortController();
  const reason = new Error("user stopped");
  let settled = false;
  const running = backend.run("usageScan", call("ping", { signal: controller.signal })).finally(() => { settled = true; });
  running.catch(() => undefined);
  // 服务端已经启动但不回应 hello，这时一定还在握手。
  while (!settled && !(await pids()).length) await new Promise(resolve => setTimeout(resolve, 10));
  controller.abort(reason);
  await assert.rejects(running, error => error === reason);
});

test("取消与 Go 的错误同时发生时抛出取消的原因，不回退也不留记录", limit, async context => {
  const fallbacks: unknown[] = [];
  const { backend } = await fixture(context, {}, {}, { onFallback: fallback => fallbacks.push(fallback) });
  let typescriptRuns = 0;
  const typescript = () => { typescriptRuns += 1; };
  for (const failing of ["check", "parse"] as const) {
    const controller = new AbortController();
    const reason = new Error(`stopped during ${failing}`);
    const fail = () => {
      controller.abort(reason);
      throw new GoBackendError("unsupported_glob", "not supported");
    };
    await assert.rejects(backend.run("usageScan", call("ping", { signal: controller.signal, typescript, [failing]: fail })), error => error === reason);
  }
  assert.equal(typescriptRuns, 0);
  assert.deepEqual(fallbacks, []);
});

test("子进程中途退出时所有在途请求立即失败，下次调用重新启动", limit, async context => {
  const { backend, pids } = await fixture(context);
  await backend.run("usageScan", call("ping"));
  const started = performance.now();
  const outcomes = await Promise.all([
    backend.run("usageScan", call("debug.sleep", { params: { ms: 60_000 } })),
    backend.run("usageScan", call("test.hang")),
    backend.run("usageScan", call("test.crash"))
  ]);
  assert.ok(performance.now() - started < 5_000, "不能等到各自的 10 秒超时");
  for (const outcome of outcomes) assert.match(assertFallback(outcome, "process_exited"), /code 7/u);
  assert.equal((await backend.run("usageScan", call("ping"))).source, "go");
  assert.equal((await pids()).length, 2);
});

for (const code of ["invalid_json", "frame_too_large", "invalid_request"] as const) {
  test(`id 为空的 ${code} 响应让全部在途请求以该原因失败并关闭连接，下次调用重建`, limit, async context => {
    const { backend, pids } = await fixture(context);
    const outcomes = await Promise.all([
      backend.run("usageScan", call("test.hang")),
      backend.run("usageScan", call("test.emptyId", { params: { code } }))
    ]);
    for (const outcome of outcomes) assertFallback(outcome, code);
    assert.equal((await backend.run("usageScan", call("ping"))).source, "go");
    const [first, ...rest] = await pids() as [number, ...number[]];
    assert.equal(rest.length, 1);
    while (isAlive(first)) await new Promise(resolve => setTimeout(resolve, 10));
  });
}

test("id 为空的错误算连接失败：成功过则重新计数，连续两次才冷却", limit, async context => {
  const { backend, pids } = await fixture(context, {}, {}, { now: () => 0 });
  const broken = async () => assertFallback(await backend.run("usageScan", call("test.emptyId", { params: { code: "invalid_json" } })), "invalid_json");
  await broken();
  assert.equal((await backend.run("usageScan", call("ping"))).source, "go");
  await broken();
  await broken();
  assert.match(assertFallback(await backend.run("usageScan", call("ping")), "cooling_down"), /invalid_json/u);
  assert.equal((await pids()).length, 3);
});

test("握手期间收到 id 为空的错误立即冷却", limit, async context => {
  const { backend, pids } = await fixture(context, { handshake: "emptyId" }, {}, { now: () => 0 });
  assertFallback(await backend.run("usageScan", call("ping")), "invalid_json");
  assertFallback(await backend.run("usageScan", call("ping")), "cooling_down");
  assert.equal((await pids()).length, 1);
});

test("带 id 的错误只影响那一条请求，不关闭连接，也不计入连接失败", limit, async context => {
  const { backend, pids } = await fixture(context, { usageScan: { refuse: { text: "", code: "unsupported_lone_surrogate" } } });
  const waiting = backend.run("usageScan", call("debug.sleep", { params: { ms: 300 } }));
  for (let index = 0; index < 3; index += 1) assertFallback(await backend.run("usageScan", call("usage.scan", { params: { contentBase64: "" } })), "unsupported_lone_surrogate");
  assert.equal((await waiting).source, "go");
  assert.equal((await pids()).length, 1);
});

test("损坏的响应、未知错误码和无法解析的结果各有原因", limit, async context => {
  const { backend } = await fixture(context);
  assert.match(assertFallback(await backend.run("usageScan", call("test.unknownCode")), "unknown_server_error"), /disk_on_fire/u);
  assertFallback(await backend.run("usageScan", call("ping", { parse: () => { throw new Error("unexpected shape"); } })), "invalid_result");
  assertFallback(await backend.run("usageScan", call("test.badFrame")), "invalid_response");
});

test("超过单帧上限的请求在本地拒绝，连接仍可用；超限的响应长度被拒绝", limit, async context => {
  const { backend, pids } = await fixture(context);
  assertFallback(await backend.run("usageScan", call("test.echo", { params: { text: "x".repeat(goBackendMaxFrameBytes) } })), "frame_too_large");
  assert.equal((await backend.run("usageScan", call("ping"))).source, "go");
  assert.equal((await pids()).length, 1);
  const header = Buffer.alloc(4);
  header.writeUInt32BE(goBackendMaxFrameBytes + 1);
  assert.throws(() => [...new FrameDecoder().push(header)], (error: unknown) => error instanceof GoBackendError && error.reason === "invalid_response");
});

test("握手失败后冷却期内直接走 TS，不再启动子进程，到期后重试", limit, async context => {
  let clock = 1_000;
  const { backend, pids } = await fixture(context, { handshake: "reject" }, {}, { cooldownMs: 500, now: () => clock });
  assertFallback(await backend.run("usageScan", call("ping")), "handshake_failed");
  clock += 499;
  assert.match(assertFallback(await backend.run("usageScan", call("ping")), "cooling_down"), /handshake_failed/u);
  assert.equal((await pids()).length, 1);
  clock += 1;
  assertFallback(await backend.run("usageScan", call("ping")), "handshake_failed");
  assert.equal((await pids()).length, 2);
});

test("启动失败后同样冷却，修好后到期恢复", limit, async context => {
  let clock = 0;
  const { root, options, backend } = await fixture(context, {}, { binaryPath: "not-executable" }, { cooldownMs: 500, now: () => clock });
  await writeFile(path.join(root, "not-executable"), "plain text", { mode: 0o600 });
  assertFallback(await backend.run("usageScan", call("ping")), "spawn_failed");
  options.settings.binaryPath = process.execPath;
  assertFallback(await backend.run("usageScan", call("ping")), "cooling_down");
  clock = 500;
  assert.equal((await backend.run("usageScan", call("ping"))).source, "go");
});

test("卡死的进程在连续超时达到阈值后被结束并重建，同一批并发超时只算一次", { ...limit, skip: process.platform === "win32" && "SIGSTOP is POSIX only" }, async context => {
  const { backend, pids } = await fixture(context, {}, {}, { maxConsecutiveTimeouts: 2 });
  await backend.run("usageScan", call("ping"));
  const [frozen] = await pids() as [number];
  process.kill(frozen, "SIGSTOP");
  const short = call("ping", { timeoutMs: 100 });
  for (const outcome of await Promise.all([1, 2, 3].map(() => backend.run("usageScan", short)))) assertFallback(outcome, "deadline_exceeded");
  assert.equal(isAlive(frozen), true, "一批并发超时不足以判定卡死");
  const waiting = backend.run("usageScan", call("ping"));
  assertFallback(await backend.run("usageScan", short), "deadline_exceeded");
  assertFallback(await waiting, "process_unresponsive");
  assert.equal((await backend.run("usageScan", call("ping"))).source, "go");
  const all = await pids();
  assert.equal(all.length, 2);
  await backend.close();
  assert.deepEqual(all.filter(isAlive), []);
});

test("只有一个方法连续超时、别的方法还在成功时，进程同样被结束并重建；再来一次后只暂停这个方法，到期后重试", limit, async context => {
  let clock = 0;
  const { backend, pids } = await fixture(context, {}, {}, { cooldownMs: 500, now: () => clock });
  const hang = call("test.hang", { timeoutMs: 50 });
  const ping = async () => assert.equal((await backend.run("usageScan", call("ping"))).source, "go");
  for (const processes of [2, 3]) {
    assertFallback(await backend.run("usageScan", hang), "deadline_exceeded");
    await ping();
    assertFallback(await backend.run("usageScan", hang), "deadline_exceeded");
    await ping();
    assert.equal((await pids()).length, processes);
  }
  assert.match(assertFallback(await backend.run("usageScan", hang), "cooling_down"), /test\.hang is paused/u);
  await ping();
  assert.equal((await pids()).length, 3);
  clock = 500;
  assertFallback(await backend.run("usageScan", hang), "deadline_exceeded");
});

test("一个方法成功之后，它的连续超时重新计数", limit, async context => {
  const { backend, pids } = await fixture(context);
  const slow = call("debug.sleep", { params: { ms: 60_000 }, timeoutMs: 50 });
  for (let round = 0; round < 3; round += 1) {
    assertFallback(await backend.run("usageScan", slow), "deadline_exceeded");
    assert.equal((await backend.run("usageScan", call("ping"))).source, "go");
    assert.equal((await backend.run("usageScan", call("debug.sleep", { params: { ms: 1 } }))).source, "go");
  }
  assert.equal((await pids()).length, 1);
});

/** test.reply 按 as 回应，见 go-backend-client-server.mjs。as 为 none 时不回应，由本端的计时结束这次等待。 */
const silent = call("test.reply", { params: { as: "none" }, timeoutMs: 50 });
const refusal = call("test.reply", { params: { as: "refusal" } });
const replies: [name: string, request: GoBackendCall<unknown>, expected: GoBackendFailureReason | "go"][] = [
  ["成功", call("test.reply"), "go"],
  ["拒绝", refusal, "unsupported_lone_surrogate"],
  ["服务端报告的 deadline_exceeded", call("test.reply", { params: { as: "deadline" } }), "deadline_exceeded"]
];

async function assertOutcome(backend: GoBackend, request: GoBackendCall<unknown>, expected: GoBackendFailureReason | "go"): Promise<void> {
  const outcome = await backend.run("usageScan", request);
  if (expected === "go") assert.equal(outcome.source, "go");
  else assertFallback(outcome, expected);
}

for (const [name, request, expected] of replies) {
  test(`两次等不到回复之间收到${name}：这个方法的连续超时重新计数，不结束进程`, limit, async context => {
    const { backend, pids } = await fixture(context);
    for (let round = 0; round < 3; round += 1) {
      assertFallback(await backend.run("usageScan", silent), "deadline_exceeded");
      await assertOutcome(backend, request, expected);
    }
    assert.equal((await pids()).length, 1);
  });

  test(`暂停到期后收到${name}：这个方法让进程被结束的次数重新计数，再结束一次不会立刻暂停`, limit, async context => {
    let clock = 0;
    const { backend, pids } = await fixture(context, {}, {}, { cooldownMs: 500, now: () => clock });
    for (let round = 0; round < 2; round += 1) {
      assertFallback(await backend.run("usageScan", silent), "deadline_exceeded");
      assert.equal((await backend.run("usageScan", call("ping"))).source, "go");
      assertFallback(await backend.run("usageScan", silent), "deadline_exceeded");
      assert.equal((await backend.run("usageScan", call("ping"))).source, "go");
    }
    assert.match(assertFallback(await backend.run("usageScan", silent), "cooling_down"), /test\.reply is paused/u);
    clock = 500;
    await assertOutcome(backend, request, expected);
    assertFallback(await backend.run("usageScan", silent), "deadline_exceeded");
    assertFallback(await backend.run("usageScan", silent), "deadline_exceeded");
    await assertOutcome(backend, request, expected);
    assert.equal((await pids()).length, 4);
  });
}

test("服务端报告的 deadline_exceeded 说明进程有反应，连续多次也不结束进程", limit, async context => {
  const { backend, pids } = await fixture(context);
  for (let index = 0; index < 4; index += 1) {
    assert.match(assertFallback(await backend.run("usageScan", call("test.reply", { params: { as: "deadline" } })), "deadline_exceeded"), /request deadline exceeded/u);
  }
  assert.equal((await backend.run("usageScan", call("ping"))).source, "go");
  assert.equal((await pids()).length, 1);
});

test("本端超时之后才到的回复同样说明进程有反应", limit, async context => {
  const { backend, pids } = await fixture(context);
  const held = call("test.reply", { params: { as: "held" }, timeoutMs: 50 });
  for (let round = 0; round < 3; round += 1) {
    assertFallback(await backend.run("usageScan", held), "deadline_exceeded");
    // 扣住的请求在这里被回掉，回复先于 test.release 自己的回复到达。
    assert.equal((await backend.run("usageScan", call("test.release"))).source, "go");
  }
  assertFallback(await backend.run("usageScan", silent), "deadline_exceeded");
  assert.equal((await backend.run("usageScan", call("ping"))).source, "go");
  assert.equal((await pids()).length, 1);
});

test("合计的连续超时在任何方法得到回复后重新计数，拒绝也算", limit, async context => {
  const { backend, pids } = await fixture(context);
  assertFallback(await backend.run("usageScan", call("test.hang", { timeoutMs: 50 })), "deadline_exceeded");
  await assertOutcome(backend, refusal, "unsupported_lone_surrogate");
  assertFallback(await backend.run("usageScan", silent), "deadline_exceeded");
  await assertOutcome(backend, refusal, "unsupported_lone_surrogate");
  assert.equal((await pids()).length, 1);
});

test("一个方法连续等不到回复、别的方法只回拒绝时，照旧结束进程；再来一次后只暂停这个方法，到期后重试", limit, async context => {
  let clock = 0;
  const { backend, pids } = await fixture(context, {}, {}, { cooldownMs: 500, now: () => clock });
  const hang = call("test.hang", { timeoutMs: 50 });
  for (const processes of [2, 3]) {
    assertFallback(await backend.run("usageScan", hang), "deadline_exceeded");
    await assertOutcome(backend, refusal, "unsupported_lone_surrogate");
    assertFallback(await backend.run("usageScan", hang), "deadline_exceeded");
    await assertOutcome(backend, refusal, "unsupported_lone_surrogate");
    assert.equal((await pids()).length, processes);
  }
  assert.match(assertFallback(await backend.run("usageScan", hang), "cooling_down"), /test\.hang is paused/u);
  await assertOutcome(backend, refusal, "unsupported_lone_surrogate");
  assert.equal((await pids()).length, 3);
  clock = 500;
  assertFallback(await backend.run("usageScan", hang), "deadline_exceeded");
});

test("没有任何请求得到回复时，结束两次进程后整体冷却；握手的回复不算", limit, async context => {
  const { backend, pids } = await fixture(context, {}, {}, { now: () => 0 });
  for (let index = 0; index < 4; index += 1) assertFallback(await backend.run("usageScan", silent), "deadline_exceeded");
  assert.match(assertFallback(await backend.run("usageScan", call("ping")), "cooling_down"), /Go backend is paused after process_unresponsive/u);
  assert.equal((await pids()).length, 2);
});

test("重建后的进程没有成功过又失效时进入冷却，成功过则重新计数", limit, async context => {
  const { backend, pids } = await fixture(context, {}, {}, { now: () => 0 });
  const crash = async () => assertFallback(await backend.run("usageScan", call("test.crash")), "process_exited");
  await crash();
  assert.equal((await backend.run("usageScan", call("ping"))).source, "go");
  await crash();
  await crash();
  assert.match(assertFallback(await backend.run("usageScan", call("ping")), "cooling_down"), /process_exited/u);
  assert.equal((await pids()).length, 3);
});

const crashes = [
  ["连接级错误", call("test.emptyId", { params: { code: "invalid_json" } }), "invalid_json"],
  ["进程崩溃", call("test.crash"), "process_exited"]
] as const;

for (const [name, crash, reason] of crashes) {
  test(`每个进程先回拒绝再出${name}：拒绝不让异常退出重新计数，两次之后整体冷却，不再起新进程`, limit, async context => {
    const { backend, pids } = await fixture(context, {}, {}, { now: () => 0 });
    for (let round = 0; round < 2; round += 1) {
      await assertOutcome(backend, refusal, "unsupported_lone_surrogate");
      await assertOutcome(backend, crash, reason);
    }
    for (let index = 0; index < 3; index += 1) await assertOutcome(backend, refusal, "cooling_down");
    assert.match(assertFallback(await backend.run("usageScan", call("ping")), "cooling_down"), new RegExp(reason, "u"));
    assert.equal((await pids()).length, 2);
  });

  test(`${name}之间夹着成功的回复时不冷却，旁边的拒绝不影响`, limit, async context => {
    const { backend, pids } = await fixture(context, {}, {}, { now: () => 0 });
    for (let round = 0; round < 3; round += 1) {
      await assertOutcome(backend, refusal, "unsupported_lone_surrogate");
      await assertOutcome(backend, call("ping"), "go");
      await assertOutcome(backend, refusal, "unsupported_lone_surrogate");
      await assertOutcome(backend, crash, reason);
    }
    await assertOutcome(backend, call("ping"), "go");
    assert.equal((await pids()).length, 4);
  });

  test(`拒绝加${name}造成的冷却到期后恢复，成功之后重新计数`, limit, async context => {
    let clock = 0;
    const { backend, pids } = await fixture(context, {}, {}, { now: () => clock, cooldownMs: 500 });
    for (let round = 0; round < 2; round += 1) {
      await assertOutcome(backend, refusal, "unsupported_lone_surrogate");
      await assertOutcome(backend, crash, reason);
    }
    await assertOutcome(backend, call("ping"), "cooling_down");
    clock = 500;
    await assertOutcome(backend, call("ping"), "go");
    await assertOutcome(backend, refusal, "unsupported_lone_surrogate");
    await assertOutcome(backend, crash, reason);
    await assertOutcome(backend, call("ping"), "go");
    assert.equal((await pids()).length, 4);
  });
}

test("子进程拿不到调用方的密钥等环境变量", limit, async context => {
  process.env.GO_BACKEND_TEST_API_KEY = "secret";
  context.after(() => { delete process.env.GO_BACKEND_TEST_API_KEY; });
  const { backend } = await fixture(context);
  const { value } = await backend.run("usageScan", call("test.env")) as { value: { names: string[] } };
  for (const name of ["GO_BACKEND_TEST_API_KEY", "BINY_AGENT_DIR", "PATH"]) assert.equal(value.names.includes(name), false, name);
});

test("关闭时在途请求以 client_closed 失败，之后不再启动子进程", limit, async context => {
  const { backend, pids } = await fixture(context);
  await backend.run("usageScan", call("ping"));
  const running = backend.run("usageScan", call("test.hang"));
  await Promise.all([backend.close(), backend.close()]);
  assertFallback(await running, "client_closed");
  assertFallback(await backend.run("usageScan", call("ping")), "client_closed");
  const started = await pids();
  assert.equal(started.length, 1);
  assert.deepEqual(started.filter(isAlive), []);
});

test("服务端不理会标准输入关闭时，超过上限后强制结束", limit, async context => {
  const { options, pids } = await fixture(context, { ignoreEof: true });
  const client = new GoBackendClient({ binaryPath: process.execPath, args: options.args, clientVersion: "test", closeTimeoutMs: 200 });
  assert.deepEqual(await client.request("ping", {}, { timeoutMs: 10_000 }), { pong: true });
  await client.close();
  assert.equal(client.state, "stopped");
  assert.deepEqual((await pids()).filter(isAlive), []);
});

// 请求超时取 60 秒，长于下面 15 秒的强制结束：遗留的请求定时器会让进程等不到自行退出。
for (const [name, server, method, timeoutMs, expected] of [
  ["正常调用", {}, "ping", 60_000, { source: "go" }],
  ["请求超时", {}, "test.hang", 50, { source: "typescript", reason: "deadline_exceeded" }],
  ["子进程崩溃", {}, "test.crash", 60_000, { source: "typescript", reason: "process_exited" }],
  ["强制结束", { ignoreEof: true }, "ping", 60_000, { source: "go" }],
  ["启动失败", undefined, "ping", 60_000, { source: "typescript", reason: "spawn_failed" }]
] as const) {
  test(`${name}并关闭后，使用方进程能自行退出`, limit, async context => {
    const { root, options } = await fixture(context, server, {}, { closeTimeoutMs: 1_000 });
    if (!server) {
      options.settings.binaryPath = path.join(root, "not-executable");
      await writeFile(options.settings.binaryPath, "plain text", { mode: 0o600 });
    }
    const child = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), exitScript, JSON.stringify({ options, method, timeoutMs })], { stdio: ["ignore", "pipe", "inherit"] });
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => { output += chunk; });
    const timer = setTimeout(() => child.kill("SIGKILL"), 15_000);
    try {
      const [code] = await once(child, "close") as [number | null];
      assert.equal(code, 0, `进程没有自行退出：${output}`);
    } finally {
      clearTimeout(timer);
    }
    assert.deepEqual(JSON.parse(output), expected);
  });
}
