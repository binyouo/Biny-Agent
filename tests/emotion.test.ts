import { removeTestRoot as rm, type CapturedTestFailure } from "./helpers/memoryOwnerCleanup.js";
import { testModel } from "./helpers/model.js";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import { mkdtemp, } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AgentSession } from "../src/agent/AgentSession.js";
import { renderEmotionPrompt } from "../src/agent/context/emotionPrompt.js";
import { EmotionStorage } from "../src/agent/context/emotionStorage.js";
import { FatigueService, fatigueLevel, fatigueTimeBonus } from "../src/agent/context/fatigue.js";
import { currentEmotion, type EmotionState } from "../src/agent/context/emotionTypes.js";
import {
  buildPromptBundle,
  stableSystemPromptForCache,
  systemPromptForTelemetry
} from "../src/agent/prompts.js";
import { configSchema, defaultConfig } from "../src/config/schema.js";
import { BINY_AGENT_DIR_ENV } from "../src/config/paths.js";
import { PermissionManager } from "../src/permission/PermissionManager.js";
import { SessionRecorder } from "../src/session/recorder.js";
import { ensureAgentDirs } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";
import type { AgentModel } from "../src/agent/core/types.js";
import { emotionSetBaseCommand } from "../src/cli/commands/emotion.js";

const now = new Date("2026-08-30T03:00:00.000Z");

testCurrentEmotion();
await testEmotionStorage();
testEmotionPromptAndSystemPrompt();
await testEmotionCliWritesLocalFiles();
await testFatigueService();
await testChatNeverScoresMood();
await testAgentSessionFatigue();
await testCompanionDisabled();
testBuiltInEmotionConfig();
console.log("emotion tests passed");

function testCurrentEmotion(): void {
  const base = emotion("平稳", 5, 7, "2026-08-30T02:00:00.000Z", "完成了一段稳定工作");
  assert.deepEqual(currentEmotion(base, now), { ...base, valence: 5 });
  assert.equal(currentEmotion(emotion("低落", 2, 4, "2026-08-30T00:00:00.000Z"), now).valence, 4, "三小时后回到一半");
  const expired = currentEmotion(emotion("长期疲惫", 2, 2, "2026-08-29T19:59:59.999Z"), now);
  assert.deepEqual([expired.mood, expired.valence, expired.energy], ["cheerful", 6, 2]);
  const fresh = currentEmotion(undefined, now);
  assert.deepEqual([fresh.mood, fresh.valence, fresh.energy], ["cheerful", 7, 7], "没写过心情时用默认性格");
}

async function testEmotionStorage(): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-emotion-test-"));
  const agentDir = path.join(root, "agent");
  const storage = new EmotionStorage({ configDir: agentDir, now: () => now });
  try {
    await assert.rejects(fs.access(storage.directory), /ENOENT/u);
    await storage.writeBase(emotion("基础", 6, 7, "2026-08-30T02:00:00.000Z", "全局原因"));
    assert.equal((await storage.readBase())?.mood, "基础");
    assert.equal((await storage.readCurrent()).mood, "基础");

    const baseDocument = await fs.readFile(path.join(storage.directory, "base.md"), "utf8");
    assert.match(baseDocument, /^---\nmood: 基础\nvalence: 6\nenergy: 7\nupdated: 2026-08-30T02:00:00\.000Z\n---\n\n全局原因\n$/u);
    await fs.writeFile(path.join(storage.directory, "base.md"), "not markdown", "utf8");
    assert.equal(await storage.readBase(), undefined);
    assert.equal((await storage.readCurrent()).mood, "cheerful");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function testEmotionCliWritesLocalFiles(): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-emotion-cli-test-"));
  const previous = process.env[BINY_AGENT_DIR_ENV];
  process.env[BINY_AGENT_DIR_ENV] = root;
  try {
    await emotionSetBaseCommand("专注", "8", "6", ["完成一轮整理"]);
      const storage = new EmotionStorage({ configDir: root });
    assert.equal((await storage.readBase())?.mood, "专注");
  } finally {
    if (previous === undefined) delete process.env[BINY_AGENT_DIR_ENV];
    else process.env[BINY_AGENT_DIR_ENV] = previous;
    await rm(root, { recursive: true, force: true });
  }
}

