import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DesktopPersonalOverview } from "../src/desktop/electron/main/DesktopPersonalOverview.js";
import { DesktopProjectTasks } from "../src/desktop/electron/main/DesktopProjectTasks.js";
import { readProjectRegistry } from "../src/runtime/projectRegistry.js";
import { projectTaskId, writeProjectTask } from "../src/runtime/projectTasks.js";
import { markBackgroundSession } from "../src/runtime/personalRuns.js";
import { DesktopPersonalService, type PersonalAutomations } from "../src/desktop/electron/main/DesktopPersonalService.js";
import type { AutomationStore } from "../src/runtime/AutomationScheduler.js";
import { createHostTestStores } from "./helpers/hostStores.js";
import { readSessionCatalogRecord, updateSessionCatalogMetadata, writeSessionCatalogRecord } from "../src/session/catalog.js";
import { deleteSessionFile, ensureAgentDirs, listSessionFiles, sessionFilePath } from "../src/session/store.js";
import { isPersonalWorkspace, personalStateDir, readPersonalMain, readPersonalMainPointer } from "../src/runtime/personalMain.js";
import { readPersonalRunSettings } from "../src/runtime/personalPolicy.js";

interface StoreAutomations extends PersonalAutomations {
  store: AutomationStore;
  calls: string[];
}

/** 用真实的 AutomationStore 承接读写，身份事件冲突等 Host 规则会在这里如实暴露。 */
async function storeAutomations(): Promise<StoreAutomations> {
  const store = (await createHostTestStores()).automationStore;
  const calls: string[] = [];
  return {
    store,
    calls,
    list: async () => { calls.push("list"); return store.list(); },
    create: async (_projectId, input) => { calls.push("create"); return store.create(input); },
    update: async (_projectId, automationId, input) => { calls.push("update"); return store.update(automationId, input); },
    pause: async (_projectId, automationId) => { calls.push("pause"); return store.pause(automationId); },
    resume: async (_projectId, automationId) => { calls.push("resume"); return store.resume(automationId); }
  };
}

async function fixture(automations?: PersonalAutomations, timeZone = (): string => "Asia/Shanghai", existingProjectName?: string): Promise<{ root: string; dataRoot: string; workRoot: string; registered: string[]; projectName(): string | undefined; service: DesktopPersonalService; statePath: string; cleanup(): Promise<void> }> {
  // 主对话指针和设置副本是全局的；每个用例从空的个人助手状态开始。
  await rm(personalStateDir(), { recursive: true, force: true });
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-personal-"));
  const dataRoot = path.join(root, "data");
  const workRoot = path.join(root, "work-data");
  const registered: string[] = [];
  const statePath = path.join(root, "state", "personal-assistant.json");
  // 与桌面项目存储一致：同一路径重复登记时沿用已有名称。
  let projectName = existingProjectName;
  const roots: Record<string, string> = { "personal-project": dataRoot, "work-project": workRoot };
  const service = new DesktopPersonalService({
    createProject: async (projectPath, _icon, name) => { registered.push(`${projectPath}|${name}`); projectName ??= name; return { id: "personal-project", path: projectPath, name: projectName }; },
    renameProject: async (_projectId, name) => { projectName = name; },
    // 与桌面项目存储一致：数据目录在交给会话存储前已经建好。
    dataRoot: async (project) => { const target = roots[project.id]!; await mkdir(target, { recursive: true }); await ensureAgentDirs(target); return target; },
    requireProject: (projectId) => {
      if (projectId === "personal-project") return { id: projectId, path: path.join(root, "personal"), name: projectName ?? "Biny" };
      if (projectId === "work-project") return { id: projectId, path: path.join(root, "work"), name: "Work" };
      throw new Error(`Unknown project: ${projectId}`);
    }
  }, path.join(root, "personal"), statePath, automations, () => timeZone());
  return { root, dataRoot, workRoot, registered, projectName: () => projectName, service, statePath, cleanup: () => rm(root, { recursive: true, force: true }) };
}

async function waitFor(ready: () => Promise<boolean>): Promise<void> {
  for (let index = 0; index < 200 && !await ready(); index += 1) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(await ready());
}

