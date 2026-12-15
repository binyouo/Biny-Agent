/** 手动工具名单只列菜单里的工具，菜单外的工具要靠工具搜索找到；空名单表示不用任何工具。 */
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { z } from "zod";
import { AgentSession } from "../src/agent/AgentSession.js";
import type { AgentModel, ModelStreamEvent } from "../src/agent/core/types.js";
import { configSchema, defaultConfig } from "../src/config/schema.js";
import { PermissionManager } from "../src/permission/PermissionManager.js";
import { SessionRecorder } from "../src/session/recorder.js";
import { ensureAgentDirs } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { createToolSearchTool } from "../src/tools/toolSearch.js";
import { removeTestRoot } from "./helpers/memoryOwnerCleanup.js";
import { testModel } from "./helpers/model.js";

async function declaredTools(selection: string[], mode: "direct" | "code_mode" = "direct"): Promise<string[]> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-manual-tool-search-"));
  await ensureAgentDirs(root);
  const registry = new ToolRegistry();
  for (const name of ["Read", "BrowserOpen"]) registry.registerBuiltinTool({
    name, description: name, risk: "read", parameters: { type: "object", properties: {} }, schema: z.object({}),
    resolveExecution: () => ({ approvalRule: name, execute: async () => ({ ok: true }) })
  });
  registry.registerBuiltinTool(createToolSearchTool(() => registry.listEntries()));
  const requests: string[][] = [];
  const model: AgentModel = testModel({ provider: "test", modelId: "manual", supportsTools: true, async stream(context) {
    requests.push(context.tools.map((tool) => tool.name));
    return (async function* (): AsyncGenerator<ModelStreamEvent> {
      yield { type: "text-delta", text: "ok" };
      yield { type: "finish", reason: "stop" };
    })();
  } });
  const config = configSchema.parse({ ...defaultConfig,
    agent: { ...defaultConfig.agent, toolExecutionMode: mode },
    context: { ...defaultConfig.context, memory: { ...defaultConfig.context.memory, useMemories: false, generateMemories: false } }
  });
  const session = new AgentSession({ workspaceRoot: root, config, recorder: new SessionRecorder(root), model, toolRegistry: registry,
    permissionManager: new PermissionManager(config.permission) });
  try {
    await session.initialize();
    const outcome = await session.runTask("hello", { emotionAnalysis: false, capabilitySelection: { tools: selection, skills: "none" } });
    assert.equal(outcome.status, "completed", outcome.error);
    return requests[0] ?? [];
  } finally {
    await session.close();
    await removeTestRoot(root, { recursive: true, force: true });
  }
}

test("手动勾选的名单附带工具搜索，未勾选的工具不直接下发", async () => {
  assert.deepEqual((await declaredTools(["Read"])).sort(), ["Read", "ToolSearch"]);
});

test("全不选时不下发任何工具，也不附带工具搜索", async () => {
  assert.deepEqual(await declaredTools([]), []);
});
