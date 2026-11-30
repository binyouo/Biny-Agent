import { readyHostClient } from "./helpers/readyHostClient.js";
/** 通过全局 biny 与真实 PTY，验证多个终端和一次性命令共享 Host 时的 Session 边界。 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, type ServerResponse } from "node:http";
import { lstat, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn as spawnPty, type IPty } from "node-pty";
import { configSchema, defaultConfig } from "../src/config/schema.js";
import { globalConfigDir } from "../src/config/paths.js";
import { saveConfigFile } from "../src/config/loader.js";
import { connectRuntimeHost, runtimeHostPaths, type RuntimeHostClient } from "../src/runtime/RuntimeHost.js";
import { readSessionEvents } from "../src/session/events.js";
import { sessionFilePath } from "../src/session/store.js";
import { shortSessionId } from "../src/tui/components/chrome.js";

const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "biny-cli-parallel-")));
const previousAgentDir = process.env.BINY_AGENT_DIR;
process.env.BINY_AGENT_DIR = path.join(root, "agent");
const responses = new Map<string, ServerResponse>();
let providerRequests = 0;
const provider = createServer(async (request, response) => {
  providerRequests++;
  let text = "";
  for await (const chunk of request) text += String(chunk);
  const body = JSON.parse(text) as { messages: Array<{ role: string; content: unknown }> };
  const marker = JSON.stringify(body.messages.filter((message) => message.role === "user" && !/<biny_(?:runtime|date)_context/u.test(JSON.stringify(message.content))).at(-1)?.content).match(/terminal-probe-[A-F]/gu)?.at(-1);
  if (!marker || responses.has(marker)) { sendText(response, "[]"); return; }
  responses.set(marker, response);
});
await new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve));
const address = provider.address();
assert.ok(address && typeof address !== "string");
// 默认从源码运行，方便 CI；本机跨目录验收显式使用编译后的全局 biny。
const cli = process.env.BINY_TEST_GLOBAL_CLI === "1"
  ? { executable: "biny", args: [] }
  : { executable: process.execPath, args: [...process.execArgv, path.resolve("src/cli/index.ts")] };
const terminals: Array<{ pty: IPty; output: string; exited: boolean }> = [];
let client: RuntimeHostClient | undefined;
let hostPid: number | undefined;
let phase = "configure fixture";
try {
  await saveConfigFile(globalConfigDir(), configSchema.parse({
    ...defaultConfig,
    defaultModel: "local-test",
    providers: { local: { type: "openai-compatible", baseUrl: `http://127.0.0.1:${address.port}/v1`, requiresApiKey: false, retry: { maxAttempts: 1 } } },
    models: { "local-test": { provider: "local", model: "local-test", contextWindow: 128000, capabilities: { tools: true, reasoning: false, streaming: true } } },
    thinking: { ...defaultConfig.thinking, enabled: false },
    chat: { ...defaultConfig.chat, defaultToolSelection: "all", defaultSkillSelection: "all" },
    context: { ...defaultConfig.context, memory: { ...defaultConfig.context.memory, useMemories: false, generateMemories: false } }
  }));
  phase = "start first TUI";
  const first = openTui();
  await waitFor(() => first.output.includes("openai-compatible/local-test"));
  phase = "connect observer";
  client = await readyHostClient(await connectRuntimeHost(root, { clientId: "parallel-observer", surface: "cli" }));
  assert.ok(client);
  phase = "read initial Host PID";
  hostPid = (JSON.parse(await readFile(runtimeHostPaths(root).registrationPath, "utf8")) as { pid: number }).pid;
  phase = "submit A";
  await enter(first.pty, "terminal-probe-A");
  await waitFor(() => responses.has("terminal-probe-A"));
  phase = "observe A";
  const a = await activeSession("terminal-probe-A");

  phase = "start second TUI";
  const second = openTui();
  await waitFor(() => second.output.includes("openai-compatible/local-test"));
  phase = "submit B";
  await enter(second.pty, "terminal-probe-B");
  await waitFor(() => responses.has("terminal-probe-B"));
  phase = "observe B";
  const b = await activeSession("terminal-probe-B");
  assert.notEqual(a, b, "新窗口不能附着并写入正在运行的 A");
  phase = "new session C";
  await enter(first.pty, "/new");
  await waitFor(() => first.output.includes("New chat started."));
  await enter(first.pty, "terminal-probe-C");
  await waitFor(() => responses.has("terminal-probe-C"));
  phase = "observe C";
  const c = await activeSession("terminal-probe-C");
  assert.notEqual(a, c);
  phase = "resume A";
  await enter(first.pty, `/resume ${a}`);
  // 通知与状态栏一样使用会话 id 的尾段短形式（见 shortSessionId）。
  await waitFor(() => first.output.includes(`session ${shortSessionId(a)}`));
  assert.equal(client.getSnapshot(c).state.kind, "runs", "忙碌时恢复 A 不得中断 C");
  phase = "interrupt A";
  first.pty.write("\u0003");
  await waitFor(() => client!.getSnapshot(a).state.kind === "idle");
  assert.equal(client.getSnapshot(b).state.kind, "runs");
  assert.equal(client.getSnapshot(c).state.kind, "runs");
  phase = "exit first TUI";
  await enter(first.pty, "/exit");
  await waitFor(() => first.exited);
  phase = "observe C idle after first exit";
  await waitFor(() => client!.getSnapshot(c).state.kind === "idle");
  assert.equal(client.getSnapshot(b).state.kind, "runs", "关闭一个窗口不能取消另一窗口的 B");
  phase = "complete B";
  sendText(responses.get("terminal-probe-B")!, "terminal-probe-B-done");
  await waitFor(() => client!.getSnapshot(b).state.kind === "idle");
  phase = "exit second TUI";
  await enter(second.pty, "/exit");
  await waitFor(() => second.exited);

  phase = "reject invalid plan subcommand";
  const sessionsBeforeInvalidCommand = (await client.listRuntimeSessions()).map((session) => session.sessionId).sort();
  const requestsBeforeInvalidCommand = providerRequests;
  const invalidCommand = await command(["plan", "must-not-execute"]);
  assert.notEqual(invalidCommand.code, 0);
  assert.match(invalidCommand.output, /unknown command 'must-not-execute'/u);
  assert.equal(providerRequests, requestsBeforeInvalidCommand, "非法子命令不得发起模型请求");
  assert.deepEqual((await client.listRuntimeSessions()).map((session) => session.sessionId).sort(), sessionsBeforeInvalidCommand,
    "非法子命令不得创建执行会话");

  // 主 Session 此刻空闲；两个独立命令仍必须各自新建会话，不竞抢 primary。
  phase = "launch D and E";
  const firstRun = command(["run", "--json", "terminal-probe-D"]);
  const run = command(["run", "--json", "terminal-probe-E"]);
  phase = "wait for D and E provider requests";
  await waitFor(() => responses.has("terminal-probe-D") && responses.has("terminal-probe-E"));
  phase = "observe D";
  const d = await activeSession("terminal-probe-D");
  phase = "observe E";
  const e = await activeSession("terminal-probe-E");
  phase = "assert D and E isolation";
  assert.notEqual(d, e);
  sendText(responses.get("terminal-probe-D")!, "terminal-probe-D-done");
  sendText(responses.get("terminal-probe-E")!, "terminal-probe-E-done");
  phase = "await D exit";
  assert.equal((await firstRun).code, 0);
  phase = "await E exit";
  const result = await run;
  assert.equal(result.code, 0, result.output);
  assert.equal((JSON.parse(result.stdout) as { sessionId: string }).sessionId, e);
  phase = "read D events";
  const dEvents = await readSessionEvents(sessionFilePath(root, d));
  phase = "read E events";
  const eEvents = await readSessionEvents(sessionFilePath(root, e));
  assert.ok(!JSON.stringify(dEvents).includes("terminal-probe-E"));
  assert.ok(!JSON.stringify(eEvents).includes("terminal-probe-D"));

  phase = "launch F";
  const incompleteRun = command(["run", "--json", "--", "- terminal-probe-F"]);
  await waitFor(() => responses.has("terminal-probe-F"));
  sendText(responses.get("terminal-probe-F")!, "partial result", "other");
  phase = "await F exit";
  const incomplete = await incompleteRun;
  // --json 下未完成的回合仍输出完整报告，但用非零退出码让脚本识别。
  assert.equal(incomplete.code, 1, incomplete.output);
  const incompleteResult = JSON.parse(incomplete.stdout) as { status: string; stopReason: string };
  assert.equal(incompleteResult.status, "incomplete");
  assert.equal(incompleteResult.stopReason, "budget_exhausted");
  console.log("CLI/TUI multi-session tests passed (two PTYs, new/resume, cancellation, exit, concurrent runs)");
} catch (error) {
  try {
    console.error("CLI/TUI multi-session failure diagnostics:", {
      phase,
      hostPid,
      hostAlive: processLiveness(hostPid),
      terminals: terminals.map((terminal) => ({
        pid: terminal.pty.pid,
        exited: terminal.exited,
        alive: processLiveness(terminal.pty.pid)
      })),
      host: await hostDiagnostics()
    });
    for (const terminal of terminals) console.error(terminal.output.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, ""));
  } catch {
    // Diagnostic failures must not replace the original test failure.
  }
  throw error;
} finally {
  for (const terminal of terminals) if (!terminal.exited) terminal.pty.kill();
  await client?.close();
  if (hostPid !== undefined && hostPid !== process.pid) {
    try { process.kill(hostPid, "SIGTERM"); } catch { /* Host 已退出。 */ }
    await waitFor(() => {
      try { process.kill(hostPid!, 0); return false; } catch { return true; }
    });
  }
  provider.closeAllConnections();
  await new Promise<void>((resolve) => provider.close(() => resolve()));
  if (previousAgentDir === undefined) delete process.env.BINY_AGENT_DIR;
  else process.env.BINY_AGENT_DIR = previousAgentDir;
  await rm(root, { recursive: true, force: true });
}