/** 在工作项目里建一条普通会话，代表用户想设为主对话的那条。 */
async function workSession(workRoot: string, sessionId: string, title: string): Promise<void> {
  await mkdir(workRoot, { recursive: true });
  await ensureAgentDirs(workRoot);
  const now = new Date().toISOString();
  await writeSessionCatalogRecord(workRoot, { version: 1, sessionId, rootSessionId: sessionId, title, createdAt: now, updatedAt: now });
  await writeFile(sessionFilePath(workRoot, sessionId), "");
}

test("the main conversation is created once and reused across calls", async () => {
  const { root, dataRoot, registered, service, statePath, cleanup } = await fixture();
  try {
    const [first, concurrent] = await Promise.all([service.main(), service.main()]);
    assert.equal(first.projectId, "personal-project");
    assert.deepEqual(concurrent, first);
    assert.deepEqual(await listSessionFiles(dataRoot), [`${first.sessionId}.jsonl`]);
    assert.equal((await readSessionCatalogRecord(dataRoot, first.sessionId))?.title, "Biny");
    assert.deepEqual(JSON.parse(await readFile(statePath, "utf8")), { version: 1, mainSessionId: first.sessionId });
    assert.deepEqual(await service.main(), first);
    assert.deepEqual(await listSessionFiles(dataRoot), [`${first.sessionId}.jsonl`]);
    assert.ok(registered.every(entry => entry === `${path.join(root, "personal")}|Biny`));
  } finally { await cleanup(); }
});

test("a deleted main conversation is replaced by a new empty one", async () => {
  const { dataRoot, service, cleanup } = await fixture();
  try {
    const first = await service.main();
    assert.equal(await readPersonalMainPointer(dataRoot), first.sessionId, "the Host can find the main conversation for heartbeat notes");
    await deleteSessionFile(dataRoot, first.sessionId);
    const second = await service.main();
    assert.notEqual(second.sessionId, first.sessionId);
    assert.deepEqual(await listSessionFiles(dataRoot), [`${second.sessionId}.jsonl`]);
    assert.equal(await readPersonalMainPointer(dataRoot), second.sessionId, "heartbeat notes follow the replacement conversation");
  } finally { await cleanup(); }
});

test("a workspace and main conversation still carrying the old default name are renamed to Biny once; names the user chose stay", async () => {
  const legacy = await fixture(undefined, undefined, "个人助手");
  try {
    const { sessionId } = await legacy.service.main();
    await updateSessionCatalogMetadata(legacy.dataRoot, sessionId, { title: "个人助手" });
    assert.deepEqual(await legacy.service.main(), { projectId: "personal-project", sessionId });
    assert.equal(legacy.projectName(), "Biny");
    assert.equal((await readSessionCatalogRecord(legacy.dataRoot, sessionId))?.title, "Biny");
  } finally { await legacy.cleanup(); }
  const chosen = await fixture(undefined, undefined, "我的助手");
  try {
    const { sessionId } = await chosen.service.main();
    await updateSessionCatalogMetadata(chosen.dataRoot, sessionId, { title: "日常" });
    await chosen.service.main();
    assert.equal(chosen.projectName(), "我的助手");
    assert.equal((await readSessionCatalogRecord(chosen.dataRoot, sessionId))?.title, "日常");
  } finally { await chosen.cleanup(); }
});

test("an unreadable pointer is reported instead of silently starting another conversation", async () => {
  const { dataRoot, service, statePath, cleanup } = await fixture();
  try {
    await service.main();
    const before = await listSessionFiles(dataRoot);
    await writeFile(statePath, "{not json");
    await assert.rejects(service.main(), /个人助手状态文件无法识别/u);
    assert.deepEqual(await listSessionFiles(dataRoot), before);
  } finally { await cleanup(); }
});

