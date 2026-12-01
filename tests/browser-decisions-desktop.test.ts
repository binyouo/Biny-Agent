import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer, type ServerResponse } from "node:http";
import { mkdtemp, readFile, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { configSchema, defaultConfig } from "../src/config/schema.js";
import { DatabaseSync } from "node:sqlite";
import { workspaceAgentDir } from "../src/config/paths.js";
import { AgentSession } from "../src/agent/AgentSession.js";
import { BrowserDecisionStore } from "../src/runtime/BrowserDecisionStore.js";
import { DesktopAgentManager } from "../src/desktop/electron/main/DesktopAgentManager.js";
import { DesktopConfigStore } from "../src/desktop/electron/main/DesktopConfigStore.js";
import { DesktopProjectService } from "../src/desktop/electron/main/DesktopProjectService.js";
import { DesktopStateStore } from "../src/desktop/electron/main/DesktopStateStore.js";
import { DesktopUserDataStore } from "../src/desktop/electron/main/DesktopUserDataStore.js";
import type { AgentHostEvent } from "../src/runtime/agentEvents.js";
import { buildSessionTimeline } from "../src/desktop/renderer/src/sessionTimeline.js";
import { removeTestRoot } from "./helpers/memoryOwnerCleanup.js";

async function until(condition: () => boolean, evidence: () => string): Promise<void> {
  const deadline = Date.now() + 12000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(evidence());
    await delay(15);
  }
}

