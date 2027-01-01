import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { saveConfigFile } from "../src/config/loader.js";
import { projectSessionsDir, workspaceAgentDir } from "../src/config/paths.js";
import { defaultConfig, type GoBackendConfig } from "../src/config/schema.js";

const serverScript = fileURLToPath(new URL("./go-backend-client-server.mjs", import.meta.url));
const cli = fileURLToPath(new URL("../src/cli/index.ts", import.meta.url));
const limit = { timeout: 90_000, skip: process.platform === "win32" && "uses a shell script as the server" };
const off = { usageScan: false, workspaceScan: false, searchProjection: false };
const lines = ['{"type":"user_message","content":"first"}', '{"type":"user_message","content":"second"}'];
/** 第一条消息指向第二行：与 TypeScript 的结果不同，看得出来自 Go。 */
const fromGo = { total: 1, offset: 0, messages: [{ kind: "user", sources: [{ line: 2, offset: lines[0]!.length + 1, length: lines[1]!.length }], omitted: [] }] };
/** Node 22 首次加载 node:sqlite 时由运行时自己打印，与 Go 后端无关。Node 22 不再受支持后删除。 */
const sqliteWarning = /^\(node:\d+\) ExperimentalWarning: SQLite is an experimental feature and might change at any time\n\(Use `node --trace-warnings \.\.\.` to show where the warning was created\)\n/mu;

async function fixture(context: TestContext, server: object = { sessionMessages: { result: fromGo } }) {
  const base = await realpath(await mkdtemp(path.join(os.tmpdir(), "go-session-messages-cli-")));
  const root = path.join(base, "root");
  const agentDir = path.join(base, "agent");
  await mkdir(root);
  await mkdir(agentDir);
  const previous = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = agentDir;
  context.after(async () => {
    if (previous === undefined) delete process.env.BINY_AGENT_DIR; else process.env.BINY_AGENT_DIR = previous;
    await rm(base, { recursive: true, force: true });
  });
  await mkdir(projectSessionsDir(root), { recursive: true });
  await writeFile(path.join(projectSessionsDir(root), "one.jsonl"), `${lines.join("\n")}\n`);
  const markerFile = path.join(base, "started");
  const binaryPath = path.join(base, "biny-server");
  await writeFile(binaryPath, `#!/bin/sh\nexec '${process.execPath}' '${serverScript}' '${JSON.stringify({ ...server, markerFile })}'\n`, { mode: 0o755 });
  const linesOf = async (file: string) => (await readFile(file, "utf8").catch(() => "")).split("\n").filter(Boolean);
  return {
    base, root, agentDir, binaryPath, config: path.join(agentDir, "config.json"),
    configure: async (goBackend: GoBackendConfig) => { await saveConfigFile(agentDir, { ...defaultConfig, goBackend: { binaryPath, ...goBackend } }); },
    run: async (...args: string[]) => {
      const { stdout, stderr, code } = await promisify(execFile)(process.execPath, ["--import", import.meta.resolve("tsx"), cli, "session", "messages", ...args], { cwd: root, timeout: 30_000 })
        .then(result => ({ ...result, code: 0 }), (error: { stdout: string; stderr: string; code: number }) => error);
      return { stdout, stderr: stderr.replace(sqliteWarning, ""), code };
    },
    pids: async () => (await linesOf(markerFile)).map(Number),
    log: async () => (await linesOf(path.join(workspaceAgentDir(root), "logs/go-backend.jsonl"))).map(line => JSON.parse(line) as Record<string, unknown>)
  };
}

test("开关没有都打开时，biny session messages 的输出不变，不改动配置和目录，也不起子进程", limit, async context => {
  const { agentDir, config, configure, run, pids } = await fixture(context);
  const expected = await run("one", "--full", "--json");
  assert.equal(expected.code, 0, expected.stderr);
  assert.deepEqual((JSON.parse(expected.stdout) as { messages: { content: string }[] }).messages.map(message => message.content), ["first", "second"]);
  const listing = async () => (await readdir(agentDir, { recursive: true })).filter(name => name !== "config.json").sort();
  const before = await listing();
  for (const goBackend of [{ enabled: false, modules: { ...off, sessionMessages: true } }, { enabled: true, modules: off }, { enabled: true, modules: { ...off, usageScan: true, sessionSummary: true } }]) {
    await configure(goBackend);
    await chmod(config, 0o644);
    const content = await readFile(config, "utf8");
    assert.deepEqual(await run("one", "--full", "--json"), expected);
    assert.equal(await readFile(config, "utf8"), content);
    assert.equal((await stat(config)).mode & 0o777, 0o644);
  }
  assert.deepEqual(await listing(), before);
  assert.deepEqual(await pids(), []);
});

test("打开后使用 Go 的结果，命令结束时子进程已经退出，也不写回退日志", limit, async context => {
  const { configure, run, pids, log } = await fixture(context);
  await configure({ enabled: true, modules: { ...off, sessionMessages: true } });
  const actual = await run("one", "--json");
  assert.deepEqual({ ...actual, stdout: JSON.parse(actual.stdout) as unknown }, { code: 0, stderr: "", stdout: { sessionId: "one", total: 1, offset: 0, messages: [{ index: 0, role: "user", content: "second" }], nextOffset: null } });
  const started = await pids();
  assert.equal(started.length, 1);
  assert.throws(() => process.kill(started[0]!, 0), { code: "ESRCH" });
  assert.deepEqual(await log(), []);
});

test("Go 拒绝时输出与关着时相同，原因记入日志，不含路径；会话不存在时报错相同，也不起进程", limit, async context => {
  const { root, configure, run, pids, log } = await fixture(context, { sessionMessages: { error: "unsupported_open_tool_call" } });
  const expected = [await run("one", "--full"), await run("missing")];
  assert.equal(expected[1]!.code, 1);
  await configure({ enabled: true, modules: { ...off, sessionMessages: true } });
  assert.deepEqual(await run("missing"), expected[1]);
  assert.deepEqual(await pids(), []);
  assert.deepEqual(await run("one", "--full"), expected[0]);
  assert.equal((await pids()).length, 1);
  const [entry, ...rest] = await log();
  assert.deepEqual(rest, []);
  assert.deepEqual({ ...entry, t: undefined }, { t: undefined, module: "sessionMessages", reason: "unsupported_open_tool_call", count: 1, serverVersion: "fake" });
  assert.ok(!JSON.stringify(entry).includes(root));
});

test("开关打开但配置无法加载时照常输出，并说明原因", limit, async context => {
  const { config, configure, run, pids } = await fixture(context);
  const expected = await run("one", "--json");
  await configure({ enabled: true, modules: { ...off, sessionMessages: true } });
  await writeFile(config, `\ufeff${await readFile(config, "utf8")}`);
  const actual = await run("one", "--json");
  assert.equal(actual.stdout, expected.stdout);
  assert.equal(actual.stderr, "Go session messages was not used because the configuration could not be loaded: config_not_json\n");
  assert.equal(actual.code, 0);
  assert.deepEqual(await pids(), []);
});
