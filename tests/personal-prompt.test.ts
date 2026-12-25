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
import { defaultPersonalRunSettings, writePersonalRunSettings } from "../src/runtime/personalPolicy.js";
import { SessionRecorder } from "../src/session/recorder.js";
import { createSessionFile, ensureAgentDirs } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";

interface Request { system: string; messages: string }

async function session(context: TestContext, personalMain: boolean): Promise<{ agent: AgentSession; requests: Request[] }> {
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
  const agent = new AgentSession({
    workspaceRoot: root, persistenceRoot: root, config, recorder, toolRegistry: new ToolRegistry(),
    permissionManager: new PermissionManager(config.permission),
    model: testModel({
      provider: "fixture", modelId: "personal-prompt", runtime: "builtin-llama.cpp", dataResidency: "local",
      stream: async (request, options) => {
        if (options?.requestContext?.operation === "agent") requests.push({ system: request.systemPrompt ?? "", messages: JSON.stringify(request.messages) });
        return (async function* (): AsyncGenerator<ModelStreamEvent> {
          yield { type: "text-delta", text: "好" };
          yield { type: "finish", reason: "stop" };
        })();
      }
    })
  });
  cleanup.agent = agent;
  await agent.initialize();
  return { agent, requests };
}

test("the main conversation talks like a friend and hands longer jobs to background runs", async (context) => {
  const { agent, requests } = await session(context, true);
  await agent.runTask("帮我整理一下下周的安排", { emotionAnalysis: false });
  assert.equal(requests.length, 1);
  assert.match(requests[0]!.system, /PERSONAL ASSISTANT MAIN CONVERSATION/u);
  assert.match(requests[0]!.system, /biny background start/u);
  assert.doesNotMatch(requests[0]!.system, /cannot use the network/u, "background runs have the same tools as the main conversation");
  assert.doesNotMatch(requests[0]!.messages, /BACKGROUND RUN RULES/u, "the user is watching an ordinary turn");
  const { system, messages } = requests[0]!;
  assert.match(messages, /\[How to talk here\].*a few short messages beat one long one.*Have opinions, be warm.*帮我整理一下下周的安排/su, "the voice rules sit right before the new message");
  assert.doesNotMatch(system, /How to talk here/u);
  assert.doesNotMatch(system, /Before the first tool call|PROACTIVE UPDATES/u, "work narration rules would contradict the voice rules");
});

test("a scheduled turn carries the user's background rules", async (context) => {
  const { agent, requests } = await session(context, true);
  await agent.runTask("[Scheduled check-in]", { source: "auto", emotionAnalysis: false });
  assert.equal(requests.length, 1);
  assert.match(requests[0]!.messages, /BACKGROUND RUN RULES/u);
  assert.match(requests[0]!.messages, /Never: change files on this computer\./u);
});

test("other conversations in the personal workspace keep the ordinary prompt", async (context) => {
  const { agent, requests } = await session(context, false);
  await agent.runTask("你好", { emotionAnalysis: false });
  assert.doesNotMatch(requests[0]!.system, /PERSONAL ASSISTANT MAIN CONVERSATION/u);
  assert.match(requests[0]!.system, /Before the first tool call/u);
  assert.doesNotMatch(requests[0]!.messages, /How to talk here/u);
});
