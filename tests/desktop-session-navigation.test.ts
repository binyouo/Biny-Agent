import { RuntimeEventAuthority } from "../src/runtime/RuntimeAuthority.js";
import { DurableTaskRunStore } from "../src/runtime/TaskRunStore.js";
import { workerSessionId } from "../src/runtime/WorkerSession.js";
import { projectSessionsDir } from "../src/config/paths.js";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { stat, mkdtemp, rm, readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { defaultConfig } from "../src/config/schema.js";
import { createFileConfigStore } from "../src/config/store.js";
import { DesktopAgentManager } from "../src/desktop/electron/main/DesktopAgentManager.js";
import { DesktopProjectService } from "../src/desktop/electron/main/DesktopProjectService.js";
import { DesktopStateStore } from "../src/desktop/electron/main/DesktopStateStore.js";
import { DesktopUserDataStore } from "../src/desktop/electron/main/DesktopUserDataStore.js";
import { createInteractiveAgentHost } from "../src/runtime/InteractiveAgentRuntime.js";
import { startRuntimeHost } from "../src/runtime/RuntimeHost.js";
import { SessionRecorder } from "../src/session/recorder.js";
import { forkSession } from "../src/session/fork.js";
import { readSessionEvents } from "../src/session/events.js";
import { messageReactions } from "../src/session/reactions.js";
import { writePersonalMainPointer } from "../src/runtime/personalMain.js";
import { sessionFilePath } from "../src/session/store.js";
import { readDesktopSession } from "../src/desktop/renderer/src/app/desktopApi.js";
import type { DesktopWorkspaceSnapshot } from "../src/desktop/protocol.js";
import { mergeProjectSessionPage, replaceProjectSessionRoots } from "../src/desktop/renderer/src/app/desktopState.js";

async function fixture(context: TestContext) {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-session-navigation-"));
  const configDir = path.join(root, "config");
  const configStore = createFileConfigStore(root, { globalDir: configDir });
  configStore.supportsDetachedRuntimeHost = false;
  await configStore.save({ ...structuredClone(defaultConfig), defaultModel: "local-test",
    providers: { local: { type: "ollama", baseUrl: "http://127.0.0.1:1/v1", requiresApiKey: false } },
    models: { "local-test": { ...defaultConfig.models["deepseek-v4-flash"]!, provider: "local", model: "local-test" } }
  });
  const state = new DesktopStateStore(path.join(root, "state.json"));
  const storage = new DesktopUserDataStore(path.join(root, "data"));
  await state.load();
  await storage.initialize();
  const projects = new DesktopProjectService(state, storage, configStore);
  const project = await projects.createEmptyProject(path.join(root, "workspace"));
  const dataRoot = await projects.dataRoot(project);
  const manager = new DesktopAgentManager(state, projects, configStore, () => undefined);
  context.after(async () => {
    await manager.closeAll();
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return { root, project, projects, dataRoot, configDir, configStore, manager };
}

test("Desktop isolated drafts use a worktree and ordinary new drafts return to the project", { timeout: 20_000 }, async context => {
  const { project, manager } = await fixture(context);
  const git = async (args: string[]) => promisify(execFile)("git", args, { cwd: project.path });
  await git(["init", "--quiet", "-b", "main"]);
  await git(["-c", "user.name=Biny Tests", "-c", "user.email=biny-tests@example.invalid", "commit", "--allow-empty", "--quiet", "-m", "initial"]);
  const isolated = await manager.startDraft(project.id, "worktree");
  const worktrees = (await manager.runtimeProjection(project.id)).worktrees;
  assert.equal(worktrees.length, 1);
  assert.notEqual(isolated.runtime?.info.workspaceRoot, project.path);
  const repeated = await manager.startDraft(project.id, "worktree");
  assert.equal((await manager.runtimeProjection(project.id)).worktrees.length, 1, "reuse an unsubmitted draft");
  assert.equal(repeated.runtime?.info.sessionId, isolated.runtime?.info.sessionId);
  const shared = await manager.startDraft(project.id);
  assert.deepEqual(Object.keys(shared.sessionRuntimes ?? {}), Object.keys(repeated.sessionRuntimes ?? {}),
    "a blank shared draft waits for a send before provisioning its own runtime");
  assert.equal((await manager.runtimeProjection(project.id)).worktrees.length, 1, "a shared draft must not remove the isolated checkout");
});

test("复制并打开父会话后保留子树展开能力", { timeout: 10_000 }, async (context) => {
  const { project, dataRoot, manager } = await fixture(context);
  const recorder = new SessionRecorder(dataRoot, "tree-root");
  recorder.record({ type: "user_message", content: "保留会话树" });
  await recorder.close();
  const copied = await manager.duplicateSession(project.id, recorder.sessionId);
  const childId = copied.selectedSessionId!;
  const page = await manager.listSessionTreePage(project.id, { parentSessionId: recorder.sessionId, includeArchived: true });
  let sidebar = mergeProjectSessionPage(copied.sessionPage!.sessions, project.id, page.sessions);
  const document = await manager.openSession(project.id, recorder.sessionId);
  sidebar = mergeProjectSessionPage(sidebar, project.id, [document.session]);
  assert.equal(sidebar.find((session) => session.id === recorder.sessionId)?.hasChildren, true,
    "opening history must not remove the parent arrow or its loaded subtree");
  assert.equal(sidebar.find((session) => session.id === childId)?.parentSessionId, recorder.sessionId);
});

test("复制已加载的子会话后刷新其子树能力，删除仍清理旧节点", { timeout: 10_000 }, async (context) => {
  const { project, dataRoot, manager } = await fixture(context);
  const recorder = new SessionRecorder(dataRoot, "nested-root");
  recorder.record({ type: "user_message", content: "多层会话分支" });
  await recorder.close();
  const first = await manager.duplicateSession(project.id, recorder.sessionId);
  const childId = first.selectedSessionId!;
  const children = await manager.listSessionTreePage(project.id, { parentSessionId: recorder.sessionId, includeArchived: true });
  let sidebar = mergeProjectSessionPage(first.sessionPage!.sessions, project.id, children.sessions);
  assert.equal(sidebar.find((session) => session.id === childId)?.hasChildren, false);
  const second = await manager.duplicateSession(project.id, childId);
  sidebar = replaceProjectSessionRoots(sidebar, project.id, second.sessionPage!.sessions, second.sessions);
  assert.equal(sidebar.find((session) => session.id === childId)?.hasChildren, true,
    "a loaded child must acquire an arrow when it becomes a parent");
  const grandchildren = await manager.listSessionTreePage(project.id, { parentSessionId: childId, includeArchived: true });
  sidebar = mergeProjectSessionPage(sidebar, project.id, grandchildren.sessions);
  assert.equal(sidebar.find((session) => session.id === second.selectedSessionId)?.parentSessionId, childId);
  const document = await manager.openSession(project.id, childId);
  sidebar = mergeProjectSessionPage(sidebar, project.id, [document.session]);
  assert.equal(sidebar.find((session) => session.id === childId)?.hasChildren, true);
  assert.equal((await manager.deleteSessions([{ projectId: project.id, sessionId: second.selectedSessionId! }])).failures.length, 0);
  const deleted = await manager.workspaceSnapshot(project.id, false);
  sidebar = replaceProjectSessionRoots(sidebar, project.id, deleted.sessionPage!.sessions, deleted.sessions);
  assert.equal(sidebar.some((session) => session.id === second.selectedSessionId), false);
  assert.equal(sidebar.find((session) => session.id === childId)?.hasChildren, false);
});

test("项目导航只检查目录存在，不重复执行 Git；显式刷新仍检查 Git", { timeout: 10_000 }, async (context) => {
  const { project, projects, manager } = await fixture(context);
  const inspect = projects.inspectProject.bind(projects);
  projects.inspectProject = async (current, refreshGit) => {
    assert.equal(refreshGit, false, "navigation must not wait for Git status");
    return await inspect(current, refreshGit);
  };
  const snapshot = await manager.workspaceSnapshot(project.id, false);
  assert.equal(snapshot.project.missing, false);
  projects.inspectProject = async (current, refreshGit) => {
    assert.equal(refreshGit, true, "explicit refresh must inspect Git");
    return await inspect(current, refreshGit);
  };
  assert.equal((await manager.workspaceSnapshot(project.id, true)).project.missing, false);
  projects.inspectProject = inspect;
  await rm(project.path, { recursive: true });
  assert.equal((await manager.workspaceSnapshot(project.id, false)).project.missing, true);
});

test("执行者初始化被阻塞时，历史读取仍能独立完成", { timeout: 10_000 }, async (context) => {
  const { project, dataRoot, configStore, manager } = await fixture(context);
  const recorder = new SessionRecorder(dataRoot, "startup-history");
  recorder.record({ type: "user_message", content: "初始化期间仍可浏览" });
  await recorder.close();
  let enterInitialization!: () => void;
  let releaseInitialization!: () => void;
  const entered = new Promise<void>((resolve) => { enterInitialization = resolve; });
  const gate = new Promise<void>((resolve) => { releaseInitialization = resolve; });
  configStore.load = async () => {
    enterInitialization();
    await gate;
    throw new Error("model configuration deliberately unavailable");
  };
  const submission = manager.sendPrompt(project.id, undefined, "不调用模型", []).catch((error: unknown) => error);
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await entered;
    const document = await Promise.race([
      manager.openSession(project.id, recorder.sessionId),
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error("history waited for blocked executor initialization")), 1_500);
      })
    ]);
    assert.equal(document.session.id, recorder.sessionId);
    assert.equal(document.runtimeError, undefined);
    assert.equal(document.events[0]?.type, "user_message");
  } finally {
    clearTimeout(timeout);
    releaseInitialization();
    assert.ok(await submission instanceof Error);
  }
});