test("turning check-ins on creates one daily schedule that runs on its own; turning off pauses it", async () => {
  const automations = await storeAutomations();
  const { service, statePath, cleanup } = await fixture(automations);
  try {
    assert.equal((await service.settings()).checkIn, false);
    assert.equal(await service.setCheckIn(true), true);
    const main = await service.main();
    const [record] = automations.store.list();
    assert.equal(automations.store.list().length, 1);
    assert.equal(record!.automationId, "personal-check-in");
    assert.equal(record!.status, "active");
    assert.equal(record!.triggerType, "cron");
    assert.equal(record!.schedule.cron, "30 9,13,17,21 * * *");
    assert.equal(record!.schedule.timezone, "Asia/Shanghai");
    // 每次在新的隐藏会话里跑，不占用主对话；无事可报时回 (no output)，通知队列据此只记不贴。
    assert.equal(record!.executionTemplate.sessionId, undefined);
    assert.match(record!.executionTemplate.prompt, /reply exactly \(no output\)/u);
    assert.match(record!.executionTemplate.prompt, /MAIN CONVERSATION/u);
    assert.deepEqual(JSON.parse(await readFile(statePath, "utf8")), { version: 1, mainSessionId: main.sessionId, checkIn: true });

    assert.equal(await service.setCheckIn(false), false);
    assert.equal(automations.store.get("personal-check-in")?.status, "paused");
    assert.deepEqual(JSON.parse(await readFile(statePath, "utf8")), { version: 1, mainSessionId: main.sessionId });
    assert.equal(await service.setCheckIn(true), true);
    assert.equal(automations.store.get("personal-check-in")?.status, "active");
    assert.equal(automations.store.list().length, 1);
  } finally { await cleanup(); }
});

test("删除主动问候后可从设置恢复同一个任务，手机能收到两次变更", async () => {
  const automations = await storeAutomations();
  const { service, cleanup } = await fixture(automations);
  try {
    await service.setCheckIn(true);
    let changes = 0;
    const unsubscribe = service.subscribe(() => { changes++; });
    await service.setCheckIn(false, true);
    assert.equal(await service.checkInProject(), undefined);
    assert.equal(automations.store.get("personal-check-in")?.status, "paused");
    await service.setCheckIn(true);
    assert.equal(await service.checkInProject(), "personal-project");
    assert.equal(automations.store.list().length, 1);
    assert.equal(changes, 2);
    unsubscribe();
    await service.setCheckIn(false);
    assert.equal(changes, 2);
  } finally { await cleanup(); }
});

test("an older check-in bound to the main conversation moves to its own run on startup", async () => {
  const automations = await storeAutomations();
  const { service, statePath, cleanup } = await fixture(automations);
  try {
    const main = await service.main();
    automations.store.create({
      automationId: "personal-check-in", name: "主动问候", triggerType: "cron",
      schedule: { cron: "30 9,13,17,21 * * *", timezone: "Asia/Shanghai" },
      executionTemplate: { prompt: "[Scheduled check-in] old prompt; reply exactly HEARTBEAT_OK", sessionId: main.sessionId }
    });
    await writeFile(statePath, JSON.stringify({ version: 1, mainSessionId: main.sessionId, checkIn: true }));
    await service.syncCheckIn();
    const record = automations.store.get("personal-check-in");
    assert.equal(record?.executionTemplate.sessionId, undefined, "the check-in no longer runs inside the main conversation");
    assert.match(record?.executionTemplate.prompt ?? "", /\(no output\)/u);
    assert.equal(record?.status, "active");
    assert.equal(automations.store.list().length, 1);
  } finally { await cleanup(); }
});

