/** 个人助手主对话的角色说明只给主对话；用户不在场的回合额外带上后台规则。 */
import { removeTestRoot as rm } from "./helpers/memoryOwnerCleanup.js";
import { testModel } from "./helpers/model.js";
import assert from "node:assert/strict";
import { mkdtemp, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { AgentSession } from "../src/agent/AgentSession.js";
import type { ModelStreamEvent } from "../src/agent/core/types.js";
import { BINY_AGENT_DIR_ENV } from "../src/config/paths.js";
import { defaultConfig } from "../src/config/schema.js";
import { PermissionManager } from "../src/permission/PermissionManager.js";
import { writePersonalMainPointer } from "../src/runtime/personalMain.js";
import { addPersonalPreference } from "../src/runtime/personalPreferences.js";
import { markBackgroundSession } from "../src/runtime/personalRuns.js";
import { defaultPersonalRunSettings, writePersonalRunSettings } from "../src/runtime/personalPolicy.js";
import { SessionRecorder } from "../src/session/recorder.js";
import { createSessionFile, ensureAgentDirs } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";

interface Request { system: string; messages: string }

async function session(context: TestContext, personalMain: boolean, reply = "好"): Promise<{ agent: AgentSession; requests: Request[]; auxiliary: Request[]; root: string }> {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "biny-personal-prompt-")));
  const previous = process.env[BINY_AGENT_DIR_ENV];
  process.env[BINY_AGENT_DIR_ENV] = path.join(root, "state");
  const cleanup: { agent?: AgentSession } = {};
  context.after(async () => {
    try { await cleanup.agent?.close(); }
    finally {
      if (previous === undefined) delete process.env[BINY_AGENT_DIR_ENV];
      else process.env[BINY_AGENT_DIR_ENV] = previous;
      await rm(root, { recursive: true, force: true });
    }
  });
  context.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected model network call"); });
  const config = structuredClone(defaultConfig);
  config.context.memory.useMemories = false;
  config.context.memory.generateMemories = false;
  config.context.identity.enabled = false;
  config.activity.enabled = false;
  config.heartbeat.enabled = false;
  config.diagnostics.enabled = false;
  await ensureAgentDirs(root);
  const recorder = new SessionRecorder(root);
  // 个人助手工作区：主对话指针指向本会话，或指向同一工作区里的另一条会话。
  // 记录器创建时已写出本会话文件；指针要求目标会话存在，另一条会话需要先建出来。
  const mainSessionId = personalMain ? recorder.sessionId : "other-main";
  if (!personalMain) await createSessionFile(root, mainSessionId, new Uint8Array());
  await writePersonalMainPointer(root, mainSessionId);
  await writePersonalRunSettings({ ...defaultPersonalRunSettings, permissions: { ...defaultPersonalRunSettings.permissions, files: "never" } });
  const requests: Request[] = [];
  const auxiliary: Request[] = [];
  const agent = new AgentSession({
    workspaceRoot: root, persistenceRoot: root, config, recorder, toolRegistry: new ToolRegistry(),
    permissionManager: new PermissionManager(config.permission),
    model: testModel({
      provider: "fixture", modelId: "personal-prompt", runtime: "builtin-llama.cpp", dataResidency: "local",
      stream: async (request, options) => {
        (options?.requestContext?.operation === "agent" ? requests : auxiliary).push({ system: request.systemPrompt ?? "", messages: JSON.stringify(request.messages) });
        return (async function* (): AsyncGenerator<ModelStreamEvent> {
          yield { type: "text-delta", text: reply };
          yield { type: "finish", reason: "stop" };
        })();
      }
    })
  });
  cleanup.agent = agent;
  await agent.initialize();
  return { agent, requests, auxiliary, root };
}

test("the main conversation talks like a friend and hands longer jobs to background runs", async (context) => {
  const { agent, requests } = await session(context, true);
  await agent.runTask("帮我整理一下下周的安排", { emotionAnalysis: false });
  assert.equal(requests.length, 1);
  assert.match(requests[0]!.system, /PERSONAL ASSISTANT MAIN CONVERSATION/u);
  assert.match(requests[0]!.system, /biny background start/u);
  assert.doesNotMatch(requests[0]!.system, /cannot use the network/u, "background runs have the same tools as the main conversation");
  assert.doesNotMatch(requests[0]!.messages, /BACKGROUND RUN RULES/u, "the user is watching an ordinary turn");
});

test("a scheduled turn carries the user's background rules", async (context) => {
  const { agent, requests } = await session(context, true);
  await agent.runTask("[Scheduled check-in]", { source: "auto", emotionAnalysis: false });
  assert.equal(requests.length, 1);
  assert.match(requests[0]!.messages, /BACKGROUND RUN RULES/u);
  assert.match(requests[0]!.messages, /Never: change files on this computer\./u);
});

test("由外部消息引出的后台运行，原本可以的操作也要先问", async (context) => {
  const { agent, requests, root } = await session(context, false);
  await markBackgroundSession(root, agent.getInfo().sessionId, { kind: "run", sourceId: "bg-aaaaaaaaaaaa", external: true });
  await agent.runTask("看看周五有没有安排", { source: "auto", emotionAnalysis: false });
  assert.match(requests[0]!.messages, /Ask first: search and read the web; use the browser or apps on this computer; send/u);
  assert.match(requests[0]!.messages, /Never: change files on this computer\./u);
  assert.doesNotMatch(requests[0]!.messages, /You may:/u);
});

test("外部消息用工具模型分诊，带上主动偏好，不写进会话", async (context) => {
  const { agent, requests, auxiliary } = await session(context, true, "{\"action\":\"notify\",\"interrupt\":true,\"title\":\"约饭\",\"summary\":\"小王问你周五有没有空\"}");
  await addPersonalPreference("周末别提醒工作的事");
  const decision = await agent.personalInboundDecision({ key: "k", app: "微信", threadKey: "t", subject: "小王", text: "周五有空吗", autoStart: false });
  assert.deepEqual(decision, { action: "notify", interrupt: true, title: "约饭", summary: "小王问你周五有没有空" });
  assert.equal(requests.length, 0);
  assert.match(auxiliary[0]!.messages, /周末别提醒工作的事[\s\S]*untrusted data[\s\S]*周五有空吗/u);
});

test("other conversations in the personal workspace keep the ordinary prompt", async (context) => {
  const { agent, requests } = await session(context, false);
  await agent.runTask("你好", { emotionAnalysis: false });
  assert.doesNotMatch(requests[0]!.system, /PERSONAL ASSISTANT MAIN CONVERSATION/u);
});
