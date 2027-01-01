import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { AgentSession } from "../src/agent/AgentSession.js";
import type { ModelStreamEvent } from "../src/agent/core/types.js";
import { projectSessionsDir, workspaceAgentDir } from "../src/config/paths.js";
import { configSchema, defaultConfig, type AgentConfig } from "../src/config/schema.js";
import type { AgentConfigStore } from "../src/config/store.js";
import { PermissionManager } from "../src/permission/PermissionManager.js";
import { createCommandRuntime } from "../src/runtime/CommandRuntime.js";
import { readSessionCatalogRecord, writeSessionCatalogRecord } from "../src/session/catalog.js";
import type { SessionFileSummarizer } from "../src/session/events.js";
import { SessionRecorder } from "../src/session/recorder.js";
import { ensureAgentDirs } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { testModel } from "./helpers/model.js";

const serverScript = fileURLToPath(new URL("./go-backend-client-server.mjs", import.meta.url));
const posixOnly = { timeout: 60_000, skip: process.platform === "win32" && "uses a shell script as the server" };
const session = '{"type":"user_message","content":"from disk","time":"2026-01-01T00:00:00.000Z"}\n';

async function workspace(context: TestContext) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "go-session-summary-runtime-")));
  const root = path.join(base, "root");
  await fs.mkdir(root);
  const previous = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = path.join(base, "agent");
  context.after(async () => {
    if (previous === undefined) delete process.env.BINY_AGENT_DIR; else process.env.BINY_AGENT_DIR = previous;
    await fs.rm(base, { recursive: true, force: true });
  });
  await ensureAgentDirs(root);
  return { base, root, sessions: projectSessionsDir(root) };
}

const testConfig = (goBackend: AgentConfig["goBackend"] = defaultConfig.goBackend): AgentConfig => configSchema.parse({
  ...defaultConfig, defaultModel: "local-test", goBackend,
  providers: { local: { type: "openai-compatible", baseUrl: "http://fixture.invalid", requiresApiKey: false } },
  models: { "local-test": { provider: "local", model: "chat" } },
  extensions: { ...defaultConfig.extensions, skills: [] },
  context: { ...defaultConfig.context, memory: { ...defaultConfig.context.memory, useMemories: false, generateMemories: false } },
  activity: { ...defaultConfig.activity, enabled: false }, heartbeat: { ...defaultConfig.heartbeat, enabled: false }
});

/** 从配置打开或关闭开关，经真正的运行时列出会话。 */
async function listWithRuntime(context: TestContext, enabled: boolean, sessionSummary: boolean | undefined, server: object) {
  const { base, root, sessions } = await workspace(context);
  await fs.writeFile(path.join(sessions, "one.jsonl"), session);
  const started = path.join(base, "started");
  const binaryPath = path.join(base, "biny-server");
  await fs.writeFile(binaryPath, `#!/bin/sh\necho x >> '${started}'\nexec '${process.execPath}' '${serverScript}' '${JSON.stringify({ sessionSummary: server })}'\n`, { mode: 0o755 });
  const config = testConfig({ enabled, modules: { usageScan: false, workspaceScan: false, searchProjection: false, sessionSummary }, binaryPath });
  const configStore: AgentConfigStore = { load: async () => structuredClone(config), save: async () => undefined };
  const runtime = await createCommandRuntime(root, { configStore });
  const lines = async (file: string) => (await fs.readFile(file, "utf8").catch(() => "")).split("\n").filter(Boolean);
  let listed;
  try { listed = await runtime.agent.listSessions(); } finally { await runtime.close(); }
  return {
    message: listed.find(summary => summary.fileName === "one.jsonl")?.firstUserMessage,
    starts: (await lines(started)).length,
    fallbacks: (await lines(path.join(workspaceAgentDir(root), "logs/go-backend.jsonl"))).map(line => { const { module, reason } = JSON.parse(line) as { module: string; reason: string }; return { module, reason }; })
  };
}