test("any conversation can become the main one; the previous one is kept in past mains and the check-in follows", async () => {
  const automations = await storeAutomations();
  const { dataRoot, workRoot, service, statePath, cleanup } = await fixture(automations);
  const workStore = (await createHostTestStores()).automationStore;
  const projectStores: Record<string, AutomationStore> = { "personal-project": automations.store, "work-project": workStore };
  // 每个项目有自己的 Host 和定时任务库。
  Object.assign(automations, {
    list: async (projectId: string) => projectStores[projectId]!.list(),
    create: async (projectId: string, input: Parameters<AutomationStore["create"]>[0]) => projectStores[projectId]!.create(input),
    update: async (projectId: string, automationId: string, input: Parameters<AutomationStore["update"]>[1]) => projectStores[projectId]!.update(automationId, input),
    pause: async (projectId: string, automationId: string) => projectStores[projectId]!.pause(automationId),
    resume: async (projectId: string, automationId: string) => projectStores[projectId]!.resume(automationId)
  });
  try {
    await service.setCheckIn(true);
    const first = await service.main();
    await workSession(workRoot, "trip-chat", "东京旅行");
    assert.deepEqual(await service.setMain("work-project", "trip-chat"), { projectId: "work-project", sessionId: "trip-chat" });
    assert.deepEqual(await service.main(), { projectId: "work-project", sessionId: "trip-chat" });
    assert.deepEqual(await service.current(), { projectId: "work-project", sessionId: "trip-chat" });
    const state = JSON.parse(await readFile(statePath, "utf8")) as { mainProjectId?: string; past?: Array<{ projectId?: string; sessionId: string }> };
    assert.equal(state.mainProjectId, "work-project");
    assert.deepEqual(state.past?.map(entry => [entry.projectId, entry.sessionId]), [[undefined, first.sessionId]]);
    assert.equal(await readPersonalMainPointer(workRoot), "trip-chat", "the project's Host now posts into it");
    assert.equal(await readPersonalMainPointer(dataRoot), undefined);
    assert.equal((await readPersonalMain())?.homeRoot, path.resolve(dataRoot));
    assert.equal(await isPersonalWorkspace(dataRoot), true, "the personal folder keeps the personal rules");
    assert.equal(workStore.get("personal-check-in")?.status, "active", "the check-in runs where the main conversation is");
    assert.equal(automations.store.get("personal-check-in")?.status, "paused");
    assert.deepEqual((await service.pastMains()).map(item => [item.projectId, item.sessionId, item.title, item.projectName]),
      [["personal-project", first.sessionId, "Biny", undefined]]);

    const fresh = await service.newMain();
    assert.equal(fresh.projectId, "personal-project");
    assert.notEqual(fresh.sessionId, first.sessionId);
    assert.ok((await listSessionFiles(dataRoot)).includes(`${fresh.sessionId}.jsonl`));
    assert.deepEqual((await service.pastMains()).map(item => [item.sessionId, item.projectName]), [["trip-chat", "Work"], [first.sessionId, undefined]]);
    assert.equal(automations.store.get("personal-check-in")?.status, "active");
    assert.equal(workStore.get("personal-check-in")?.status, "paused");

    // 切回过去的主对话：它从列表里拿掉，当前的这条进列表；已删除的不再列出。
    await service.setMain("personal-project", first.sessionId);
    assert.deepEqual((await service.pastMains()).map(item => item.sessionId), [fresh.sessionId, "trip-chat"]);
    await deleteSessionFile(workRoot, "trip-chat");
    assert.deepEqual((await service.pastMains()).map(item => item.sessionId), [fresh.sessionId]);
    await assert.rejects(service.setMain("work-project", "trip-chat"), /不在了/u);
    await assert.rejects(service.setMain("missing-project", "x"), /Unknown project/u);
  } finally { await cleanup(); }
});

test("a deleted main conversation in a project is replaced by a new one in the personal folder", async () => {
  const { dataRoot, workRoot, service, statePath, cleanup } = await fixture();
  try {
    await service.main();
    await workSession(workRoot, "trip-chat", "东京旅行");
    await service.setMain("work-project", "trip-chat");
    await deleteSessionFile(workRoot, "trip-chat");
    const replaced = await service.main();
    assert.equal(replaced.projectId, "personal-project");
    assert.equal(await readPersonalMainPointer(dataRoot), replaced.sessionId);
    assert.equal((JSON.parse(await readFile(statePath, "utf8")) as { mainProjectId?: string }).mainProjectId, undefined);
  } finally { await cleanup(); }
});

test("startup sync leaves a matching schedule alone and does not start the Host when check-ins are off", async () => {
  const automations = await storeAutomations();
  const { service, cleanup } = await fixture(automations);
  try {
    await service.syncCheckIn();
    assert.deepEqual(automations.calls, []);
    await service.setCheckIn(true);
    automations.calls.length = 0;
    await service.syncCheckIn();
    assert.deepEqual(automations.calls, ["list"]);
  } finally { await cleanup(); }
});