function openTui(): typeof terminals[number] {
  const terminal = { pty: spawnPty(cli.executable, [...cli.args, "tui"], { cwd: root, cols: 100, rows: 35, env: { ...process.env, TERM: "xterm-256color" } }), output: "", exited: false };
  terminal.pty.onData((data) => { terminal.output += data; });
  terminal.pty.onExit(() => { terminal.exited = true; });
  terminals.push(terminal);
  return terminal;
}
async function enter(pty: IPty, text: string): Promise<void> {
  pty.write(text);
  await new Promise<void>((resolve) => setTimeout(resolve, 80));
  pty.write("\r");
}
async function activeSession(input: string): Promise<string> {
  const sessions = await client!.listRuntimeSessions();
  const target = sessions.find((entry) => entry.snapshot.state.kind === "runs" && entry.snapshot.state.activeRun.input.includes(input));
  assert.ok(target, `missing active session ${input}`);
  return target.sessionId;
}
function sendText(response: ServerResponse, text: string, finishReason = "stop"): void {
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: finishReason }] })}\n\ndata: [DONE]\n\n`);
}
function command(args: string[]): Promise<{ code: number | null; output: string; stdout: string }> {
  const child = spawn(cli.executable, [...cli.args, ...args], { cwd: root, env: process.env });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (data) => { stdout += String(data); });
  child.stderr.on("data", (data) => { stderr += String(data); });
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => resolve({ code, output: stdout + stderr, stdout }));
  });
}
async function waitFor(predicate: () => boolean): Promise<void> {
  // 并行分片下，聚焦运行中的会话可能要先完成一次宿主读取；给慢机器留出余量。
  const deadline = Date.now() + 45000;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, "Timed out waiting for CLI/TUI parallel state");
    await new Promise<void>((resolve) => setTimeout(resolve, 25));
  }
}

/** Failure-only observations; never print the registration credential. */
async function hostDiagnostics(): Promise<unknown> {
  const paths = runtimeHostPaths(root);
  let registration: unknown;
  try {
    const record = JSON.parse(await readFile(paths.registrationPath, "utf8")) as { pid?: unknown; hostEpoch?: unknown };
    registration = {
      pid: typeof record.pid === "number" ? record.pid : undefined,
      hostEpoch: typeof record.hostEpoch === "string" ? record.hostEpoch : undefined,
      alive: processLiveness(typeof record.pid === "number" ? record.pid : undefined)
    };
  } catch (error) {
    registration = { readError: diagnosticErrorCode(error) };
  }
  let endpoint: unknown;
  try {
    const stat = await lstat(paths.endpoint);
    endpoint = { exists: true, isSocket: stat.isSocket(), isSymbolicLink: stat.isSymbolicLink() };
  } catch (error) {
    endpoint = { statError: diagnosticErrorCode(error) };
  }
  return { registration, endpoint };
}

function processLiveness(pid: number | undefined): string {
  if (pid === undefined || !Number.isSafeInteger(pid) || pid <= 0) return "unknown";
  try {
    process.kill(pid, 0);
    return "alive";
  } catch (error) {
    return typeof error === "object" && error !== null && "code" in error && error.code === "ESRCH"
      ? "not running"
      : "unknown";
  }
}

function diagnosticErrorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error && typeof error.code === "string") return error.code;
  return error instanceof Error ? error.name : "unknown";
}