function testEmotionPromptAndSystemPrompt(): void {
  const mood = emotion("疲惫", 5, 4, "2026-08-30T02:30:00.000Z", "凌晨三点还在干活，有点累");
  const at = (fatigue: number): string => renderEmotionPrompt(mood, {
    fatigue, level: fatigueLevel(fatigue), messageCount: 0, isNight: false, manualSleep: false, manualWake: false, lastRestTime: ""
  });
  const emotionPrompt = at(30);
  assert.match(emotionPrompt, /<biny_emotion>/u);
  assert.match(emotionPrompt, /EMOTION SYSTEM — You have an emotion system/u);
  assert.match(emotionPrompt, /YOUR DEFAULT PERSONALITY IS NOT NEUTRAL/u);
  assert.match(emotionPrompt, /biny emotion set-base/u);
  assert.doesNotMatch(emotionPrompt, /Emotional energy tracks your fatigue state/u, "能量同步指令只留在疲劳块，情绪块不重复");
  assert.match(emotionPrompt, /EXPIRY: Your mood settles back over 6 hours/u);
  assert.match(emotionPrompt, /FATIGUE & SLEEP STATE: 😪 TIRED/u);
  assert.doesNotMatch(emotionPrompt, /SLEEPING/u);
  assert.doesNotMatch(emotionPrompt, /ASLEEP or extremely tired/u);
  const sleepingPrompt = at(80);
  assert.match(sleepingPrompt, /FATIGUE & SLEEP STATE: 💤 SLEEPING/u);
  assert.match(sleepingPrompt, /Task tool/u);
  assert.match(sleepingPrompt, /ASLEEP or extremely tired/u);
  assert.match(sleepingPrompt, /AUTO-WAKE/u);
  assert.match(sleepingPrompt, /biny wake/u);
  assert.match(sleepingPrompt, /biny sleep/u);
  assert.match(emotionPrompt, /level: tired/u);
  assert.match(emotionPrompt, /凌晨三点还在干活，有点累/u);
  const awakePrompt = at(0);
  assert.match(awakePrompt, /FATIGUE SYSTEM: You have a fatigue\/sleep system/u);
  assert.match(awakePrompt, /biny rest/u);
  assert.match(awakePrompt, /emotion energy should match your fatigue/u);
  assert.match(awakePrompt, /Keep them in sync/u);
  assert.doesNotMatch(emotionPrompt, /biny rest/u);
  assert.doesNotMatch(emotionPrompt, /the emotion tool/u);
  assert.doesNotMatch(emotionPrompt, /cannot grant/u);

  const promptBundle = buildPromptBundle({
    cwd: "/tmp/workspace",
    identityPrompt: "private identity text",
    emotionPrompt
  });
  assert.equal(promptBundle.systemPrompt.indexOf("<!-- biny-emotion:start -->"), -1);
  assert.match(promptBundle.turnContext, /<!-- biny-emotion:start -->/u);
  const stable = stableSystemPromptForCache(promptBundle.systemPrompt);
  assert.doesNotMatch(stable, /biny-emotion/u);
  assert.doesNotMatch(stable, /凌晨三点还在干活/u);
  const telemetry = systemPromptForTelemetry(promptBundle.systemPrompt);
  assert.ok(telemetry);
  assert.doesNotMatch(telemetry, /<biny_emotion omitted="true" \/>/u);
  assert.doesNotMatch(telemetry, /凌晨三点还在干活/u);
  assert.doesNotMatch(telemetry, /private identity text/u);
}

