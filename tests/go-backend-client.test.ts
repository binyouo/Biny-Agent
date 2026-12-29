import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { projectSettingsSchema } from "../src/config/projectSettings.js";
import { configSchema, defaultConfig, type GoBackendConfig } from "../src/config/schema.js";
import { GoBackend, type GoBackendCall, type GoBackendOptions, type GoBackendOutcome } from "../src/runtime/goBackend/backend.js";
import { GoBackendClient } from "../src/runtime/goBackend/client.js";
import { FrameDecoder, GoBackendError, goBackendMaxFrameBytes, type GoBackendFailureReason } from "../src/runtime/goBackend/protocol.js";

const serverScript = fileURLToPath(new URL("./go-backend-client-server.mjs", import.meta.url));
const exitScript = fileURLToPath(new URL("./go-backend-client-exit.ts", import.meta.url));
const limit = { timeout: 20_000 };

interface ServerOptions {
  handshake?: "mismatch" | "lateMismatch" | "reject" | "silent" | "exit";
  replyVersion?: number;
  ignoreEof?: boolean;
}

async function fixture(context: TestContext, server: ServerOptions = {}, settings: Partial<GoBackendConfig> = {}, extra: Partial<GoBackendOptions> = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "go-backend-client-"));
  const markerFile = path.join(root, "started");
  const options: GoBackendOptions = {
    settings: { enabled: true, modules: { usageScan: true }, binaryPath: process.execPath, ...settings },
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

function call(method: string, extra: Partial<GoBackendCall<unknown>> = {}): GoBackendCall<unknown> {
  return { method, timeoutMs: 10_000, parse: result => result, typescript: () => "typescript result", ...extra };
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
  const off = { enabled: false, modules: { usageScan: false }, binaryPath: undefined };
  assert.deepEqual(defaultConfig.goBackend, off);
  assert.deepEqual(configSchema.parse(older).goBackend, off);
  assert.deepEqual({ binaryPath: undefined, ...configSchema.parse({ ...older, goBackend: { enabled: true } }).goBackend }, { ...off, enabled: true });
});

test("项目设置不能打开 Go 后端或指定要执行的程序", () => {
  assert.equal(projectSettingsSchema.safeParse({ goBackend: { enabled: true, binaryPath: "./evil" } }).success, false);
});

for (const [name, settings] of [
  ["总开关", { enabled: false }],
  ["模块开关", { modules: { usageScan: false } }]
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

test("请求超时：服务端报告和客户端自己的计时都给出 deadline_exceeded，连接仍可用", limit, async context => {
  const { backend, pids } = await fixture(context);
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
  setTimeout(() => controller.abort(reason), 50);
  await assert.rejects(running, error => error === reason);
  await assert.rejects(backend.run("usageScan", call("ping", { signal: controller.signal, typescript })), error => error === reason);
  assert.equal(typescriptRuns, 0);
  const seen = await backend.run("usageScan", call("test.seen"));
  const requests = (seen.value as { seen: { id: string; method: string; params: unknown }[] }).seen;
  const target = requests.find(({ method }) => method === "debug.sleep");
  assert.deepEqual(requests.find(({ method }) => method === "cancel")?.params, { targetId: target?.id });
});

test("握手期间取消不等握手结束", limit, async context => {
  const { backend } = await fixture(context, { handshake: "silent" }, {}, { handshakeTimeoutMs: 15_000 });
  await assert.rejects(backend.run("usageScan", call("ping", { signal: AbortSignal.timeout(50) })), { name: "TimeoutError" });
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

for (const code of ["invalid_json", "frame_too_large"] as const) {
  test(`id 为空的 ${code} 响应让在途请求立即以该原因失败`, limit, async context => {
    const { backend } = await fixture(context);
    const outcomes = await Promise.all([
      backend.run("usageScan", call("test.hang")),
      backend.run("usageScan", call("test.emptyId", { params: { code } }))
    ]);
    for (const outcome of outcomes) assertFallback(outcome, code);
    assert.equal((await backend.run("usageScan", call("ping"))).source, "go");
  });
}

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