test("轻量项目检查保留已有分支和脏状态", { timeout: 10_000 }, async (context) => {
  const { project, projects } = await fixture(context);
  const current = { ...project, branch: "saved-branch", dirty: true };
  const inspected = await projects.inspectProject(current, false);
  assert.equal(inspected.branch, "saved-branch");
  assert.equal(inspected.dirty, true);
  assert.equal(inspected.missing, false);
});

test("会话分页只检查目录，不重复刷新 Git，目录消失仍返回空页", { timeout: 10_000 }, async (context) => {
  const { project, projects, manager, dataRoot } = await fixture(context);
  for (const id of ["paging-one", "paging-two"]) {
    const recorder = new SessionRecorder(dataRoot, id);
    recorder.record({ type: "user_message", content: id });
    await recorder.close();
  }
  const inspect = projects.inspectProject.bind(projects);
  const inspection = context.mock.method(projects, "inspectProject", async (current, refreshGit) => {
    assert.equal(refreshGit, false, "session paging must not refresh unused Git facts");
    return await inspect(current, refreshGit);
  });
  const first = await manager.listSessionTreePage(project.id, { limit: 1, includeArchived: true });
  assert.equal(first.sessions.length, 1);
  assert.ok(first.nextCursor);
  const next = await manager.listSessionTreePage(project.id, { limit: 1, includeArchived: true, cursor: first.nextCursor });
  assert.equal(next.sessions.length, 1);
  assert.notEqual(next.sessions[0]?.id, first.sessions[0]?.id);
  assert.equal(next.revision, first.revision);
  assert.equal(next.revisionChanged, false);
  assert.equal(inspection.mock.callCount(), 2);
  await rm(project.path, { recursive: true });
  const missing = await manager.listSessionTreePage(project.id, { parentSessionId: "paging-one" });
  assert.deepEqual(missing, { projectId: project.id, parentSessionId: "paging-one", revision: "sha256:empty",
    sessions: [], supplementalSessions: undefined, nextCursor: undefined, revisionChanged: false });
  assert.equal(inspection.mock.callCount(), 3);
  await assert.rejects(stat(project.path), { code: "ENOENT" });
});

