import { AgentMemoryOwner } from "../src/runtime/memory/owner.js";
import { serveMemoryOwner, canonicalMemoryRoot } from "../src/runtime/memory/transport.js";
import { globalConfigDir } from "../src/config/paths.js";
import { stopTestMemoryOwners } from "./helpers/memoryOwnerCleanup.js";
import { removeTestRoot as rm } from "./helpers/memoryOwnerCleanup.js";
import { testModel } from "./helpers/model.js";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AgentSession } from "../src/agent/AgentSession.js";
import type { AgentMessage, AgentModel, ModelStreamContext, ModelStreamEvent } from "../src/agent/core/types.js";
import { ActivityStore, type ActivitySessionAnalysis } from "../src/activity/store.js";
import { upsertDailyMemorySection, writeDailyActivityNote } from "../src/activity/dailyNotes.js";
import { defaultConfig, type AgentConfig } from "../src/config/schema.js";
import { BINY_AGENT_DIR_ENV } from "../src/config/paths.js";
import type { EmbeddingModelRuntime } from "../src/llm/embedding/types.js";
import { LocalEmbeddingManager } from "../src/llm/embedding/LocalEmbeddingRuntime.js";
import { PermissionManager } from "../src/permission/PermissionManager.js";
import { readSessionEvents } from "../src/session/events.js";
import { SessionRecorder } from "../src/session/recorder.js";
import { ensureAgentDirs } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";

