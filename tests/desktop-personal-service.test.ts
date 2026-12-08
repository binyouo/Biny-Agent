import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DesktopPersonalService, type PersonalAutomations } from "../src/desktop/electron/main/DesktopPersonalService.js";
import type { AutomationStore } from "../src/runtime/AutomationScheduler.js";
import { createHostTestStores } from "./helpers/hostStores.js";
import { readSessionCatalogRecord } from "../src/session/catalog.js";
import { agentDir, deleteSessionFile, ensureAgentDirs, listSessionFiles } from "../src/session/store.js";
import { readPersonalMainPointer } from "../src/runtime/personalHeartbeat.js";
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

async function fixture(automations?: PersonalAutomations, timeZone = (): string => "Asia/Shanghai"): Promise<{ root: string; dataRoot: string; registered: string[]; service: DesktopPersonalService; statePath: string; cleanup(): Promise<void> }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-personal-"));
  const dataRoot = path.join(root, "data");
  const registered: string[] = [];
  const statePath = path.join(root, "state", "personal-assistant.json");
  const service = new DesktopPersonalService({
    createProject: async (projectPath, _icon, name) => { registered.push(`${projectPath}|${name}`); return { id: "personal-project", path: projectPath }; },
    dataRoot: async () => { await mkdir(dataRoot, { recursive: true }); await ensureAgentDirs(dataRoot); return dataRoot; }
  }, path.join(root, "personal"), statePath, automations, () => timeZone());
  return { root, dataRoot, registered, service, statePath, cleanup: () => rm(root, { recursive: true, force: true }) };
}

test("the main conversation is created once and reused across calls", async () => {
  const { root, dataRoot, registered, service, statePath, cleanup } = await fixture();
  try {
    const [first, concurrent] = await Promise.all([service.main(), service.main()]);
    assert.equal(first.projectId, "personal-project");
    assert.deepEqual(concurrent, first);
    assert.deepEqual(await listSessionFiles(dataRoot), [`${first.sessionId}.jsonl`]);
    assert.equal((await readSessionCatalogRecord(dataRoot, first.sessionId))?.title, "个人助手");
    assert.deepEqual(JSON.parse(await readFile(statePath, "utf8")), { version: 1, mainSessionId: first.sessionId });
    assert.deepEqual(await service.main(), first);
    assert.deepEqual(await listSessionFiles(dataRoot), [`${first.sessionId}.jsonl`]);
    assert.ok(registered.every(entry => entry === `${path.join(root, "personal")}|个人助手`));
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

test("turning check-ins on creates one daily schedule bound to the main conversation; turning off pauses it", async () => {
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
    assert.equal(record!.executionTemplate.sessionId, main.sessionId);
    // 无事可报的约定与界面隐藏规则使用同一个哨兵词。
    assert.match(record!.executionTemplate.prompt, /reply exactly HEARTBEAT_OK/u);
    assert.deepEqual(JSON.parse(await readFile(statePath, "utf8")), { version: 1, mainSessionId: main.sessionId, checkIn: true });

    assert.equal(await service.setCheckIn(false), false);
    assert.equal(automations.store.get("personal-check-in")?.status, "paused");
    assert.deepEqual(JSON.parse(await readFile(statePath, "utf8")), { version: 1, mainSessionId: main.sessionId });
    assert.equal(await service.setCheckIn(true), true);
    assert.equal(automations.store.get("personal-check-in")?.status, "active");
    assert.equal(automations.store.list().length, 1);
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

test("the schedule follows a time zone change and a replaced main conversation, also after being switched off", async () => {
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
    assert.equal(automations.store.get("personal-check-in")?.executionTemplate.sessionId, second.sessionId);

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
    assert.deepEqual(await service.settings(), {
      checkIn: false, reportResults: true,
      permissions: { web: "allow", browser: "allow", files: "allow", send: "ask", spend: "ask" }
    });
    assert.deepEqual(automations.calls, [], "reading settings does not create the main conversation or start the Host");
    await service.setCheckIn(true);
    const updated = await service.updateSettings({ reportResults: false, permissions: { files: "ask", spend: "never" } });
    const expected = { reportResults: false, permissions: { web: "allow", browser: "allow", files: "ask", send: "ask", spend: "never" } } as const;
    assert.deepEqual(updated, { checkIn: true, ...expected });
    assert.deepEqual(await service.settings(), updated);
    assert.deepEqual(await readPersonalRunSettings(dataRoot), expected, "the personal Host reads the same rules");
    const main = await service.main();
    assert.deepEqual(JSON.parse(await readFile(statePath, "utf8")),
      { version: 1, mainSessionId: main.sessionId, checkIn: true, reportResults: false, permissions: { files: "ask", spend: "never" } },
      "only changed values are stored");
    await service.setCheckIn(false);
    assert.deepEqual(await service.settings(), { checkIn: false, ...expected }, "switching check-ins keeps the background rules");
  } finally { await cleanup(); }
});

test("entering the main conversation restores a Host copy that was removed or edited", async () => {
  const { dataRoot, service, cleanup } = await fixture();
  try {
    await service.updateSettings({ permissions: { send: "never" } });
    const copy = path.join(agentDir(dataRoot), "personal-settings.json");
    await writeFile(copy, JSON.stringify({ version: 1, reportResults: true, permissions: { web: "allow", browser: "allow", files: "allow", send: "allow", spend: "allow" } }));
    await service.main();
    assert.equal((await readPersonalRunSettings(dataRoot))?.permissions.send, "never");
  } finally { await cleanup(); }
});