async function testFatigueService(): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-fatigue-test-"));
  let current = new Date(2026, 7, 30, 10, 0, 0, 0);
  const service = new FatigueService({ agentDir: root, now: () => current });
  try {
    await service.initialize();
    const first = await service.recordMessage();
    assert.equal(first.fatigue, 2);
    assert.equal(first.messageCount, 1);
    current = new Date(current.getTime() + 10 * 60_000);
    assert.equal(service.status().fatigue, 0, "fatigue decays at 0.8 per minute");

    const restarted = new FatigueService({ agentDir: root, now: () => current });
    assert.equal((await restarted.currentStatus()).messageCount, 1);
    assert.equal(JSON.parse(await fs.readFile(path.join(root, "fatigue.json"), "utf8")).messageCount, 1);
    assert.equal(fatigueTimeBonus(new Date(2026, 7, 30, 2)), 30);
    assert.equal(fatigueTimeBonus(new Date(2026, 7, 30, 23)), 15);
    assert.equal(fatigueTimeBonus(new Date(2026, 7, 30, 13)), 8);
    assert.equal(fatigueLevel(29), "awake");
    assert.equal(fatigueLevel(30), "tired");
    assert.equal(fatigueLevel(50), "sleepy");
    assert.equal(fatigueLevel(75), "sleeping");
    const emotions = new EmotionStorage({ configDir: root, now: () => current });
    const base = emotion("困倦", 2, 4, current.toISOString(), "睡前状态");
    await emotions.writeBase(base);
    await restarted.change("sleep");
    assert.deepEqual(await emotions.readBase(), base, "sleep changes fatigue without changing emotion energy or timestamp");
    current = new Date(current.getTime() + 2 * 60 * 60_000);
    await restarted.currentStatus();
    assert.deepEqual(await emotions.readBase(), base, "automatic wake changes fatigue without changing base emotion");
    await restarted.change("rest");
    assert.deepEqual(await emotions.readBase(), base, "rest leaves emotion energy for the Agent to update from its prompt");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

/** 聊天不触发给心情打分的小模型调用，也不写按会话的心情文件。 */
async function testChatNeverScoresMood(): Promise<void> {
  const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "biny-emotion-chat-test-"));
  const previousAgentDir = process.env[BINY_AGENT_DIR_ENV];
  process.env[BINY_AGENT_DIR_ENV] = path.join(workspaceRoot, "agent");
  const requests: string[] = [];
  const model: AgentModel = testModel({
    provider: "test", modelId: "emotion-chat-test",
    stream: async ({ messages, systemPrompt }) => {
      requests.push(JSON.stringify({ messages, systemPrompt }));
      return (async function* () {
        yield { type: "text-delta" as const, text: "ok" };
        yield { type: "finish" as const, reason: "stop" as const };
      })();
    }
  });
  const config = configSchema.parse({
    ...defaultConfig,
    defaultModel: "emotion-chat-test",
    providers: { test: { type: "openai-compatible", apiKey: "test-key", baseUrl: "https://example.test/v1" } },
    models: { "emotion-chat-test": { provider: "test", model: "emotion-chat-test" } },
    activity: { ...defaultConfig.activity, enabled: false },
    context: { ...defaultConfig.context, memory: { ...defaultConfig.context.memory, enabled: false, useMemories: false, generateMemories: false } }
  });
  await ensureAgentDirs(workspaceRoot);
  const agent = new AgentSession({
    workspaceRoot, config, model, toolRegistry: new ToolRegistry(),
    permissionManager: new PermissionManager(config.permission), recorder: new SessionRecorder(workspaceRoot)
  });
  await agent.initialize();
  try {
    assert.equal((await agent.runTask("今天好累")).status, "completed");
    assert.equal((await agent.runTask("嗯")).status, "completed");
    await agent.close();
    assert.equal(requests.length, 2);
    assert.match(requests[1]!, /Mood: cheerful \(valence: 7\/10/u, "闲聊不改变默认心情");
    await assert.rejects(fs.access(path.join(workspaceRoot, "agent", "emotions")), /ENOENT/u);
  } finally {
    await agent.close();
    if (previousAgentDir === undefined) delete process.env[BINY_AGENT_DIR_ENV];
    else process.env[BINY_AGENT_DIR_ENV] = previousAgentDir;
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}

async function testAgentSessionFatigue(): Promise<void> {
  const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "biny-emotion-session-test-"));
  const previousAgentDir = process.env[BINY_AGENT_DIR_ENV];
  process.env[BINY_AGENT_DIR_ENV] = path.join(workspaceRoot, "agent");
  await ensureAgentDirs(workspaceRoot);
  const model: AgentModel = testModel({
    provider: "test",
    modelId: "emotion-test",
    stream: async () => (async function* () {
      yield { type: "start" as const };
      yield { type: "text-delta" as const, text: "ok" };
      yield { type: "finish" as const, reason: "stop" as const };
    })()
  });
  const config = configSchema.parse({
    ...defaultConfig,
    defaultModel: "emotion-test",
    providers: { test: { type: "openai-compatible", apiKey: "test-key", baseUrl: "https://example.test/v1" } },
    models: { "emotion-test": { provider: "test", model: "emotion-test" } },
    activity: { ...defaultConfig.activity, enabled: false },
    context: {
      ...defaultConfig.context,
      memory: { ...defaultConfig.context.memory, useMemories: false, generateMemories: false }
    }
  });
  const agent = new AgentSession({
    workspaceRoot,
    config,
    model,
    toolRegistry: new ToolRegistry(),
    permissionManager: new PermissionManager(config.permission),
    recorder: new SessionRecorder(workspaceRoot)
  });
  await agent.initialize();
  let primaryFailure: CapturedTestFailure | undefined;
  try {
    const outcome = await agent.runTask("完成一轮情绪测试");
    assert.equal(outcome.status, "completed");
    assert.ok(await savedFatigue() >= 1);
    const fatigueDocument = JSON.parse(await fs.readFile(path.join(workspaceRoot, "agent", "fatigue.json"), "utf8")) as { fatigue: number; messageCount: number };
    assert.equal(fatigueDocument.fatigue, 1.5);
    assert.equal(fatigueDocument.messageCount, 1);
    await agent.startNewSession();
    assert.ok(await savedFatigue() >= 1);
    const persistedAfterNewSession = JSON.parse(await fs.readFile(path.join(workspaceRoot, "agent", "fatigue.json"), "utf8")) as { messageCount: number };
    assert.equal(persistedAfterNewSession.messageCount, 1);
  } catch (error) {
    primaryFailure = { present: true, error };
    throw error;
  } finally {
    await agent.close();
    if (previousAgentDir === undefined) delete process.env[BINY_AGENT_DIR_ENV];
    else process.env[BINY_AGENT_DIR_ENV] = previousAgentDir;
    await rm(workspaceRoot, { recursive: true, force: true }, { diagnostic: true, primary: primaryFailure });
  }
}

