import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { chmod, link, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { maxConfigFileBytes, saveConfigFile } from "../src/config/loader.js";
import { defaultConfig, type GoBackendConfig } from "../src/config/schema.js";
import { goBackendMaxInputBytes, type GoBackendOptions } from "../src/runtime/goBackend/backend.js";
import { readGlobalUsageWithGo } from "../src/runtime/goBackend/usageScan.js";
import { readGlobalUsage } from "../src/session/inspection.js";

const serverScript = fileURLToPath(new URL("./go-backend-client-server.mjs", import.meta.url));
const cli = fileURLToPath(new URL("../src/cli/index.ts", import.meta.url));
const limit = { timeout: 30_000 };
const enabled = { enabled: true, modules: { usageScan: true, workspaceScan: false, searchProjection: false } };

const line = (inputTokens: number, padding = "") => `${JSON.stringify({ type: "assistant_message", content: padding, usage: { operation: "agent", modelAlias: "main", provider: "fixture", model: "from-ts", inputTokens, totalTokens: inputTokens, pricingKnown: false, time: "2026-01-01T00:00:00.000Z" } })}\n`;

/**
 * Node 22 首次加载 node:sqlite 时由运行时自己打印这两行，Node 26 不打印，与 Go 后端无关。
 * 只去掉这一种，而且只去掉一次；标准错误里的其他内容照常核对。Node 22 不再受支持后删除。
 */
const sqliteWarning = /^\(node:\d+\) ExperimentalWarning: SQLite is an experimental feature and might change at any time\n\(Use `node --trace-warnings \.\.\.` to show where the warning was created\)\n/mu;

async function runUsage(flags: string[], options: { cwd?: string; timeout: number; killSignal?: NodeJS.Signals }) {
  const { stdout, stderr } = await promisify(execFile)(process.execPath, ["--import", import.meta.resolve("tsx"), cli, "usage", ...flags], options);
  return { stdout, stderr: stderr.replace(sqliteWarning, "") };
}

async function fixture(context: TestContext, server: object = { usageScan: {} }) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "go-usage-scan-")));
  const agentDir = path.join(root, "agent");
  const previous = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = agentDir;
  context.after(async () => {
    if (previous === undefined) delete process.env.BINY_AGENT_DIR;
    else process.env.BINY_AGENT_DIR = previous;
    await rm(root, { recursive: true, force: true });
  });
  const markerFile = path.join(root, "started");
  const args = [serverScript, JSON.stringify({ ...server, markerFile })];
  const options: GoBackendOptions = { settings: { ...enabled, binaryPath: process.execPath }, args };
  const session = async (name: string, content: string) => {
    const directory = path.join(agentDir, "sessions", `workspace-${name}`);
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, `${name}.jsonl`), content);
    return Buffer.byteLength(content);
  };
  const pids = async () => (await readFile(markerFile, "utf8").catch(() => "")).split("\n").filter(Boolean).map(Number);
  const usage = async (...flags: string[]) => await runUsage(flags, { cwd: root, timeout: 20_000 });
  const configure = async (goBackend: GoBackendConfig) => await saveConfigFile(agentDir, { ...defaultConfig, goBackend });
  /** 配置里只有路径没有参数，所以经命令行测试时用一个脚本代替二进制。 */
  const executable = async () => {
    const file = path.join(root, "biny-server");
    await writeFile(file, `#!/bin/sh\nexec '${process.execPath}' '${args[0]!}' '${args[1]!}'\n`, { mode: 0o755 });
    return file;
  };
  return { root, agentDir, options, session, pids, usage, configure, executable };
}

function isAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

