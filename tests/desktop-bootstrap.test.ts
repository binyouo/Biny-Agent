import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { defaultConfig } from "../src/config/schema.js";
import { createFileConfigStore } from "../src/config/store.js";
import { DesktopAgentManager } from "../src/desktop/electron/main/DesktopAgentManager.js";
import { DesktopProjectService } from "../src/desktop/electron/main/DesktopProjectService.js";
import { DesktopStateStore } from "../src/desktop/electron/main/DesktopStateStore.js";
import { DesktopUserDataStore } from "../src/desktop/electron/main/DesktopUserDataStore.js";
import { SessionRecorder } from "../src/session/recorder.js";
import { readSessionEvents } from "../src/session/events.js";
import { ensureAgentDirs, sessionFilePath } from "../src/session/store.js";

test("unchanged startup inspections and send receipts reuse persisted desktop state", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-state-noop-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, "state.json");
  const state = new DesktopStateStore(file);
  await state.upsertProject({ id: "p", name: "P", path: root, missing: false, dirty: false, pinned: false, addedAt: "now", lastOpenedAt: "now" });
  await state.setSelectedSession("p", "old");
  const before = await stat(file, { bigint: true });
  await state.refreshProjectInspection("p", async project => project, false);
  await state.setSelectedSession("p", "old");
  const after = await stat(file, { bigint: true });
  assert.deepEqual([after.ino, after.mtimeNs], [before.ino, before.mtimeNs]);

  // 先前写入失败时，内存里的相同值仍需要落盘。
  await mkdir(file + ".tmp");
  await assert.rejects(state.setSelectedSession("p", "new"), { code: "EISDIR" });
  await rm(file + ".tmp", { recursive: true });
  await state.setSelectedSession("p", "new");
  const reopened = new DesktopStateStore(file);
  await reopened.load();
  assert.equal(reopened.selectedSessionId("p"), "new");
});

test("首屏从配置返回实际模型与思考档位；缺少凭据仍可浏览历史", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-bootstrap-"));
  const state = new DesktopStateStore(path.join(root, "state.json"));
  const storage = new DesktopUserDataStore(path.join(root, "data"));
  const configStore = createFileConfigStore(path.join(root, "config"), { globalDir: path.join(root, "config") });
  configStore.supportsDetachedRuntimeHost = false;
  const projects = new DesktopProjectService(state, storage, configStore);
  let manager: DesktopAgentManager | undefined;
  try {
    await state.load();
    await storage.initialize();
    const config = {
      ...defaultConfig,
      defaultModel: "selected",
      providers: { local: { type: "ollama" as const, baseUrl: "http://127.0.0.1:1" } },
      models: {
        first: { provider: "local", model: "first", contextWindow: 32_000 },
        selected: { provider: "local", model: "selected", contextWindow: 128_000 }
      },
      thinking: { enabled: false, effort: "high" as const }
    };
    await configStore.save(config);
    const project = await projects.createProject(root);
    const dataRoot = await projects.dataRoot(project);
    await ensureAgentDirs(dataRoot);
    const recorder = new SessionRecorder(dataRoot, "persisted-history");
    recorder.record({ type: "user_message", content: "保留的历史请求" });
    await recorder.close();
    const before = await readSessionEvents(sessionFilePath(dataRoot, recorder.sessionId));
    manager = new DesktopAgentManager(state, projects, configStore, () => undefined);
    assert.equal((await manager.workspaceSnapshot(project.id)).runtime, undefined);

    const ready = await manager.prepareWorkspace(project.id);
    assert.equal(ready.runtimeError, undefined);
    assert.equal(ready.pickerModels[0]?.alias, "selected");
    assert.equal(ready.pickerModels[0]?.defaultThinking, "off");
    assert.equal(ready.models.find((model) => model.alias === "selected")?.contextWindow, 128_000);
    assert.ok(ready.sessions.some((session) => session.id === recorder.sessionId));
    assert.deepEqual(await readSessionEvents(sessionFilePath(dataRoot, recorder.sessionId)), before, "首屏准备不得恢复或改写旧回合");
    const warmed = await manager.retryRuntime(project.id);
    assert.ok(warmed.workspace.runtime, "首屏预热为当前项目启动 Host，不等待第一条消息");
    assert.equal(warmed.workspace.runtimeError, undefined);

    await manager.closeAll();
    await configStore.save({
      ...config,
      providers: { local: { type: "openai-compatible", baseUrl: "https://missing-credentials.invalid/v1" } }
    });
    manager = new DesktopAgentManager(state, projects, configStore, () => undefined);
    const failed = await manager.retryRuntime(project.id);
    assert.equal(failed.workspace.runtime, undefined);
    assert.equal(failed.workspace.requiresModelConfiguration, true);
    assert.ok(failed.workspace.runtimeError, "后台启动失败不能隐藏，历史和模型设置仍可读取");
    assert.ok(failed.workspace.sessions.some((session) => session.id === recorder.sessionId));
    assert.deepEqual(await readSessionEvents(sessionFilePath(dataRoot, recorder.sessionId)), before);
  } finally {
    await manager?.closeAll();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("启动已刷新项目后，侧栏读取不重复启动 Git 检查或其他项目 Runtime", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-sidebar-bootstrap-"));
  const otherRoot = await mkdtemp(path.join(os.tmpdir(), "biny-sidebar-other-"));
  const state = new DesktopStateStore(path.join(root, "state.json"));
  const storage = new DesktopUserDataStore(path.join(root, "data"));
  const configStore = createFileConfigStore(path.join(root, "config"), { globalDir: path.join(root, "config") });
  const projects = new DesktopProjectService(state, storage, configStore);
  const manager = new DesktopAgentManager(state, projects, configStore, () => undefined);
  try {
    await state.load(); await storage.initialize();
    const project = await projects.createProject(root);
    const other = await projects.createProject(otherRoot);
    const recorder = new SessionRecorder(await projects.dataRoot(other), "sidebar-history");
    recorder.record({ type: "user_message", content: "历史" }); await recorder.close();
    await projects.refreshAllProjects();
    const workspace = await manager.workspaceSnapshot(project.id);
    projects.inspectProject = async () => { throw new Error("侧栏不应重复运行 Git 状态检查"); };
    const sessions = await manager.sidebarSessions(workspace);
    assert.ok(sessions.some((session) => session.id === recorder.sessionId && session.projectId === other.id));
    assert.equal(manager.hasRunningTasks(), false);
  } finally {
    await manager.closeAll();
    await rm(root, { recursive: true, force: true }); await rm(otherRoot, { recursive: true, force: true });
  }
});
