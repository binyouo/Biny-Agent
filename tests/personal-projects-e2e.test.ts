/**
 * 跨项目分派的验收：主对话、两个项目各有自己的 Host 进程，模型在主对话里用 `biny project` 交代任务。
 * 覆盖并行分派、主对话不被占住、续接做完的会话、权限请求、叫停、找不到和有歧义的项目、Host 意外退出，以及结果各贴回一次。
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { saveConfig } from "../src/config/loader.js";
import { configSchema, defaultConfig } from "../src/config/schema.js";
import { FileModelsStore, modelCatalogCacheKey } from "../src/llm/ModelsStore.js";
import { pendingPermission, runtimeIsBusy } from "../src/runtime/agentEvents.js";
import type { RuntimeHostClient } from "../src/runtime/host/client.js";
import { readRegistration, runtimeHostPaths } from "../src/runtime/host/lifecycle.js";
import { writePersonalMainPointer } from "../src/runtime/personalMain.js";
import { listPersonalRuns } from "../src/runtime/personalRuns.js";
import { writeProjectRegistry } from "../src/runtime/projectRegistry.js";
import { listProjectTasks, type ProjectTask } from "../src/runtime/projectTasks.js";
import { connectRuntimeHost, spawnRuntimeHost } from "../src/runtime/RuntimeHost.js";
import { listSessionCatalog } from "../src/session/catalog.js";
import { readSessionEvents } from "../src/session/events.js";
import { createSessionFile, ensureAgentDirs, sessionFilePath } from "../src/session/store.js";

type Reply = { text: string } | { bash: string };
interface Asked { user: string; system: string; everything: string }

const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "biny-pp-")));
const saved = { agentDir: process.env.BINY_AGENT_DIR, path: process.env.PATH };
const repository = fileURLToPath(new URL("../", import.meta.url));
process.env.BINY_AGENT_DIR = path.join(root, "global");
// 主对话里的模型和用户一样从 PATH 找到 biny。
const bin = path.join(root, "bin");
await mkdir(bin);
await writeFile(path.join(bin, "biny"), `#!/bin/sh\nexec "${process.execPath}" --import "${new URL("../node_modules/tsx/dist/loader.mjs", import.meta.url).href}" "${path.join(repository, "src/cli/index.ts")}" "$@"\n`);
await chmod(path.join(bin, "biny"), 0o755);
process.env.PATH = `${bin}${path.delimiter}${process.env.PATH ?? ""}`;

const gates = new Map<string, () => void>();
const hold = async (name: string): Promise<void> => await new Promise(resolve => { gates.set(name, resolve); });
const asked: Asked[] = [];
/** 按最近一句用户的话和这之后已有的工具结果决定怎么回。 */
let script: (user: string, results: string[]) => Reply | Promise<Reply> = () => ({ text: "好" });
const provider = createServer((req, res) => { void (async () => {
  let source = "";
  for await (const chunk of req) source += String(chunk);
  const body = JSON.parse(source) as { messages: Array<{ role: string; content: unknown }>; tools?: Array<{ function: { name: string } }> };
  const plain = (content: unknown): string => typeof content === "string" ? content : JSON.stringify(content);
  let reply: Reply = { text: JSON.stringify({ skillIds: [] }) };
  if (body.tools?.length) {
    // 运行时上下文也以 user 角色附在前后，只有带发送时间的才是用户的话。
    const last = body.messages.findLastIndex(message => message.role === "user" && plain(message.content).includes("[Message sent-at:"));
    const user = plain(body.messages[last]?.content).split("biny-turn-context:end -->").at(-1)!;
    const results = body.messages.slice(last + 1).filter(message => message.role === "tool").map(message => plain(message.content).replaceAll("\\", ""));
    const system = body.messages.filter(message => message.role === "system").map(message => plain(message.content)).join("\n");
    asked.push({ user, system, everything: plain(body.messages) });
    reply = await script(user, results);
  }
  const delta = "bash" in reply
    ? { tool_calls: [{ index: 0, id: `call-${String(asked.length)}`, type: "function", function: { name: "Bash", arguments: JSON.stringify({ command: reply.bash }) } }] }
    : { content: reply.text };
  res.writeHead(200, { "content-type": "text/event-stream" });
  res.end([{ choices: [{ index: 0, delta, finish_reason: null }] }, {
    choices: [{ index: 0, delta: {}, finish_reason: "bash" in reply ? "tool_calls" : "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 }
  }, "[DONE]"].map(part => `data: ${typeof part === "string" ? part : JSON.stringify(part)}\n\n`).join(""));
})().catch(error => { res.writeHead(500); res.end(String(error)); }); });
await new Promise<void>(resolve => provider.listen(0, "127.0.0.1", resolve));
const address = provider.address();
assert.ok(address && typeof address !== "string");

const home = path.join(root, "home");
const alpha = path.join(root, "alpha");
const beta = path.join(root, "beta");
const parent = "main-chat";
const clients: RuntimeHostClient[] = [];

async function until<T>(label: string, read: () => Promise<T | undefined | false> | T | undefined | false, timeoutMs = 30_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== undefined && value !== false) return value;
    if (Date.now() > deadline) throw new Error(`Timed out: ${label}\n${JSON.stringify(await listProjectTasks(), null, 1)}`);
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}
const task = async (title: string): Promise<ProjectTask | undefined> => (await listProjectTasks()).find(item => item.title === title);
const posted = async (): Promise<string[]> => (await readSessionEvents(sessionFilePath(home, parent)))
  .filter(event => event.type === "assistant_message" && (event.metadata as { notice?: unknown } | undefined)?.notice !== undefined)
  .map(event => event.type === "assistant_message" ? event.content : "");

try {
  for (const directory of [home, alpha, beta]) {
    await mkdir(directory);
    await ensureAgentDirs(directory);
  }
  await writeFile(path.join(alpha, "AGENTS.md"), "ALPHA-RULES: 用两个空格缩进。\n");
  const config = configSchema.parse({ ...defaultConfig,
    defaultModel: "main",
    providers: { test: { type: "openai-compatible", baseUrl: `http://127.0.0.1:${address.port}/v1`, requiresApiKey: false, retry: { maxAttempts: 1 } } },
    models: { main: { provider: "test", model: "main-model", capabilities: { tools: true, reasoning: false, streaming: true } } },
    thinking: { ...defaultConfig.thinking, enabled: false },
    chat: { ...defaultConfig.chat, defaultToolSelection: "all" },
    context: { ...defaultConfig.context, memory: { ...defaultConfig.context.memory, enabled: false, useMemories: false, generateMemories: false } },
    heartbeat: { ...defaultConfig.heartbeat, enabled: false },
    permission: { ...defaultConfig.permission, mode: "full-access" }
  });
  await saveConfig(home, config);
  const sourceKey = modelCatalogCacheKey("test", config.providers.test!);
  await new FileModelsStore().write(sourceKey, { sourceKey, models: [
    { id: "main-model", displayName: "Main", provider: "test", contextWindow: 200_000, maxInputTokens: 200_000, maxOutputTokens: 8_000, capabilities: {}, reasoningEfforts: [] }
  ] });
  await writeProjectRegistry([
    { id: "p-home", name: "个人助手", path: home }, { id: "p-alpha", name: "Alpha", path: alpha },
    { id: "p-beta", name: "Beta App", path: beta },
    { id: "p-gamma-app", name: "Gamma App", path: path.join(root, "gamma-app") }, { id: "p-gamma-site", name: "Gamma Site", path: path.join(root, "gamma-site") }
  ]);
  await createSessionFile(home, parent, new Uint8Array());
  await writePersonalMainPointer(home, parent, home);
  const main = (await spawnRuntimeHost(home, { workspaceRoot: home, sessionId: parent, idleGraceMs: 60_000 })).client;
  clients.push(main);
  await main.waitForReady();
  const say = async (text: string): Promise<{ output: string }> => {
    // 结果先落盘、那一轮随后才结束；直接提交不会排队，所以等主对话闲下来再说。
    await until("the main conversation is idle", async () => {
      const current = (await main.listRuntimeSessions()).find(session => session.sessionId === parent);
      return !current || !runtimeIsBusy(current.snapshot);
    });
    const before = asked.length;
    const outcome = await main.submitPromptForSession(parent, text).completion;
    assert.equal(outcome.status, "completed", JSON.stringify(outcome));
    assert.ok(asked.length > before);
    return { output: outcome.output };
  };

  // 两个项目各开一条会话，同时在做；主对话照常聊天。
  let toolOutput: string[] = [];
  script = async (user, results) => {
    if (user.includes("输入框问题") && results.length < 2) return { bash: results.length ? "biny project start Alpha '修复输入框' --task 'ALPHA-TASK 修复输入框丢字' --json" : "biny project sessions alpha --json" };
    if (user.includes("歌词动画") && !results.length) return { bash: "biny project start 'beta app' '优化歌词动画' --task 'BETA-TASK 优化歌词动画' --json" };
    if (user.includes("ALPHA-TASK")) { if (!results.length) return { bash: "pwd && echo fixed > fixed.txt" }; await hold("alpha"); return { text: "输入框修好了。" }; }
    if (user.includes("BETA-TASK")) { await hold("beta"); return { text: "动画优化好了。" }; }
    toolOutput = results;
    return { text: "好，开始弄了" };
  };
  await say("帮我修复 Alpha 的输入框问题");
  assert.match(toolOutput.at(-1) ?? "", /"delivery":"started"/u);
  await say("顺便优化一下 Beta App 的歌词动画");
  await until("both turns are waiting on the model", () => gates.has("alpha") && gates.has("beta"));
  const running = [await task("修复输入框"), await task("优化歌词动画")];
  assert.deepEqual(running.map(item => item?.status), ["running", "running"], "both projects work at the same time");
  assert.notEqual(running[0]?.hostEpoch, running[1]?.hostEpoch, "each in its own project's Host");
  assert.equal((await say("今天星期几")).output, "好，开始弄了", "the main conversation stays available");
  assert.match(asked.at(-1)?.everything ?? "", /PROJECT SESSIONS IN PROGRESS[\s\S]*「修复输入框」 in Alpha, running/u);

  // 项目会话用项目自己的目录、AGENTS.md 和普通提示词，并出现在项目自己的会话列表里。
  const inAlpha = asked.find(item => item.user.includes("ALPHA-TASK"))!;
  assert.match(inAlpha.everything, /ALPHA-RULES/u);
  assert.doesNotMatch(inAlpha.system, /HANDING OFF WORK|BACKGROUND RUN RULES/u);
  assert.match(asked[0]!.system, /HANDING OFF WORK/u);
  const listed = await listSessionCatalog(alpha, false);
  assert.deepEqual(listed.map(item => [item.id, item.title, item.background]), [[running[0]!.sessionId, "修复输入框", undefined]]);
  const alphaEvents = await readSessionEvents(sessionFilePath(alpha, running[0]!.sessionId));
  assert.match(JSON.stringify(alphaEvents.find(event => event.type === "tool_result")), new RegExp(alpha, "u"));

  gates.get("alpha")!();
  await until("the first result is posted", async () => (await posted()).length === 1);
  assert.deepEqual(await posted(), ["输入框修好了。"]);
  assert.equal((await task("优化歌词动画"))?.status, "running");

  // 停掉另一个，不回报。
  script = (_user, results) => {
    if (!results.length) return { bash: `biny project stop ${running[1]!.sessionId} --json` };
    toolOutput = results;
    return { text: "停了" };
  };
  await say("先停掉 Beta 那个任务");
  assert.match(toolOutput[0] ?? "", /"status":"cancelled"/u);
  gates.get("beta")!();

  // 做完的会话接着改：同一条会话，带着上次的上下文。
  let followUp = "";
  script = (user, results) => {
    if (user.includes("再改一下")) return results.length ? { text: "好" } : { bash: `biny project send ${running[0]!.sessionId} 'ALPHA-MORE 光标位置也不对' --json` };
    followUp = asked.at(-1)!.everything;
    return { text: "光标也修好了。" };
  };
  await say("刚才那个输入框问题再改一下");
  await until("the follow-up is posted", async () => (await posted()).length === 2);
  assert.match(followUp, /ALPHA-TASK[\s\S]*输入框修好了[\s\S]*ALPHA-MORE/u);
  assert.equal((await listSessionCatalog(alpha, false)).length, 1);
  assert.equal((await task("修复输入框"))?.turn, 2);

  // 找不到和有歧义的项目都不开会话，模型拿到候选再问用户。
  for (const [name, expected] of [["Nowhere", /No project is called/u], ["Gamma", /several projects[\s\S]*Gamma App[\s\S]*Gamma Site/u]] as const) {
    script = (_user, results) => {
      if (!results.length) return { bash: `biny project start ${name} 'x' --task 'x' --json` };
      toolOutput = results;
      return { text: "你说的是哪个项目？" };
    };
    await say(`改一下 ${name}`);
    assert.match(toolOutput[0] ?? "", expected);
  }
  assert.equal((await listProjectTasks()).length, 2);

  // 目标项目自己的权限照常生效：要问的停下来等用户在那条会话里批准。
  await writeFile(path.join(alpha, "x"), "");
  const alphaHost = (await connectRuntimeHost(alpha, { surface: "cli" }))!;
  clients.push(alphaHost);
  await alphaHost.waitForReady();
  await alphaHost.ensureSession({ sessionId: running[0]!.sessionId, focus: true });
  await alphaHost.setPermissionMode("ask");
  script = (user, results) => {
    if (user.includes("清理")) return results.length ? { text: "好" } : { bash: `biny project send ${running[0]!.sessionId} 'ALPHA-CLEAN' --json` };
    return results.length ? { text: "清理好了。" } : { bash: "rm x" };
  };
  await say("清理一下");
  await until("the task waits for approval", async () => (await task("修复输入框"))?.status === "waiting");
  const waiting = (await alphaHost.listRuntimeSessions()).map(session => pendingPermission(session.snapshot)).find(Boolean)!;
  assert.equal((await posted()).length, 2);
  const answered = await alphaHost.answerPermissionRequest(waiting.requestId, { approved: true, scope: "once", confirmation: "yes" }, running[0]!.sessionId);
  assert.equal(answered.accepted, true, JSON.stringify(answered));
  await until("the approved step finishes", async () => (await posted()).length === 3);

  // 项目的 Host 意外退出：记为中断并说一声。
  script = async (user, results) => {
    if (user.includes("跑一遍")) return results.length ? { text: "好" } : { bash: `biny project send ${running[0]!.sessionId} 'ALPHA-TESTS' --json` };
    await hold("crash");
    return { text: "unreachable" };
  };
  await say("再跑一遍测试");
  await until("the turn is in progress", () => gates.has("crash"));
  await alphaHost.close();
  process.kill((await readRegistration(runtimeHostPaths(alpha)))!.pid, "SIGKILL");
  await until("the interruption is posted", async () => (await posted()).length === 4);
  assert.match((await posted())[3]!, /「修复输入框」.*重启/u);
  assert.equal((await task("修复输入框"))?.status, "failed");
  gates.get("crash")!();

  // 主对话以外的会话不能派。
  const { sessionId: other } = await main.ensureSession({ writeIntent: true, focus: true });
  await main.setPermissionMode("full-access");
  script = (_user, results) => {
    if (!results.length) return { bash: "biny project start Alpha 'x' --task 'x' --json" };
    toolOutput = results;
    return { text: "不行" };
  };
  assert.equal((await main.submitPromptForSession(other, "去改 Alpha").completion).status, "completed");
  assert.match(toolOutput[0] ?? "", /main conversation/u);
  assert.equal((await listProjectTasks()).length, 2);
  assert.deepEqual(await listPersonalRuns(), []);
  console.log("personal projects e2e tests passed");
} finally {
  for (const release of gates.values()) release();
  for (const client of clients) await client.close().catch(() => undefined);
  for (const directory of [home, alpha, beta]) {
    const registration = await readRegistration(runtimeHostPaths(directory)).catch(() => undefined);
    if (!registration) continue;
    try {
      process.kill(registration.pid, "SIGTERM");
      // 等它退出再删目录，收尾时写的文件才不会把目录留下。
      await until("the Host exits", () => { try { process.kill(registration.pid, 0); return false; } catch { return true; } }, 10_000);
    } catch { /* 已经退出 */ }
  }
  provider.closeAllConnections();
  await new Promise<void>(resolve => provider.close(() => resolve()));
  process.env.PATH = saved.path;
  if (saved.agentDir === undefined) delete process.env.BINY_AGENT_DIR;
  else process.env.BINY_AGENT_DIR = saved.agentDir;
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