for (const mode of ["text", "tool", "restart", "acp", "stale", "write-failure", "deleted"] as const) test(`Desktop 选择回到原会话，仅发送一次 (${mode})`, { timeout: 40000 }, async (t) => {
  const tools = mode === "tool" || mode === "restart";
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "biny-choice-desktop-")));
  const saved = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = path.join(root, "agent");
  const urls: string[] = [];
  const events: AgentHostEvent[] = [];
  let blocker: ServerResponse | undefined;
  let receivedPick = false;
  const request = mode === "text" ? "Show me three homepage designs" : "/compare fixture";
  let sawTool = false;
  let sawGuide = false;
  const plan = { title: "选择布局", options: [{ id: "a", title: "侧栏", detail: "便于切换" }, { id: "b", title: "标签", detail: "节省空间" }] };
  function reply(res: ServerResponse, text: string, tool = false) {
    const delta = tool ? { tool_calls: [{ index: 0, id: "choose", type: "function", function: { name: "PresentChoices", arguments: JSON.stringify(plan) } }] } : { content: text };
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end([ { delta, finish_reason: null }, { delta: {}, finish_reason: tool ? "tool_calls" : "stop" } ]
      .map(choice => "data: " + JSON.stringify({ choices: [{ index: 0, ...choice }] }) + "\n\n").join("") + "data: [DONE]\n\n");
  }
  const provider = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += String(chunk);
    const parsed = JSON.parse(body);
    const users = parsed.messages.filter((m: { role: string; content: unknown }) => m.role === "user" && !/<biny_(?:runtime|date)_context/u.test(JSON.stringify(m.content)));
    const input = JSON.stringify(users.at(-1)?.content);
    if (input?.includes("我选择「标签」")) { receivedPick = input.includes("保留快捷键"); return reply(res, "继续实施标签布局。"); }
    if (input?.includes("busy-marker")) { blocker = res; return; }
    if (!input?.includes(request)) return reply(res, "普通回复");
    sawGuide ||= body.includes("biny-choices");
    sawTool ||= parsed.tools?.some((t: { function: { name: string } }) => t.function.name === "PresentChoices") === true;
    if (parsed.messages.at(-1)?.role === "tool") return reply(res, "请选择布局。");
    return reply(res, "```biny-choices\n" + JSON.stringify(plan) + "\n```", tools);
  });
  let manager: DesktopAgentManager | undefined;
  try {
    await new Promise<void>(resolve => provider.listen(0, "127.0.0.1", resolve));
    const address = provider.address();
    assert.ok(address && typeof address !== "string");
    const config = new DesktopConfigStore(path.join(root, "config"), { persistent: true, get: async () => undefined, set: async () => {}, delete: async () => {} });
    await config.save(configSchema.parse({ ...defaultConfig, defaultModel: "fixture",
      providers: { fixture: mode === "acp" ? { type: "acp", acp: { command: process.execPath, args: [path.resolve("tests/fixtures/acp-agent.mjs")] } } : { type: "openai-compatible", baseUrl: `http://127.0.0.1:${address.port}/v1`, requiresApiKey: false, retry: { maxAttempts: 1 } } },
      models: { fixture: { provider: "fixture", model: mode === "acp" ? "default" : "fixture", contextWindow: 128000, capabilities: { tools, reasoning: false, streaming: true } } },
      agent: { ...defaultConfig.agent, toolExecutionMode: "direct" },
      chat: { ...defaultConfig.chat, defaultToolSelection: tools ? "all" : "none", defaultSkillSelection: "none" },
      context: { ...defaultConfig.context, memory: { ...defaultConfig.context.memory, useMemories: false, generateMemories: false } }
    }));
    const storage = new DesktopUserDataStore(path.join(root, "desktop"));
    await storage.initialize();
    const state = new DesktopStateStore(path.join(root, "state.json"));
    await state.load();
    const projects = new DesktopProjectService(state, storage, config);
    const project = await projects.createProject(root);
    const makeManager = () => new DesktopAgentManager(state, projects, config, (_project, update) => { if (update.event) events.push(update.event); }, async url => { urls.push(url); });
    manager = makeManager();
    const first = await manager.sendPrompt(project.id, undefined, request, []);
    const evidence = () => JSON.stringify(events.slice(-5).map(e => e.type === "run.failed" ? e : e.type));
    await until(() => urls.length === 1, evidence);
    if (mode === "acp") assert.match(await readFile(path.join(root, "requests.jsonl"), "utf8"), /biny-choices/);
    else assert.ok(sawGuide);
    assert.equal(sawTool, tools);
    const document = await manager.openSession(project.id, first.sessionId);
    assert.ok(buildSessionTimeline(document.events, []).some(turn => turn.browserDecisionRunId === first.runId));
    assert.equal(urls.length, 1);
    await manager.reopenBrowserDecision(project.id, first.sessionId, first.runId);
    const other = await manager.sendPrompt(project.id, undefined, "other-session", []);
    assert.notEqual(other.sessionId, first.sessionId);
    const url = urls[0]!;
    assert.match(await (await fetch(url)).text(), /节省空间/);
    if (tools) {
      await manager.sendPrompt(project.id, first.sessionId, "busy-marker", []);
      await until(() => Boolean(blocker), evidence);
    }
    await state.setSelectedSession(project.id, other.sessionId);
    const post = (target: string) => fetch(target, { method: "POST", headers: { origin: new URL(target).origin }, body: new URLSearchParams({ option: mode === "acp" ? "2" : "b", note: "保留快捷键" }) });
    if (mode === "deleted") {
      const deleted = await manager.deleteSessions([{ projectId: project.id, sessionId: first.sessionId }]);
      assert.deepEqual(deleted.failures, []);
      const db = new DatabaseSync(path.join(workspaceAgentDir(await realpath(await projects.dataRoot(project))), "runtime.sqlite"), { readOnly: true });
      try { assert.equal(new BrowserDecisionStore(db, first.sessionId).latest(), undefined); }
      finally { db.close(); }
      assert.equal((await post(url)).status, 409);
      assert.equal(receivedPick, false);
      return;
    }
    if (mode === "stale" || mode === "write-failure") {
      if (mode === "stale") {
        const replacement = await manager.editPrompt(project.id, first.sessionId, 0, "这是另一个问题", []);
        await until(() => events.some(e => e.type === "run.completed" && e.runId === replacement.runId), evidence);
      } else {
        const admit = AgentSession.prototype.admitUserMessage;
        t.mock.method(AgentSession.prototype, "admitUserMessage", async function(this: AgentSession, ...args: Parameters<typeof admit>) {
          if (args[0].includes("我选择「标签」")) throw new Error("test write failure");
          return await admit.apply(this, args);
        });
      }
      for (const target of urls) {
        const response = await post(target);
        const body = await response.text();
        assert.equal(response.status, 409);
        assert.match(body, mode === "stale" ? /分支/ : /未能确认选择已写入/);
      }
      const history = await manager.openSession(project.id, first.sessionId);
      assert.equal(history.events.some(e => e.type === "user_message" && e.content.includes("我选择「标签」")), false);
      return;
    }
    const results = await Promise.all([post(url), post(urls[1]!)]);
    for (const result of results) { const text = await result.text(); assert.equal(result.status, 200, text); assert.match(text, tools ? /已排队/ : /已发送/); }
    if (mode === "restart") {
      await manager.closeAll();
      manager = makeManager();
      await manager.prepareWorkspace(project.id);
    }
    if (blocker) { if (!blocker.destroyed) reply(blocker, "已结束"); blocker = undefined; }
    if (mode === "acp") receivedPick = true;
    await until(() => receivedPick && events.some(e => e.type === "assistant.completed" && e.content.includes("继续实施标签布局")), evidence);
    assert.equal(state.selectedSessionId(project.id), other.sessionId);
    const history = await manager.openSession(project.id, first.sessionId);
    assert.equal(history.events.filter(e => e.type === "user_message" && e.content.includes("我选择「标签」")).length, 1);
    assert.equal(events.some(e => e.sessionId === other.sessionId && e.type === "message.user" && e.content.includes("快捷键")), false);
  } finally {
    if (blocker) reply(blocker, "结束");
    await manager?.closeAll();
    provider.closeAllConnections();
    await new Promise<void>(resolve => provider.close(() => resolve()));
    if (saved === undefined) delete process.env.BINY_AGENT_DIR; else process.env.BINY_AGENT_DIR = saved;
    // 关闭运行时后仍可能有最后一笔写入落盘；删除目录允许短暂重试。
    await removeTestRoot(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