test("the schedule follows a time zone change, survives a replaced main conversation and moves off the main conversation", async () => {
  const automations = await storeAutomations();
  let zone = "Asia/Shanghai";
  const { dataRoot, service, cleanup } = await fixture(automations, () => zone);
  try {
    await service.setCheckIn(true);
    zone = "America/Los_Angeles";
    await service.syncCheckIn();
    assert.equal(automations.store.get("personal-check-in")?.schedule.timezone, "America/Los_Angeles");

    const first = await service.main();
    await deleteSessionFile(dataRoot, first.sessionId);
    const second = await service.main();
    // 新主对话创建后自动改绑；等待串行队列里的那次同步完成。
    await service.syncCheckIn();
    assert.notEqual(second.sessionId, first.sessionId);
    assert.equal(automations.store.get("personal-check-in")?.executionTemplate.sessionId, undefined);

    await service.setCheckIn(false);
    zone = "Europe/Berlin";
    await service.setCheckIn(true);
    const record = automations.store.get("personal-check-in");
    assert.equal(record?.status, "active");
    assert.equal(record?.schedule.timezone, "Europe/Berlin");
    assert.equal(automations.store.list().length, 1);
  } finally { await cleanup(); }
});

test("background rules default to asking before sending or spending, and changes reach the Host copy without touching check-ins", async () => {
  const automations = await storeAutomations();
  const { dataRoot, service, statePath, cleanup } = await fixture(automations);
  try {
    // 安静时段和回执表情没改过时按默认值。
    const notices = { quietHours: { start: "22:00", end: "08:00" }, receiptEmoji: "👀" };
    assert.deepEqual(await service.settings(), {
      checkIn: false, reportResults: true,
      permissions: { web: "allow", browser: "allow", files: "allow", send: "ask", spend: "ask" }, ...notices
    });
    assert.deepEqual(automations.calls, [], "reading settings does not create the main conversation or start the Host");
    await service.setCheckIn(true);
    const updated = await service.updateSettings({ reportResults: false, permissions: { files: "ask", spend: "never" } });
    const expected = { reportResults: false, permissions: { web: "allow", browser: "allow", files: "ask", send: "ask", spend: "never" }, ...notices } as const;
    assert.deepEqual(updated, { checkIn: true, ...expected });
    assert.deepEqual(await service.settings(), updated);
    assert.deepEqual(await readPersonalRunSettings(dataRoot), expected, "the personal Host reads the same rules");
    const main = await service.main();
    assert.deepEqual(JSON.parse(await readFile(statePath, "utf8")),
      { version: 1, mainSessionId: main.sessionId, checkIn: true, reportResults: false, permissions: { files: "ask", spend: "never" } },
      "only changed values are stored");
    await service.setCheckIn(false);
    assert.deepEqual(await service.settings(), { checkIn: false, ...expected }, "switching check-ins keeps the background rules");
    // 关掉安静时段和回执表情存成 null，与「没改过、用默认值」区分开。
    const quiet = await service.updateSettings({ quietHours: null, receiptEmoji: "💪" });
    assert.equal(quiet.quietHours, null);
    assert.equal(quiet.receiptEmoji, "💪");
    assert.deepEqual((await readPersonalRunSettings(dataRoot))?.quietHours, null);
    await assert.rejects(service.updateSettings({ receiptEmoji: "ok" } as never));
  } finally { await cleanup(); }
});

test("Mac 通知默认关闭；修改后保存，不影响其他设置", async () => {
  const { service, cleanup } = await fixture();
  try {
    assert.deepEqual(await service.macNotifications(), { enabled: false, autoStart: false, mutedApps: [] });
    assert.equal(await service.hasMain(), false, "查看设置不创建主对话");
    await service.updateSettings({ reportResults: false });
    await service.updateMacNotifications({ enabled: true, mutedApps: ["com.apple.mail"] });
    await service.updateMacNotifications({ autoStart: true });
    assert.deepEqual(await service.macNotifications(), { enabled: true, autoStart: true, mutedApps: ["com.apple.mail"] });
    assert.equal((await service.settings()).reportResults, false);
  } finally { await cleanup(); }
});