test("已有 Host 时浏览冷历史不装配目标 Session Runtime，也不改写历史", { timeout: 10_000 }, async (context) => {
  const { project, projects, dataRoot, configDir, configStore, manager } = await fixture(context);
  const recorder = new SessionRecorder(dataRoot, "cold-history");
  recorder.record({ type: "user_message", content: "历史问题" });
  recorder.record({ type: "assistant_message", content: "历史回答" });
  await recorder.close();
  const before = await readSessionEvents(sessionFilePath(dataRoot, recorder.sessionId));
  const server = await startRuntimeHost(dataRoot, async () => await createInteractiveAgentHost(project.path, {
    configStore, persistenceRoot: dataRoot
  }), {
    configDir,
    createRuntime: async () => { throw new Error("history navigation must not initialize a session runtime"); }
  });
  try {
    await manager.prepareWorkspace(project.id);
    const open = projects.openSession.bind(projects);
    let historyReads = 0;
    projects.openSession = async (...args) => { historyReads += 1; return await open(...args); };
    const document = await manager.openSession(project.id, recorder.sessionId);
    assert.equal(document.runtimeError, undefined);
    assert.equal(document.runtimeSnapshot, undefined);
    assert.deepEqual(document.events, before);
    assert.equal(historyReads, 1, "cold history must only be read once");
    assert.deepEqual(await readSessionEvents(sessionFilePath(dataRoot, recorder.sessionId)), before);
  } finally {
    await manager.closeAll();
    await server.close();
  }
});