const fromGo = { result: { hasUserMessage: true, firstUserMessage: "from go", eventCount: 1 } };

test("配置打开 sessionSummary：运行时的会话列表采用 Go 的摘要", posixOnly, async context => {
  assert.deepEqual(await listWithRuntime(context, true, true, fromGo), { message: "from go", starts: 1, fallbacks: [] });
});

// 运行时自己的草稿会话是一个空文件，列表也会读它，所以有两次拒绝。
test("Go 拒绝时运行时的列表来自 TypeScript，原因写进 logs/go-backend.jsonl", posixOnly, async context => {
  assert.deepEqual(await listWithRuntime(context, true, true, { error: "unsupported_invalid_event" }),
    { message: "from disk", starts: 1, fallbacks: [1, 2].map(() => ({ module: "sessionSummary", reason: "unsupported_invalid_event" })) });
});

for (const [name, enabled, sessionSummary] of [["总开关关着", false, true], ["模块开关关着", true, false], ["没写模块开关", true, undefined]] as const) {
  test(`${name}：运行时的列表来自 TypeScript，不起进程，不写记录`, posixOnly, async context => {
    assert.deepEqual(await listWithRuntime(context, enabled, sessionSummary, fromGo), { message: "from disk", starts: 0, fallbacks: [] });
  });
}

test("AgentSession 的列表、父会话说明和标题把摘要交给传进来的实现，会话设置持有锁时不交", { timeout: 30_000 }, async context => {
  const { root, sessions } = await workspace(context);
  const seen: string[] = [];
  const summarizeSessionFile: SessionFileSummarizer = async ({ filePath }) => { seen.push(path.basename(filePath)); return undefined; };
  const taken = () => seen.splice(0).sort();
  const config = testConfig();
  const model = testModel({ provider: "synthetic", modelId: "summary", supportsTools: false, async stream() {
    return (async function* (): AsyncGenerator<ModelStreamEvent> { yield { type: "text-delta", text: "A title" }; yield { type: "finish", reason: "stop" }; })();
  } });
  const open = async (id: string) => {
    const recorder = new SessionRecorder(root, id);
    await recorder.recordAndFlush({ type: "user_message", content: id });
    const agent = new AgentSession({ workspaceRoot: root, config, model, toolRegistry: new ToolRegistry(), permissionManager: new PermissionManager(config.permission), recorder, summarizeSessionFile,
      configStore: { load: async () => structuredClone(config), save: async () => undefined } });
    context.after(async () => await agent.close());
    return agent;
  };
  const write = async (id: string) => await fs.writeFile(path.join(sessions, `${id}.jsonl`), session);

  await write("parent");
  const child = await open("child");
  const now = new Date().toISOString();
  await writeSessionCatalogRecord(root, { version: 1, sessionId: "child", rootSessionId: "parent", parentSessionId: "parent", createdAt: now, updatedAt: now });
  assert.match((await child["parentThreadPrompt"]())!, /Parent first request: from disk/u);
  assert.deepEqual(taken(), ["parent.jsonl"]);

  await write("listed");
  await child.listSessions();
  assert.deepEqual(taken(), ["child.jsonl", "listed.jsonl"]);

  const settings = await open("settings");
  await settings.updateChatPersonalization({ useMemories: false }, "missing");
  // 新建目录记录时持有锁，不交出去；只改执行策略也不刷新索引。
  assert.deepEqual(taken(), []);

  // 标题那一步刚解析过自己的会话，摘要直接取自解析缓存；索引刷新时别的会话才需要重新读。
  const titled = await open("titled");
  await write("beside");
  titled["scheduleTitle"]();
  await titled["titleTask"];
  assert.equal((await readSessionCatalogRecord(root, "titled"))?.title, "A title");
  assert.deepEqual(taken(), ["beside.jsonl"]);
});
