import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:http";
import { mkdtemp, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { configSchema, defaultConfig } from "../src/config/schema.js";
import { DesktopAgentManager } from "../src/desktop/electron/main/DesktopAgentManager.js";
import { DesktopConfigStore } from "../src/desktop/electron/main/DesktopConfigStore.js";
import { DesktopProjectService } from "../src/desktop/electron/main/DesktopProjectService.js";
import { DesktopStateStore } from "../src/desktop/electron/main/DesktopStateStore.js";
import { DesktopUserDataStore } from "../src/desktop/electron/main/DesktopUserDataStore.js";
import type { AgentHostEvent } from "../src/runtime/agentEvents.js";
import { removeTestRoot } from "./helpers/memoryOwnerCleanup.js";

async function until(condition: () => boolean, evidence: () => string): Promise<void> {
  const deadline = Date.now() + 12000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(evidence());
    await delay(15);
  }
}

test("a desktop comparison stays in the chat", { timeout: 40000 }, async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "biny-choice-desktop-")));
  const saved = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = path.join(root, "agent");
  const urls: string[] = [];
  const events: AgentHostEvent[] = [];
  const request = "Give me two layout options";
  const answer = "方案 A：侧栏\n便于切换\n方案 B：标签\n节省空间";
  const providerRequests: string[] = [];
  const provider = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += String(chunk);
    if (body.includes(request)) providerRequests.push(body);
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end([{ delta: { content: answer }, finish_reason: null }, { delta: {}, finish_reason: "stop" }]
      .map(choice => "data: " + JSON.stringify({ choices: [{ index: 0, ...choice }] }) + "\n\n").join("") + "data: [DONE]\n\n");
  });
  let manager: DesktopAgentManager | undefined;
  try {
    await new Promise<void>(resolve => provider.listen(0, "127.0.0.1", resolve));
    const address = provider.address();
    assert.ok(address && typeof address !== "string");
    const config = new DesktopConfigStore(path.join(root, "config"), { persistent: true, get: async () => undefined, set: async () => {}, delete: async () => {} });
    await config.save(configSchema.parse({ ...defaultConfig, defaultModel: "fixture",
      providers: { fixture: { type: "openai-compatible", baseUrl: `http://127.0.0.1:${address.port}/v1`, requiresApiKey: false, retry: { maxAttempts: 1 } } },
      models: { fixture: { provider: "fixture", model: "fixture", contextWindow: 128000, capabilities: { tools: true, reasoning: false, streaming: true } } },
      agent: { ...defaultConfig.agent, toolExecutionMode: "direct" },
      chat: { ...defaultConfig.chat, defaultToolSelection: "all", defaultSkillSelection: "none" },
      context: { ...defaultConfig.context, memory: { ...defaultConfig.context.memory, useMemories: false, generateMemories: false } }
    }));
    const storage = new DesktopUserDataStore(path.join(root, "desktop"));
    await storage.initialize();
    const state = new DesktopStateStore(path.join(root, "state.json"));
    await state.load();
    const projects = new DesktopProjectService(state, storage, config);
    const project = await projects.createProject(root);
    manager = new DesktopAgentManager(state, projects, config, (_project, update) => {
      if (update.event) events.push(update.event);
    }, async url => { urls.push(url); });
    const run = await manager.sendPrompt(project.id, undefined, request, []);
    await until(() => events.some(event => event.type === "run.completed" && event.runId === run.runId),
      () => JSON.stringify(events.slice(-5).map(event => event.type === "run.failed" ? event : event.type)));
    const history = await manager.openSession(project.id, run.sessionId);
    assert.ok(history.events.some(event => event.type === "assistant_message" && event.content.includes(answer)));
    assert.ok(providerRequests.length > 0);
    for (const body of providerRequests) assert.doesNotMatch(body, /biny-choices|PresentChoices/u);
    assert.deepEqual(urls, []);
  } finally {
    await manager?.closeAll();
    provider.closeAllConnections();
    await new Promise<void>(resolve => provider.close(() => resolve()));
    if (saved === undefined) delete process.env.BINY_AGENT_DIR; else process.env.BINY_AGENT_DIR = saved;
    // 关闭运行时后仍可能有最后一笔写入落盘；删除目录允许短暂重试。
    await removeTestRoot(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