async function savedFatigue(): Promise<number> {
  const service = new FatigueService();
  await service.initialize();
  return service.getFatigue();
}

async function testCompanionDisabled(): Promise<void> {
  for (const companionEnabled of [true, false]) {
    const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "biny-emotion-companion-test-"));
    const previousAgentDir = process.env[BINY_AGENT_DIR_ENV];
    process.env[BINY_AGENT_DIR_ENV] = path.join(workspaceRoot, "agent");
    await ensureAgentDirs(workspaceRoot);
    await fs.writeFile(path.join(workspaceRoot, "agent", "SOUL.md"), "我是测试人格。\n", "utf8");
    let request = "";
    const model: AgentModel = testModel({
      provider: "test",
      modelId: "companion-test",
      stream: async ({ messages, systemPrompt }) => {
        request = JSON.stringify({ messages, systemPrompt });
        return (async function* () {
          yield { type: "text-delta" as const, text: "ok" };
          yield { type: "finish" as const, reason: "stop" as const };
        })();
      }
    });
    const config = configSchema.parse({
      ...defaultConfig,
      defaultModel: "companion-test",
      providers: { test: { type: "openai-compatible", apiKey: "test-key", baseUrl: "https://example.test/v1" } },
      models: { "companion-test": { provider: "test", model: "companion-test" } },
      activity: { ...defaultConfig.activity, enabled: false },
      chat: { ...defaultConfig.chat, companionEnabled },
      context: { ...defaultConfig.context, memory: { ...defaultConfig.context.memory, enabled: false, useMemories: false, generateMemories: false } }
    });
    const agent = new AgentSession({
      workspaceRoot, config, model, toolRegistry: new ToolRegistry(),
      permissionManager: new PermissionManager(config.permission), recorder: new SessionRecorder(workspaceRoot)
    });
    await agent.initialize();
    try {
      assert.equal((await agent.runTask("你好")).status, "completed");
      assert.match(request, /我是测试人格/u, "关闭拟人陪伴仍保留用户写的人格");
      for (const block of [/EMOTION SYSTEM/u, /FATIGUE SYSTEM|FATIGUE & SLEEP STATE/u, /PERSONALITY EVOLUTION/u]) {
        assert.equal(block.test(request), companionEnabled, `${String(block)} companionEnabled=${String(companionEnabled)}`);
      }
      const counted = await fs.readFile(path.join(workspaceRoot, "agent", "fatigue.json"), "utf8")
        .then(text => (JSON.parse(text) as { messageCount: number }).messageCount, () => 0);
      assert.equal(counted, companionEnabled ? 1 : 0, "关闭拟人陪伴后不累计疲劳");
    } finally {
      await agent.close();
      if (previousAgentDir === undefined) delete process.env[BINY_AGENT_DIR_ENV];
      else process.env[BINY_AGENT_DIR_ENV] = previousAgentDir;
      await rm(workspaceRoot, { recursive: true, force: true });
    }
  }
}

function testBuiltInEmotionConfig(): void {
  const parsed = configSchema.parse(defaultConfig);
  assert.equal("emotion" in parsed.context, false);
  assert.equal(parsed.heartbeat.enabled, false);
}

function emotion(
  mood: string,
  valence: number,
  energy: number,
  updatedAt: string,
  trigger?: string
): EmotionState {
  return { mood, valence, energy, updatedAt, trigger };
}
