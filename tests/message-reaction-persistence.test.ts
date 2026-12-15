import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { AgentSession } from "../src/agent/AgentSession.js";
import { defaultConfig } from "../src/config/schema.js";
import { PermissionManager } from "../src/permission/PermissionManager.js";
import { readSessionEvents } from "../src/session/events.js";
import { messageReactions } from "../src/session/reactions.js";
import { SessionRecorder } from "../src/session/recorder.js";
import { ensureAgentDirs } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { testModel } from "./helpers/model.js";

test("同一消息的快速连点与自动回执按提交顺序落盘，失败不阻塞下一次", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-reaction-"));
  const previous = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = path.join(root, "global");
  t.after(async () => {
    if (previous === undefined) delete process.env.BINY_AGENT_DIR;
    else process.env.BINY_AGENT_DIR = previous;
    await rm(root, { recursive: true, force: true });
  });
  await ensureAgentDirs(root);
  const recorder = new SessionRecorder(root);
  const config = structuredClone(defaultConfig);
  config.context.memory.useMemories = false;
  config.context.memory.generateMemories = false;
  const agent = new AgentSession({ workspaceRoot: root, recorder, config,
    model: testModel({ provider: "fixture", modelId: "fixture", stream: async () => assert.fail() }),
    permissionManager: new PermissionManager({ ...config.permission, source: "test" }), toolRegistry: new ToolRegistry() });
  try {
    await agent.initialize();
    await recorder.recordAndFlush({ type: "user_message", messageId: "m1", content: "测试" });
    await Promise.all([
      agent.react("m1", { emoji: "👍", by: "user" }),
      agent.react("m1", { emoji: "👀", by: "assistant", ifNone: true }),
      agent.react("m1", { emoji: "🎉", by: "user" })
    ]);
    const saved = async () => messageReactions(await readSessionEvents(recorder.filePath)).get("m1");
    assert.deepEqual(await saved(), [{ emoji: "👍", by: "user" }, { emoji: "🎉", by: "user" }]);
    await assert.rejects(agent.react("other", { emoji: "🔥", by: "user" }), /not in this conversation/u);
    await agent.react("m1", { emoji: "👍", by: "user", remove: true });
    assert.deepEqual(await saved(), [{ emoji: "🎉", by: "user" }]);
  } finally { await agent.close(); }
});