const root = await mkdtemp(path.join(os.tmpdir(), "biny-activity-chat-runtime-"));
const previousRoot = process.env[BINY_AGENT_DIR_ENV];
process.env[BINY_AGENT_DIR_ENV] = path.join(root, "agent");
const workspace = path.join(root, "workspace");
const store = new ActivityStore();
try {
  const activityDirectory = path.join(root, "activity-records");
  await mkdir(workspace);
  await ensureAgentDirs(workspace);
  await store.open(activityDirectory, process.env[BINY_AGENT_DIR_ENV]!);
  const started = new Date(Date.now() - 60 * 60_000).toISOString();
  const sessionId = store.startSession(started);
  await store.recordFallbackCapture({ sessionId, occurredAt: started, eventType: "fallback_capture",
    rawOcrText: "OCR_SECRET_831 登录排查", jpeg: Buffer.from("fixture") });
  const frame = store.listOcrEmbeddingSources("activity-runtime-fixture")[0]!;
  store.upsertOcrEmbedding(frame.id, "activity-runtime-fixture", new Float32Array([1, 0]), started);
  store.endSession(sessionId, new Date(Date.parse(started) + 20 * 60_000).toISOString());
  store.recordAnalysis(analysis(sessionId));
  const activeId = store.startSession(new Date(Date.now() - 5 * 60_000).toISOString());
  store.recordEvent({ sessionId: activeId, occurredAt: new Date(Date.now() - 60_000).toISOString(),
    eventType: "app_focus", application: "Chat Client", bundleId: "org.example.editor" });

  const today = new Date();
  const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
  await upsertDailyMemorySection(todayKey, "聊天摘要", "昨晚聊过旅行计划。");
  await writeDailyActivityNote(todayKey, "- 在 feat/login-fix 分支修改 src/login.ts");

  const config = testConfig(activityDirectory);
  const requests: ModelStreamContext[] = [];
  const recorder = new SessionRecorder(workspace);
  const agent = new AgentSession({
    workspaceRoot: workspace, config, model: captureModel(requests),
    getActivityEmbeddingRuntime: async () => fakeRuntime(),
    toolRegistry: new ToolRegistry(),
    permissionManager: new PermissionManager({ ...config.permission, source: "test" }),
    recorder
  });
  try {
    await agent.initialize();
    assert.equal((await agent.runTask("hi")).status, "completed");
    const greeting = requestText(requests.at(-1)?.messages ?? []);
    assert.match(greeting, /Current session apps: Chat Client \(\d+ min, events: 1, snapshots: 0\)/u, "只统计正在进行的会话");
    assert.match(greeting, /登录排查完成.*定位到配置差异.*Personalize this greeting reply/su);
    assert.match(greeting, /Prefer recognizable situations and outcomes over technical identifiers/u);
    assert.doesNotMatch(greeting, /org\.example\.editor|feat\/login-fix|OCR_SECRET_831/u,
      "不附 Bundle ID、日记里的分支或原始 OCR");
    assert.ok(!greeting.includes(started), "问候不带精确时间戳");
    assert.match(greeting, /昨晚聊过旅行计划/u, "问候仍保留聊天摘要这类非活动记忆");
    assert.equal((await agent.runTask("上次登录排查结论是什么")).status, "completed");
    const first = requestText((requests.at(-1)?.messages ?? []).filter(message => message.role === "user").slice(-1));
    assert.match(first, /登录排查完成/u);
    assert.match(first, /feat\/login-fix/u, "主动询问时活动日记的细节完整可用");
    assert.doesNotMatch(first, /Current session apps/u);
    assert.doesNotMatch(first, /OCR_SECRET_831/u);
    assert.doesNotMatch(requestText((requests.at(-1)?.messages ?? []).filter(message => message.role === "user" && !/<biny_(?:runtime|date)_context/u.test(JSON.stringify(message.content))).slice(-1)), /org\.example\.editor/u, "问候焦点引用不会重复注入新的用户消息");
    const events = await readSessionEvents(recorder.filePath);
    assert.deepEqual(events.filter((event) => event.type === "user_message").map((event) => event.content),
      ["hi", "上次登录排查结论是什么"], "持久化用户事件仅保存原始输入");

    assert.equal((await agent.runTask("问")).status, "completed");
    assert.doesNotMatch(requestText((requests.at(-1)?.messages ?? []).filter(message => message.role === "user" && !/<biny_(?:runtime|date)_context/u.test(JSON.stringify(message.content))).slice(-1)), /登录排查完成/u,
      "当前回合不复用旧 Activity 查询结果，已发送历史保持原样");

    assert.equal((await agent.runTask("早安")).status, "completed");
    const afterWork = requests.at(-1)!.messages.filter(message => message.role === "user");
    assert.match(requestText(afterWork.slice(0, -1)), /feat\/login-fix/u, "保留之前查询的历史上下文");
    const latestGreeting = requestText(afterWork.slice(-1));
    assert.match(latestGreeting, /Personalize this greeting reply/u);
    assert.match(latestGreeting, /登录排查完成.*定位到配置差异/su);
    assert.doesNotMatch(latestGreeting, /feat\/login-fix|OCR_SECRET_831/u, "再问候时不重新注入活动日记或 OCR");
  } finally {
    await agent.close();
  }

  const originalIsReady = LocalEmbeddingManager.prototype.isReady;
  const originalCreateRuntime = LocalEmbeddingManager.prototype.createRuntime;
  let coldStartCalls = 0;
  let localModelReady = false;
  LocalEmbeddingManager.prototype.isReady = () => localModelReady;
  LocalEmbeddingManager.prototype.createRuntime = async () => { coldStartCalls += 1; return fakeRuntime(); };
  const memoryRoot = await canonicalMemoryRoot(process.env[BINY_AGENT_DIR_ENV]!);
  await stopTestMemoryOwners(memoryRoot);
  const owner = await serveMemoryOwner(memoryRoot, globalConfigDir(), new AgentMemoryOwner(memoryRoot, { load: async () => config, save: async () => undefined }));
  const coldRequests: ModelStreamContext[] = [];
  const coldAgent = new AgentSession({ workspaceRoot: workspace, config, model: captureModel(coldRequests),
    toolRegistry: new ToolRegistry(), permissionManager: new PermissionManager({ ...config.permission, source: "test" }),
    recorder: new SessionRecorder(workspace) });
  try {
    await coldAgent.initialize();
    assert.equal((await coldAgent.runTask("上次登录排查结论是什么")).status, "completed");
    assert.equal(coldStartCalls, 0, "未加载的 Activity 向量模型不应为旁路引用冷启动");
    assert.doesNotMatch(requestText(coldRequests.at(-1)?.messages ?? []), /登录排查完成/u);
    localModelReady = true;
    assert.equal((await coldAgent.runTask("上次登录排查结论是什么")).status, "completed");
    assert.equal(coldStartCalls, 2, "owner 分别解析模型描述和执行嵌入；已加载的模型参与本轮 Activity 引用");
  } finally {
    await coldAgent.close();
    await owner.close();
    LocalEmbeddingManager.prototype.isReady = originalIsReady;
    LocalEmbeddingManager.prototype.createRuntime = originalCreateRuntime;
  }
  assert.match(requestText(coldRequests.at(-1)?.messages ?? []), /登录排查完成/u);
  assert.equal(coldRequests.length, 2, "只捕获两轮主聊天请求，不包含后台模型调用");

  const date = new Date();
  const dateKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  await writeDailyActivityNote(dateKey, "仅在活动记录中出现的日报私有文字");
  const disabled = testConfig(activityDirectory);
  disabled.activity.enabled = false;
  const disabledRequests: ModelStreamContext[] = [];
  const disabledAgent = new AgentSession({ workspaceRoot: workspace, config: disabled,
    model: captureModel(disabledRequests), toolRegistry: new ToolRegistry(),
    permissionManager: new PermissionManager({ ...disabled.permission, source: "test" }),
    recorder: new SessionRecorder(workspace) });
  try {
    await disabledAgent.initialize();
    assert.equal((await disabledAgent.runTask("你好")).status, "completed");
    assert.doesNotMatch(requestText(disabledRequests.at(-1)?.messages ?? []), /登录排查完成|日报私有文字/u);
    assert.doesNotMatch(disabledRequests.at(-1)?.systemPrompt ?? "", /## Activity Recorder/u);
  } finally {
    await disabledAgent.close();
  }
} finally {
  await store.close();
  if (previousRoot === undefined) delete process.env[BINY_AGENT_DIR_ENV];
  else process.env[BINY_AGENT_DIR_ENV] = previousRoot;
  await rm(root, { recursive: true, force: true });
}

function requestText(messages: readonly AgentMessage[]): string {
  return messages.filter((message) => message.role === "user").map((message) => typeof message.content === "string"
    ? message.content : message.content.filter((part) => part.type === "text").map((part) => part.text).join("\n")).join("\n");
}

function captureModel(requests: ModelStreamContext[]): AgentModel {
  return testModel({ provider: "fixture", modelId: "activity-chat-runtime", stream: async (context, options) => {
    if (options?.requestContext?.operation === "agent") {
      requests.push({ ...context, messages: [...context.messages] });
    }
    return (async function* (): AsyncGenerator<ModelStreamEvent> {
      yield { type: "text-delta", text: "收到" };
      yield { type: "finish", reason: "stop" };
    })();
  } });
}

function fakeRuntime(): EmbeddingModelRuntime {
  return {
    fingerprint: "activity-runtime-fixture",
    descriptor: { ref: { kind: "local", model: "multilingual-e5-small" }, fingerprint: "activity-runtime-fixture",
      displayName: "fixture", recommendedThreshold: 0.75, source: "local", dimensions: 2 },
    embed: async () => ({ embeddings: [new Float32Array([1, 0])], dimensions: 2,
      fingerprint: "activity-runtime-fixture", model: { kind: "local", model: "multilingual-e5-small" } })
  };
}

function testConfig(activityDirectory: string): AgentConfig {
  const config = structuredClone(defaultConfig) as AgentConfig;
  config.activity.enabled = true;
  config.activity.outputDirectory = activityDirectory;
  config.context.memory.useMemories = false;
  config.context.memory.generateMemories = false;
  return config;
}

function analysis(sessionId: string): ActivitySessionAnalysis {
  return { sessionId, analyzedAt: new Date().toISOString(), analyzerModel: "fixture", project: "Biny",
    title: "登录排查完成", description: "定位到配置差异", summary: "登录排查完成，定位到配置差异",
    topics: [], prs: [], issues: [], people: [], versions: [], decisions: [], entities: [], highlights: [],
    worthMemory: false, worthKnowledge: false, isMeeting: false, storageTier: "standard", confidence: 1,
    sourceEventCount: 3, inputHash: `activity-chat-runtime-${sessionId}` };
}