test("跨目录正文加载不等待项目快照，成功后返回同一目标的完整数据", { timeout: 10_000 }, async (context) => {
  const { project, dataRoot, manager } = await fixture(context);
  const recorder = new SessionRecorder(dataRoot, "parallel-history");
  recorder.record({ type: "user_message", content: "目标项目的历史" });
  await recorder.close();
  let releaseWorkspace!: (snapshot: DesktopWorkspaceSnapshot) => void;
  const workspace = new Promise<DesktopWorkspaceSnapshot>((resolve) => { releaseWorkspace = resolve; });
  let historyRequested = false;
  const pending = readDesktopSession({ openSession: (projectId, sessionId) => {
    historyRequested = true;
    assert.equal(projectId, project.id);
    assert.equal(sessionId, recorder.sessionId);
    return manager.openSession(projectId, sessionId);
  } }, project.id, recorder.sessionId, workspace);
  try {
    assert.equal(historyRequested, true, "history request must start while workspace is still loading");
    releaseWorkspace(await manager.workspaceSnapshot(project.id));
    const result = await pending;
    assert.equal(result.document.session.id, recorder.sessionId);
    assert.equal(result.workspace?.project.id, project.id);
  } finally {
    releaseWorkspace(await manager.workspaceSnapshot(project.id));
    await pending.catch(() => undefined);
  }
});

test("子代理收件事实不占用可编辑用户消息的序号", { timeout: 10_000 }, async (context) => {
  const { project, projects, dataRoot } = await fixture(context);
  const recorder = new SessionRecorder(dataRoot, "with-child-notice");
  recorder.record({ type: "user_message", messageId: "human-one", content: "inspect" });
  recorder.record({ type: "user_message", messageId: "child-receipt", content: "child evidence", metadata: { source: "subagent" } });
  recorder.record({ type: "user_message", messageId: "human-two", content: "next human request" });
  await recorder.close();
  assert.equal(await projects.sessionUserMessageIdAtIndex(project, recorder.sessionId, 1), "human-two");
  const { sessionId: fork } = await forkSession(dataRoot, recorder.sessionId, { upToEvent: 2 });
  const events = await readSessionEvents(sessionFilePath(dataRoot, fork));
  assert.ok(events.some((event) => event.type === "user_message" && event.content === "child evidence"));
  assert.ok(events.every((event) => event.type !== "user_message" || event.content !== "next human request"));
});