test("entering the main conversation restores a Host copy that was removed or edited", async () => {
  const { dataRoot, service, cleanup } = await fixture();
  try {
    await service.updateSettings({ permissions: { send: "never" } });
    const copy = path.join(personalStateDir(), "settings.json");
    await writeFile(copy, JSON.stringify({ version: 1, reportResults: true, permissions: { web: "allow", browser: "allow", files: "allow", send: "allow", spend: "allow" } }));
    await service.main();
    assert.equal((await readPersonalRunSettings(dataRoot))?.permissions.send, "never");
  } finally { await cleanup(); }
});

test("切换项目后只保留原项目后台会话的授权，仍需逐项确认", async () => {
  const { service, workRoot, cleanup } = await fixture();
  try {
    await workSession(workRoot, "old", "原主对话");
    await service.setMain("work-project", "old");
    await workSession(workRoot, "routine", "独立运行");
    await markBackgroundSession(workRoot, "routine", { kind: "routine", sourceId: "daily", fireId: "f1" });
    await service.newMain();
    const resolved: string[] = [];
    const overview = new DesktopPersonalOverview({
      workspaces: () => service.workspaces(), pastWorkspaces: () => service.pastWorkspaces(),
      checkInProject: () => service.checkInProject(), projects: () => [], project: id => ({ id, name: id }),
      automations: async () => ({ automations: [], fires: [] }),
      pendingPermissions: id => id === "work-project" ? ["old", "routine", "critical"].map(requestId => ({
        sessionId: requestId === "old" ? "old" : "routine", requestId, runId: "r1", toolCallId: requestId,
        request: { toolCallId: requestId, tool: "Bash", title: requestId, details: "", requireFullYes: requestId === "critical", actionType: "command", riskLevel: "high" }
      })) : [],
      mutate: async () => assert.fail(), stopRun: async () => assert.fail(), stopProjectTask: async () => assert.fail(), setCheckIn: async () => assert.fail(),
      resolvePermission: async (_, id, result) => { resolved.push(id); assert.equal(result.action, "allow_once"); }
    });
    assert.deepEqual((await overview.overview()).approvals.map(item => item.requestId), ["routine", "critical"]);
    const approve = (requestId: string) => overview.act({ kind: "approval", approved: true, projectId: "work-project", requestId });
    await assert.rejects(approve("old"), /失效/u);
    await assert.rejects(approve("critical"), /原会话/u);
    await approve("routine");
    assert.deepEqual(resolved, ["routine"]);
  } finally { await cleanup(); }
});