test("开关关闭或配置损坏时，biny usage 的输出不变，不改动配置文件，也不起子进程", { ...limit, skip: process.platform === "win32" && "uses a shell script as the server" }, async context => {
  const { agentDir, session, pids, usage, configure, executable } = await fixture(context);
  await session("one", line(7));
  const expected = await readGlobalUsage();
  const binaryPath = await executable();
  const configFile = path.join(agentDir, "config.json");
  const snapshot = async () => {
    const { mode, mtimeNs } = await stat(configFile, { bigint: true });
    return { mode: mode & 0o777n, mtimeNs, content: await readFile(configFile, "utf8") };
  };
  const sameOutput = async (label: string) => {
    assert.deepEqual(await usage("--json"), { stdout: `${JSON.stringify(expected)}\n`, stderr: "" }, label);
    assert.deepEqual(await usage(), { stdout: `${expected.report}\n`, stderr: "" }, label);
  };
  const unchanged = async (label: string) => {
    // 读配置的公共路径会把权限收紧为 600，修改时间取过去的值以便发现重写。
    await chmod(configFile, 0o644);
    await utimes(configFile, 1_700_000_000, 1_700_000_000);
    const before = await snapshot();
    await sameOutput(label);
    assert.deepEqual(await snapshot(), before, label);
  };
  await sameOutput("没有配置文件");
  await assert.rejects(stat(configFile), { code: "ENOENT" });
  await configure({ enabled: false, modules: { usageScan: true, workspaceScan: false, searchProjection: false }, binaryPath });
  await unchanged("总开关关闭");
  await configure({ enabled: true, modules: { usageScan: false, workspaceScan: false, searchProjection: false }, binaryPath });
  await unchanged("模块开关关闭");
  await writeFile(configFile, JSON.stringify({ goBackend: { enabled: "true", modules: { usageScan: 1 }, binaryPath } }));
  await unchanged("开关的值不是 true");
  await writeFile(configFile, "{ damaged");
  await unchanged("配置损坏");
  await writeFile(configFile, JSON.stringify({ goBackend: { ...enabled, binaryPath } }).padEnd(maxConfigFileBytes + 1));
  await unchanged("配置超过大小上限");
  assert.deepEqual(await pids(), []);
});

test("config.json 是命名管道时 biny usage 不等待写入方，照常结束", { ...limit, skip: process.platform === "win32" && "requires a POSIX FIFO" }, async context => {
  const { agentDir, session } = await fixture(context);
  await session("one", line(7));
  const expected = await readGlobalUsage();
  execFileSync("mkfifo", [path.join(agentDir, "config.json")]);
  // 卡在打开管道时由这里强制结束，用例失败而不拖住整个套件。
  const result = await runUsage(["--json"], { timeout: 10_000, killSignal: "SIGKILL" });
  assert.deepEqual(result, { stdout: `${JSON.stringify(expected)}\n`, stderr: "" });
});

test("打开后 biny usage 使用 Go 的结果并正常退出，关闭后不会读到 Go 留下的缓存", { ...limit, skip: process.platform === "win32" && "uses a shell script as the server" }, async context => {
  const { session, pids, usage, configure, executable } = await fixture(context);
  const total = await session("one", line(7)) + await session("two", line(8));
  await configure({ ...enabled, binaryPath: await executable() });
  const { stdout, stderr } = await usage("--json");
  const result = JSON.parse(stdout) as Awaited<ReturnType<typeof readGlobalUsage>>;
  assert.equal(result.summary.inputTokens, total);
  assert.equal(stderr, "");
  const started = await pids();
  assert.equal(started.length, 1);
  assert.deepEqual(started.filter(isAlive), []);
  assert.equal((await readGlobalUsage()).summary.inputTokens, 15);
});