test("冷子代理详情只读取归属明确的记录，不启动 Runtime", { timeout: 10_000 }, async (context) => {
  const { project, manager, dataRoot } = await fixture(context);
  const authority = await RuntimeEventAuthority.open(dataRoot);
  const tasks = await DurableTaskRunStore.open(dataRoot, authority);
  tasks.create({ taskRunId: "cold-child", sessionId: "parent", task: { prompt: "inspect", communication: true } });
  const attempt = tasks.createAttempt("cold-child"); tasks.transition("cold-child", "queued");
  tasks.transition("cold-child", "running", { attemptId: attempt.attemptId });
  authority.appendSessionEvent({ sessionId: workerSessionId(attempt.attemptId), runtime: { eventId: "call", eventSeq: 1, runId: "worker", turnId: "worker" },
    event: { type: "tool_call", tool: "Read", toolCallId: "read", args: { path: "src/a.ts" } }, createdAt: new Date().toISOString() });
  authority.appendSessionEvent({ sessionId: workerSessionId(attempt.attemptId), runtime: { eventId: "worker-model", eventSeq: 2, runId: "worker", turnId: "worker" },
    event: { type: "user_message", content: "inspect", metadata: { subagentModel: { provider: "local", id: "worker-model" } } }, createdAt: new Date().toISOString() });
  tasks.transition("cold-child", "incomplete", { attemptId: attempt.attemptId, failure: { failureClass: "step_limit", message: "Subagent did not complete (stopReason=step_limit)." } });
  tasks.close(); authority.close();
  const files = async () => await readdir(projectSessionsDir(dataRoot)).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return []; throw error; });
  const before = await files();
  const result = await manager.taskInspection(project.id, "parent", "cold-child");
  assert.equal(result.activity[0]?.tool, "Read");
  assert.equal(result.status, "incomplete");
  assert.equal(result.stopReason, "step_limit");
  assert.deepEqual(result.activity.find(entry => entry.kind === "model")?.model, { provider: "local", id: "worker-model" });
  await assert.rejects(manager.taskInspection(project.id, "other", "cold-child"), /another session/);
  assert.deepEqual(await files(), before);
});

test("后台投影显示最新任务，历史超过一页也不会隐藏新子任务", { timeout: 10_000 }, async (context) => {
  const { project, manager, dataRoot } = await fixture(context);
  const authority = await RuntimeEventAuthority.open(dataRoot);
  const tasks = await DurableTaskRunStore.open(dataRoot, authority);
  for (let index = 0; index < 105; index += 1) tasks.create({ taskRunId: `task-${index}`, sessionId: "parent", task: "inspect" });
  assert.equal(tasks.list().tasks[0]?.taskRunId, "task-0", "default ledger pagination remains chronological");
  tasks.close(); authority.close();
  const projection = await manager.runtimeProjection(project.id);
  assert.equal(projection.tasks.tasks[0]?.taskRunId, "task-104");
  assert.equal(projection.tasks.tasks.length, 100);
});

test("驻留会话的历史读取不发送聚焦 RPC，并只读一次正文", { timeout: 15_000 }, async (context) => {
  const { project, projects, dataRoot, manager } = await fixture(context);
  const recorder = new SessionRecorder(dataRoot, "resident-history");
  recorder.record({ type: "user_message", content: "无需聚焦即可读取" });
  await recorder.close();
  await manager.retryRuntime(project.id, recorder.sessionId);
  const { RuntimeHostClient } = await import("../src/runtime/host/client.js");
  context.mock.method(RuntimeHostClient.prototype, "focusSession", async () => { throw new Error("snapshot RPC stalled"); });
  const original = projects.openSession.bind(projects);
  let reads = 0;
  context.mock.method(projects, "openSession", async (...args: Parameters<typeof original>) => { reads++; return await original(...args); });
  const document = await manager.openSession(project.id, recorder.sessionId);
  assert.equal(document.runtimeError, undefined, "history must not depend on a focus RPC");
  assert.equal(document.runtimeSnapshot?.info.sessionId, recorder.sessionId);
  assert.ok(document.events.some(event => event.type === "user_message" && event.content === "无需聚焦即可读取"));
  assert.equal(reads, 1, "resident history must not be parsed twice");
});

test("项目导航快照不等待后台面板 RPC，显式刷新仍加载该投影", { timeout: 15_000 }, async (context) => {
  const { project, manager } = await fixture(context);
  await manager.retryRuntime(project.id);
  const { RuntimeHostClient } = await import("../src/runtime/host/client.js");
  const stalled = context.mock.method(RuntimeHostClient.prototype, "taskList", async () => { throw new Error("task RPC stalled"); });
  const snapshot = await manager.workspaceSnapshot(project.id, false);
  assert.equal(snapshot.project.id, project.id);
  assert.equal(stalled.mock.callCount(), 0, "chat navigation must not request background panel data");
  await assert.rejects(manager.workspaceSnapshot(project.id, true), /task RPC stalled/);
});

