import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createServer } from "node:http";
import { defaultConfig } from "../src/config/schema.js";
import { createFileConfigStore } from "../src/config/store.js";
import { DesktopAgentManager } from "../src/desktop/electron/main/DesktopAgentManager.js";
import { DesktopProjectService } from "../src/desktop/electron/main/DesktopProjectService.js";
import { DesktopStateStore } from "../src/desktop/electron/main/DesktopStateStore.js";
import { DesktopUserDataStore } from "../src/desktop/electron/main/DesktopUserDataStore.js";
import { createRemotePeerApi, type RemoteView } from "../src/remote/api.js";
import type { RuntimeHostClient } from "../src/runtime/host/client.js";
import { removeTestRoot } from "./helpers/memoryOwnerCleanup.js";
import { readSessionMessages } from "../src/session/inspection.js";
import type { TimelineTurn } from "../src/desktop/renderer/src/sessionTimeline.js";

test("Desktop pairing lets a phone pick its project Host and keeps working when Desktop changes project", { timeout: 15000 }, async t => {
  const provider = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "Scoped mobile reply" }, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise<void>(resolve => provider.listen(0, "127.0.0.1", resolve));
  t.after(async () => { provider.closeAllConnections(); await new Promise<void>(resolve => provider.close(() => resolve())); });
  const address = provider.address();
  assert.ok(address && typeof address !== "string");
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-remote-desktop-host-"));
  t.after(async () => { await removeTestRoot(root, { recursive: true, force: true }); });
  const state = new DesktopStateStore(path.join(root, "state.json"));
  const storage = new DesktopUserDataStore(path.join(root, "data"));
  const configStore = createFileConfigStore(root, { globalDir: path.join(root, "config") });
  configStore.supportsDetachedRuntimeHost = false;
  const config = structuredClone(defaultConfig);
  config.defaultModel = "local-test";
  config.providers = { local: { type: "openai-compatible", baseUrl: `http://127.0.0.1:${address.port}/v1`, requiresApiKey: false } };
  config.models = { "local-test": { ...defaultConfig.models["deepseek-v4-flash"]!, provider: "local", model: "local-test" } };
  config.context.memory.enabled = false;
  config.context.memory.generateMemories = false;
  config.context.memory.useMemories = false;
  config.context.identity.enabled = false;
  config.heartbeat.enabled = false;
  config.extensions.mcp = {};
  config.chat.defaultToolSelection = "none";
  config.chat.defaultSkillSelection = "none";
  config.chat.skillExtraction.enabled = false;
  config.thinking.enabled = false;
  await configStore.save(config);
  await state.load();
  await storage.initialize();
  const projects = new DesktopProjectService(state, storage, configStore);
  const agents = new DesktopAgentManager(state, projects, configStore, () => undefined);
  let attachedEntry: { workspaceRoot: string; client: RuntimeHostClient } | undefined;
  let peer: ReturnType<typeof createRemotePeerApi> | undefined;
  try {
    const first = await projects.createEmptyProject(path.join(root, "first"));
    const second = await projects.createEmptyProject(path.join(root, "second"));
    const pushed: Array<{ t: string; sessionId?: string; turn?: TimelineTurn }> = [];
    peer = createRemotePeerApi({
      list: () => projects.remoteWorkspaces(),
      attach: async projectId => (attachedEntry = await agents.attachRemoteClient(projectId)),
      pinSession: async (projectId, sessionId, pinned) => { await agents.pinSession(projectId, sessionId, pinned); },
      deleteSession: async (projectId, sessionId) => {
        const result = await agents.deleteSessions([{ projectId, sessionId }]);
        if (result.failures.length > 0) throw new Error(result.failures[0]!.error);
      }
    }, value => { pushed.push(value as { t: string }); });
    await peer.handle({ id: crypto.randomUUID(), method: "identify", device: { id: crypto.randomUUID(), name: "Test phone" } });
    const listed = await peer.handle({ id: crypto.randomUUID(), method: "projects" }) as { items: Array<{ id: string; name: string }> };
    assert.deepEqual(listed.items.map(item => item.id).sort(), [first.id, second.id].sort());
    const created = await peer.handle({ id: crypto.randomUUID(), method: "create", projectId: first.id }) as RemoteView;
    assert.equal(attachedEntry!.workspaceRoot, await projects.dataRoot(first));
    const sent = await peer.handle({ id: crypto.randomUUID(), method: "send", sessionId: created.sessionId, text: "Persist this mobile conversation" }) as { accepted: boolean };
    assert.equal(sent.accepted, true);
    const deadline = Date.now() + 5000;
    // 运行仍在追加会话文件时，读取可能因文件持续变化放弃本次读取；轮询把它当作尚未就绪。
    const persisted = async (): Promise<boolean> => {
      try {
        return (await readSessionMessages(attachedEntry!.workspaceRoot, created.sessionId, { offset: 0, limit: 20, full: true })).messages.some(message => message.content.includes("Scoped mobile reply"));
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("Session changed repeatedly while reading")) return false;
        throw error;
      }
    };
    while (!(await persisted())) {
      assert.ok(Date.now() < deadline, "Mobile message was not persisted by the Desktop Host");
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const liveTurn = await (async () => {
      const turnDeadline = Date.now() + 5000;
      for (;;) {
        const found = pushed.findLast(value => value.t === "turn" && value.sessionId === created.sessionId && value.turn?.assistant.includes("Scoped mobile reply"));
        if (found) return found.turn!;
        assert.ok(Date.now() < turnDeadline, "the running turn was not pushed to the phone");
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    })();
    assert.equal(liveTurn.user, "Persist this mobile conversation");
    const completedDeadline = Date.now() + 5000;
    while (!pushed.some(value => value.t === "update" && (value as { event?: string }).event === "run.completed")) {
      assert.ok(Date.now() < completedDeadline, "the run did not complete");
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const timeline = await peer.handle({ id: crypto.randomUUID(), method: "timeline", sessionId: created.sessionId }) as { turns: TimelineTurn[]; total: number };
    assert.equal(timeline.total, 1);
    assert.equal(timeline.turns[0]!.user, "Persist this mobile conversation");
    assert.match(timeline.turns[0]!.assistant, /Scoped mobile reply/u);
    assert.equal(timeline.turns[0]!.status, "completed");
    for (const turn of [liveTurn, ...timeline.turns]) {
      for (const key of ["id", "user", "assistant", "reasoning", "status"] as const) assert.equal(typeof turn[key], "string", `turn.${key}`);
      assert.ok(Array.isArray(turn.tools) && Array.isArray(turn.steps));
      for (const step of turn.steps) {
        assert.equal(typeof step.id, "string");
        assert.ok(["reasoning", "assistant", "tool", "user"].includes(step.kind), step.kind);
        if (step.kind === "reasoning" || step.kind === "assistant") assert.equal(typeof step.content, "string");
      }
    }
    await assert.rejects(peer.handle({ id: crypto.randomUUID(), method: "timeline", sessionId: "other-session" }), /selection changed/u);

    type Recent = { items: Array<{ id: string; projectId: string; projectName: string; updatedAt: string; pinned: boolean }> };
    const recent = await peer.handle({ id: crypto.randomUUID(), method: "recent" }) as Recent;
    const row = recent.items.find(item => item.id === created.sessionId);
    assert.deepEqual(row && { projectId: row.projectId, projectName: row.projectName, pinned: row.pinned }, { projectId: first.id, projectName: first.name, pinned: false });
    assert.ok(!Number.isNaN(Date.parse(row!.updatedAt)));
    assert.deepEqual((await peer.handle({ id: crypto.randomUUID(), method: "recent", pinned: true }) as Recent).items, []);
    await peer.handle({ id: crypto.randomUUID(), method: "pin", projectId: first.id, sessionId: created.sessionId, pinned: true });
    assert.deepEqual((await peer.handle({ id: crypto.randomUUID(), method: "recent", pinned: true }) as Recent).items.map(item => item.id), [created.sessionId]);
    const local0 = await agents.openSession(first.id, created.sessionId);
    assert.equal(local0.session.id, created.sessionId);
    await assert.rejects(peer.handle({ id: crypto.randomUUID(), method: "pin", projectId: "missing", sessionId: created.sessionId, pinned: false }), /Unknown project/u);

    const models = await peer.handle({ id: crypto.randomUUID(), method: "models", projectId: first.id }) as { items: Array<{ alias: string; provider: string }> };
    assert.ok(models.items.some(item => item.alias === "local-test" && item.provider === "local"));
    const switched = await peer.handle({ id: crypto.randomUUID(), method: "model", sessionId: created.sessionId, alias: "local-test" }) as { modelAlias: string };
    assert.equal(switched.modelAlias, "local-test");
    await assert.rejects(peer.handle({ id: crypto.randomUUID(), method: "model", sessionId: "other-session", alias: "local-test" }), /selection changed/u);
    assert.deepEqual(await peer.handle({ id: crypto.randomUUID(), method: "running" }), { items: [] }, "a completed run is not listed as running");

    const extra = await peer.handle({ id: crypto.randomUUID(), method: "create", projectId: first.id }) as RemoteView;
    await peer.handle({ id: crypto.randomUUID(), method: "send", sessionId: extra.sessionId, text: "Throwaway mobile session" });
    const extraDeadline = Date.now() + 5000;
    while (!pushed.some(value => value.t === "update" && (value as { view?: RemoteView }).view?.sessionId === extra.sessionId && (value as { event?: string }).event === "run.completed")) {
      assert.ok(Date.now() < extraDeadline, "the throwaway run did not complete");
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok((await peer.handle({ id: crypto.randomUUID(), method: "recent" }) as Recent).items.some(item => item.id === extra.sessionId));
    await peer.handle({ id: crypto.randomUUID(), method: "delete", projectId: first.id, sessionId: extra.sessionId });
    assert.ok(!(await peer.handle({ id: crypto.randomUUID(), method: "recent" }) as Recent).items.some(item => item.id === extra.sessionId));
    await assert.rejects(peer.handle({ id: crypto.randomUUID(), method: "timeline", sessionId: extra.sessionId }), /selection changed/u);

    await agents.startDraft(second.id);
    const opened = await peer.handle({ id: crypto.randomUUID(), method: "open", projectId: first.id, sessionId: created.sessionId }) as RemoteView;
    assert.equal(opened.sessionId, created.sessionId);
    const foreign = await peer.handle({ id: crypto.randomUUID(), method: "sessions", projectId: second.id }) as { items: Array<{ id: string }> };
    assert.ok(!foreign.items.some(item => item.id === created.sessionId), "session catalog stays scoped to the requested project");
    const local = await agents.openSession(first.id, created.sessionId);
    assert.equal(local.session.id, created.sessionId, "Desktop reads the session created through the mobile protocol");
    const remote = await attachedEntry!.client.ensureSession({ sessionId: created.sessionId, focus: false });
    assert.equal(remote.snapshot.info.workspaceRoot, first.path);
    await peer.close(); peer = undefined;
    const remaining = await agents.openSession(first.id, created.sessionId);
    assert.equal(remaining.session.id, created.sessionId, "closing mobile access leaves the local Host session usable");
  } finally {
    await peer?.close();
    await agents.closeAll();
  }
});