const secret = "not-a-real-key";
for (const [name, reason, damage] of [
  ["别处的值无效", "config_invalid", async (file: string) => await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")) as object, defaultModel: { apiKey: secret } }))],
  ["有未知的键", "config_invalid", async (file: string) => await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")) as object, [secret]: 1 }))],
  ["带 BOM", "config_not_json", async (file: string) => await writeFile(file, `\ufeff${await readFile(file, "utf8")}`)],
  ["是符号链接", "config_unreadable", async (file: string) => { await rename(file, `${file}.real`); await symlink(`${file}.real`, file); }],
  ["是硬链接", "config_unreadable", async (file: string) => await link(file, `${file}.other`)]
] as const) {
  test(`开关打开但 config.json ${name}时，biny usage 改用 TS 并说明原因`, { ...limit, skip: process.platform === "win32" && reason === "config_unreadable" && "links need extra privileges" }, async context => {
    const { root, agentDir, session, usage, configure } = await fixture(context);
    await session("one", line(7));
    const expected = await readGlobalUsage();
    await configure({ ...enabled, binaryPath: path.join(root, "missing") });
    await damage(path.join(agentDir, "config.json"));
    // 只给出原因，不带配置内容。
    assert.deepEqual(await usage("--json"), { stdout: `${JSON.stringify(expected)}\n`, stderr: `Go usage scan was not used because the configuration could not be loaded: ${reason}\n` });
  });
}

test("部分文件回退时 biny usage 在标准错误里说明原因", limit, async context => {
  const { root, session, usage, configure } = await fixture(context);
  await session("one", line(7));
  await configure({ ...enabled, binaryPath: path.join(root, "missing") });
  const { stdout, stderr } = await usage("--json");
  assert.equal((JSON.parse(stdout) as Awaited<ReturnType<typeof readGlobalUsage>>).summary.inputTokens, 7);
  assert.match(stderr, /binary_not_found \(1 files\)/u);
});

for (const [name, result] of [
  ["contributions 为 null", { contributions: null, invalidLines: 0 }],
  ["usage 为 null", { contributions: [{ usage: null }], invalidLines: 0 }],
  ["usage 里不是对象", { contributions: [{ usage: [1] }], invalidLines: 0 }],
  ["usage 里是数组", { contributions: [{ usage: [[]] }], invalidLines: 0 }],
  ["eventId 为 null", { contributions: [{ eventId: null, usage: [{}] }], invalidLines: 0 }],
  ["缺少 invalidLines", { contributions: [] }],
  ["invalidLines 不是整数", { contributions: [], invalidLines: 0.5 }]
] as const) {
  test(`Go 返回的形状不对时回退：${name}`, limit, async context => {
    const { options, session } = await fixture(context, { usageScan: { result } });
    await session("one", line(7));
    const { result: usage, fallbacks } = await readGlobalUsageWithGo(options);
    assert.deepEqual([...fallbacks], [["invalid_result", 1]]);
    assert.deepEqual(usage, await readGlobalUsage());
  });
}

for (const code of ["unsupported_lone_surrogate", "unsupported_nesting_depth"] as const) {
  test(`Go 以 ${code} 拒绝的文件改用 TS，不影响同一进程处理其余文件`, limit, async context => {
    const { options, session, pids } = await fixture(context, { usageScan: { refuse: { text: "refused", code } } });
    // 一批多于连续失败的上限，确认拒绝不触发冷却。
    for (const name of ["a", "b", "c"]) await session(name, line(7, "refused"));
    const accepted = await session("d", line(7));
    const { result, fallbacks } = await readGlobalUsageWithGo(options);
    assert.deepEqual([...fallbacks], [[code, 3]]);
    assert.equal(result.summary.inputTokens, 7 * 3 + accepted);
    assert.equal((await pids()).length, 1);
  });
}

test("请求超时后回退，结果与 TS 实现一致", limit, async context => {
  const { options, session, pids } = await fixture(context, { usageScan: { hang: true } });
  await session("one", line(7));
  const { result, fallbacks } = await readGlobalUsageWithGo(options, 100);
  assert.deepEqual([...fallbacks], [["deadline_exceeded", 1]]);
  assert.deepEqual(result, await readGlobalUsage());
  assert.deepEqual((await pids()).filter(isAlive), []);
});

test("超过 8 MiB 的文件直接走 TS，正好 8 MiB 的仍走 Go", limit, async context => {
  const { options, session, pids } = await fixture(context);
  const sized = (bytes: number) => line(7, "x".repeat(bytes - Buffer.byteLength(line(7))));
  await session("over", sized(goBackendMaxInputBytes + 1));
  const over = await readGlobalUsageWithGo(options);
  assert.deepEqual([...over.fallbacks], [["input_too_large", 1]]);
  assert.equal(over.result.summary.inputTokens, 7);
  assert.deepEqual(await pids(), [], "没有可交给 Go 的文件时不启动");
  assert.equal(await session("exact", sized(goBackendMaxInputBytes)), 8_388_608);
  const both = await readGlobalUsageWithGo(options);
  assert.deepEqual([...both.fallbacks], [["input_too_large", 1]]);
  assert.equal(both.result.summary.inputTokens, 7 + goBackendMaxInputBytes);
});

test("握手失败后，冷却期间的其余文件直接走 TS", limit, async context => {
  const { options, session, pids } = await fixture(context, { handshake: "reject" });
  for (let index = 0; index < 12; index += 1) await session(`s${String(index)}`, line(1));
  const { result, fallbacks } = await readGlobalUsageWithGo(options);
  assert.equal((fallbacks.get("handshake_failed") ?? 0) + (fallbacks.get("cooling_down") ?? 0), 12);
  assert.ok(fallbacks.get("cooling_down"));
  assert.deepEqual(result, await readGlobalUsage());
  assert.equal((await pids()).length, 1);
});
