import assert from "node:assert/strict";
import { mkdtemp, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { saveConfig } from "../src/config/loader.js";
import { defaultConfig } from "../src/config/schema.js";
import { createFileConfigStore } from "../src/config/store.js";
import { createRuntimeHostFactory } from "../src/runtime/host/runtimeFactory.js";
import type { RuntimeHostServer } from "../src/runtime/host/server.js";
import { createInteractiveAgentHost } from "../src/runtime/InteractiveAgentRuntime.js";
import type { ProjectServices } from "../src/runtime/ProjectServices.js";
import { RuntimeEventAuthority } from "../src/runtime/RuntimeAuthority.js";
import { connectRuntimeHost, startRuntimeHost, type RuntimeHostClient } from "../src/runtime/RuntimeHost.js";
import { SessionRecorder } from "../src/session/recorder.js";
import { readyHostClient } from "./helpers/readyHostClient.js";
import { removeTestRoot } from "./helpers/memoryOwnerCleanup.js";

interface Fixture {
  root: string;
  server: RuntimeHostServer;
  client: RuntimeHostClient;
  services: ProjectServices;
  opens(): number;
}

async function fixture(t: TestContext, run: (f: Fixture) => Promise<void>, heartbeat = false): Promise<void> {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "biny-project-services-")));
  const previousAgentDir = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = path.join(root, "agent");
  const configDir = path.join(root, "config");
  const config = structuredClone(defaultConfig);
  config.heartbeat.enabled = heartbeat;
  config.context.memory.enabled = false;
  config.defaultModel = "local-test";
  config.providers = { local: { type: "ollama", baseUrl: "http://127.0.0.1:1/v1", requiresApiKey: false } };
  config.models = { "local-test": { ...defaultConfig.models["deepseek-v4-flash"]!, provider: "local", model: "local-test" } };
  await saveConfig(root, config, { globalDir: configDir });
  const configStore = createFileConfigStore(root, { globalDir: configDir });
  const open = t.mock.method(RuntimeEventAuthority, "open");
  const createRuntime = createRuntimeHostFactory(root, () => ({ configStore }));
  let server: RuntimeHostServer | undefined;
  let client: RuntimeHostClient | undefined;
  try {
    server = await startRuntimeHost(root, async resourceRegistry => await createInteractiveAgentHost(root, { configStore, resourceRegistry }), { createRuntime, configDir }) as RuntimeHostServer;
    client = await readyHostClient(await connectRuntimeHost(root, { clientId: "desktop", surface: "desktop", configDir }));
    assert.ok(client);
    const services = (server as unknown as { execution: { services: ProjectServices } }).execution.services;
    await run({ root, server, client, services, opens: () => open.mock.callCount() });
  } finally {
    await client?.close();
    await server?.close();
    open.mock.restore();
    if (previousAgentDir === undefined) delete process.env.BINY_AGENT_DIR; else process.env.BINY_AGENT_DIR = previousAgentDir;
    await removeTestRoot(root, { recursive: true, force: true });
  }
}

const primaryOf = async (client: RuntimeHostClient): Promise<string> =>
  (await client.listRuntimeSessions()).find(session => session.primary)!.sessionId;

test("one Host opens project storage once and keeps it open while sessions come and go", { timeout: 30_000 }, async t => {
  await fixture(t, async ({ client, services, opens }) => {
    const [second, third] = [await client.ensureSession({ writeIntent: true, focus: false }), await client.ensureSession({ writeIntent: true, focus: false })];
    assert.equal(opens(), 1, "opening a session must not reopen or rescan the project database");
    await client.closeSession(second.sessionId);
    await client.closeSession(third.sessionId);
    services.taskRuns.create({ taskRunId: "after-close", sessionId: second.sessionId, task: { prompt: "still writable" } });
    assert.equal((await client.taskGet("after-close") as { taskRunId: string }).taskRunId, "after-close");
    assert.equal(opens(), 1);
  });
});

test("the default session can be closed and project work stays available", { timeout: 30_000 }, async t => {
  await fixture(t, async ({ client, services, opens }) => {
    const first = await primaryOf(client);
    const task = services.taskRuns.create({ sessionId: first, task: { prompt: "belongs to the closed session" } });
    await client.focusSession(first);
    await client.closeSession(first);
    const sessions = await client.listRuntimeSessions();
    const next = sessions.find(session => session.primary);
    assert.ok(next);
    assert.notEqual(next.sessionId, first);
    assert.ok(!sessions.some(session => session.sessionId === first), "the closed session must not stay loaded");
    assert.equal(client.getSnapshot().info.sessionId, next.sessionId, "the client follows the new default session");
    assert.equal((await client.taskGet(task.taskRunId) as { taskRunId: string }).taskRunId, task.taskRunId);
    assert.equal((await client.heartbeatStatus() as { enabled: boolean }).enabled, true, "the heartbeat outlives the session that ran it");
    assert.equal(opens(), 1);

    // 关掉的会话还能再打开，历史和任务都在。
    await client.ensureSession({ sessionId: first, focus: false });
    assert.equal((await client.taskGet(task.taskRunId) as { sessionId?: string }).sessionId, first);
  }, true);
});

test("a session file written while the Host runs is projected when that session loads", { timeout: 30_000 }, async t => {
  await fixture(t, async ({ root, client, services, opens }) => {
    const recorder = new SessionRecorder(root, "late-session");
    recorder.record({ type: "user_message", messageId: "late-message", content: "written after the Host started" });
    await recorder.close();
    const projected = () => services.runtimeAuthority.databaseHandle()
      .prepare("SELECT COUNT(*) AS count FROM runtime_backfills WHERE session_id = ?").get("late-session") as { count: number };
    assert.equal(projected().count, 0);
    await client.ensureSession({ sessionId: "late-session", focus: false });
    assert.equal(projected().count, 1);
    assert.equal(opens(), 1);
  });
});