test("交给项目的任务可以在今日批准和停下，那个项目里用户自己的会话不受影响", async () => {
  const { root, service, cleanup } = await fixture();
  try {
    const projectPath = path.join(root, "alpha");
    await mkdir(projectPath);
    await ensureAgentDirs(projectPath);
    const taskId = projectTaskId(projectPath, "task-session");
    const record = (status: "waiting" | "completed") => writeProjectTask({
      taskId, title: "修复输入框", status, projectId: "registry-id", projectName: "Alpha", persistenceRoot: projectPath, sessionId: "task-session", parentSessionId: "main",
      hostEpoch: "e1", turn: 1, createdAt: new Date().toISOString(), startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), messageIds: ["m1"], requests: []
    });
    await record("waiting");
    const resolved: string[] = [];
    const stopped: string[] = [];
    const overview = new DesktopPersonalOverview({
      workspaces: () => service.workspaces(), pastWorkspaces: () => service.pastWorkspaces(),
      checkInProject: () => service.checkInProject(), projects: () => [{ id: "alpha", path: projectPath }], project: id => ({ id, name: id }),
      automations: async () => ({ automations: [], fires: [] }),
      pendingPermissions: id => id === "alpha" ? ["task-session", "user-session"].map(sessionId => ({
        sessionId, requestId: `${sessionId}-request`, runId: "r1", toolCallId: "t1",
        request: { toolCallId: "t1", tool: "Bash", title: "运行命令", details: "", actionType: "command", riskLevel: "medium" }
      })) : [],
      mutate: async () => assert.fail(), stopRun: async () => assert.fail(), setCheckIn: async () => assert.fail(),
      stopProjectTask: async (projectId, sessionId) => { stopped.push(`${projectId}/${sessionId}`); },
      resolvePermission: async (projectId, id) => { resolved.push(`${projectId}/${id}`); }
    });
    const current = await overview.overview();
    assert.deepEqual(current.runs.map(run => [run.id, run.projectId, run.status]), [[taskId, "alpha", "waiting"]]);
    assert.deepEqual(current.approvals.map(item => [item.requestId, item.source]), [["task-session-request", "Alpha · 修复输入框"]]);
    const approve = (requestId: string) => overview.act({ kind: "approval", approved: true, projectId: "alpha", requestId });
    await assert.rejects(approve("user-session-request"), /失效/u);
    await approve("task-session-request");
    await overview.act({ kind: "stop-run", runId: taskId });
    assert.deepEqual([resolved, stopped], [["alpha/task-session-request"], ["alpha/task-session"]]);
    // 任务做完后，用户接着在那条会话里做的事不再经过这里。
    await record("completed");
    assert.deepEqual((await overview.overview()).approvals, []);
    await assert.rejects(approve("task-session-request"), /失效/u);
  } finally { await cleanup(); }
});

test("项目清单跟着项目列表更新，有任务在做时才连那个项目和主对话", async () => {
  const { root, cleanup } = await fixture();
  try {
    const projects = [{ id: "a", name: "Alpha", path: path.join(root, "alpha") }, { id: "gone", name: "Gone", path: path.join(root, "gone"), missing: true }];
    const connected: string[] = [];
    const tasks = new DesktopProjectTasks({
      projects: () => projects, attachmentRoot: id => path.join(root, "attachments", id), mainProject: async () => "main",
      connect: async id => { connected.push(id); if (id === "a" && connected.length < 3) throw new Error("busy"); }
    });
    tasks.publish();
    await waitFor(async () => (await readProjectRegistry()).length === 1);
    assert.deepEqual(await readProjectRegistry(), [{ id: "a", name: "Alpha", path: projects[0]!.path, attachmentRoot: path.join(root, "attachments", "a") }]);
    projects.push({ id: "b", name: "Beta", path: path.join(root, "beta") });
    tasks.publish();
    await waitFor(async () => (await readProjectRegistry()).length === 2);
    await tasks.connectActive(0);
    assert.deepEqual(connected, [], "nothing is running");
    const now = new Date().toISOString();
    await writeProjectTask({ taskId: projectTaskId(projects[0]!.path, "s"), title: "t", status: "running", projectId: "a", projectName: "Alpha", persistenceRoot: projects[0]!.path, sessionId: "s",
      parentSessionId: "main", hostEpoch: "e", turn: 1, createdAt: now, startedAt: now, updatedAt: now, messageIds: [], requests: [] });
    await tasks.connectActive(0);
    await tasks.connectActive(1_000);
    assert.deepEqual(connected, ["a", "main", "main"], "a failed connection is not retried at once");
    await tasks.connectActive(30_000);
    assert.deepEqual(connected.slice(3).sort(), ["a", "main"]);
  } finally { await cleanup(); }
});

test("拒绝无效设置时不破坏主对话指针和已保存的规则", async () => {
  const { service, statePath, cleanup } = await fixture();
  try {
    const expected = await service.updateSettings({ permissions: { files: "never" } });
    const before = await readFile(statePath, "utf8");
    await assert.rejects(service.updateSettings({ receiptEmoji: "ok" }));
    assert.equal(await readFile(statePath, "utf8"), before);
    assert.deepEqual(await service.settings(), expected);
    await writeFile(statePath, JSON.stringify({ ...JSON.parse(before), receiptEmoji: "👍👍" }));
    assert.deepEqual(await service.settings(), { ...expected, receiptEmoji: null });
  } finally { await cleanup(); }
});