test("batch deletion deduplicates targets and reports partial failures without removing project files", async (context) => {
  const { project, dataRoot, manager } = await fixture(context);
  for (const id of ["batch-a", "batch-b"]) {
    const recorder = new SessionRecorder(dataRoot, id);
    recorder.record({ type: "user_message", content: id });
    await recorder.close();
  }
  const result = await manager.deleteSessions([
    { projectId: project.id, sessionId: "batch-a" },
    { projectId: "missing-project", sessionId: "missing" },
    { projectId: project.id, sessionId: "batch-a" },
    { projectId: project.id, sessionId: "batch-b" }
  ]);
  assert.deepEqual(result.deleted.map(item => item.sessionId), ["batch-a", "batch-b"]);
  assert.equal(result.failures.length, 1);
  assert.equal(result.failures[0]?.projectId, "missing-project");
  for (const id of ["batch-a", "batch-b"]) await assert.rejects(stat(sessionFilePath(dataRoot, id)), { code: "ENOENT" });
  assert.ok((await stat(project.path)).isDirectory());
});

test("personal browsing pages across UTF-8 blocks without changing trace or edit targets", async context => {
  const previous = process.env.BINY_AGENT_DIR;
  const global = await mkdtemp(path.join(os.tmpdir(), "biny-personal-browse-"));
  process.env.BINY_AGENT_DIR = global;
  context.after(async () => {
    if (previous === undefined) delete process.env.BINY_AGENT_DIR;
    else process.env.BINY_AGENT_DIR = previous;
    await rm(global, { recursive: true, force: true });
  });
  const { project, projects, dataRoot } = await fixture(context);
  const recorder = new SessionRecorder(dataRoot);
  const id = recorder.sessionId;
  for (let index = 0; index < 115; index++) {
    recorder.record({ type: "user_message", messageId: `u${index}`, content: index === 45 ? "中文🙂".repeat(15000) : String(index) });
    recorder.record({ type: "assistant_message", content: `reply ${index}` });
  }
  await recorder.close();
  await writePersonalMainPointer(dataRoot, id);
  const doc = await projects.openSession(project, id, [], new Map(), true);
  assert.equal(doc.session.firstUserMessage, "0");
  assert.equal(doc.events.length, 160);
  assert.ok(doc.earlierCursor);
  const middle = await projects.readEarlierHistory(project, id, doc.earlierCursor);
  assert.equal(middle.events.length, 60);
  assert.ok(middle.earlierCursor);
  const first = await projects.readEarlierHistory(project, id, middle.earlierCursor);
  assert.equal(first.earlierCursor, undefined);
  const trace = await projects.openSession(project, id, [], new Map());
  assert.deepEqual([...first.events, ...middle.events, ...doc.events], trace.events);
  assert.equal(await projects.sessionUserMessageIdAtIndex(project, id, "u35"), "u35");
  await assert.rejects(projects.sessionUserMessageIdAtIndex(project, id, "unknown"), /已不在/u);
  await assert.rejects(projects.readEarlierHistory(project, id, "invalid"), /历史已变更/u);
});

test("普通项目会话从桌面操作表情，重新打开仍显示在对应消息下", { timeout: 15_000 }, async context => {
  const { project, dataRoot, manager } = await fixture(context);
  const recorder = new SessionRecorder(dataRoot);
  const id = recorder.sessionId;
  recorder.record({ type: "user_message", messageId: "question", content: "收到吗" });
  recorder.record({ type: "assistant_message", messageId: "answer", content: "收到" });
  await recorder.close();
  await manager.openSession(project.id, id);
  await manager.messageReact(project.id, id, "question", "👀", false);
  await manager.messageReact(project.id, id, "answer", "👍", false);
  const read = async () => messageReactions((await manager.openSession(project.id, id)).events);
  assert.deepEqual([...(await read())], [
    ["question", [{ emoji: "👀", by: "user" }]],
    ["answer", [{ emoji: "👍", by: "user" }]]
  ]);
  await manager.messageReact(project.id, id, "answer", "👍", true);
  const after = await read();
  assert.deepEqual(after.get("answer"), []);
  assert.deepEqual(after.get("question"), [{ emoji: "👀", by: "user" }]);
});
