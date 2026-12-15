import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { JSDOM } from "jsdom";
import {
  automationDraftFromItem, automationDraftInput, automationLastText, automationNextText, automationRebindInput, automationScheduleText, newAutomationDraft, type AutomationDraft
} from "../src/desktop/renderer/src/components/settings/automationText.js";
import { pendingApprovalItems } from "../src/desktop/renderer/src/components/workspace/PendingApprovalsBanner.js";
import { desktopAutomationItems } from "../src/desktop/electron/main/automationOverview.js";
import type { DesktopAutomationItem, DesktopAutomationOverview, DesktopProject, DesktopSessionSummary } from "../src/desktop/protocol.js";

// react-dom 在加载时检测 DOM 能力；先放一个窗口再导入，文本输入的 change 事件才走标准 input 路径。
const bootstrap = new JSDOM("");
Object.assign(globalThis, { window: bootstrap.window, document: bootstrap.window.document });
const React = await import("react");
const { act, createElement } = React;
const { createRoot } = await import("react-dom/client");
const { SettingsAutomations } = await import("../src/desktop/renderer/src/components/settings/SettingsAutomations.js");
const { SettingsDetailHostContext } = await import("../src/desktop/renderer/src/components/settings/SettingsDetailHostContext.js");
Reflect.deleteProperty(globalThis, "window");
Reflect.deleteProperty(globalThis, "document");
bootstrap.window.close();

const draft = (patch: Partial<AutomationDraft>): AutomationDraft => ({ ...newAutomationDraft(), prompt: "总结我的未读邮件", ...patch });
const now = new Date(2026, 11, 4, 8, 0).getTime();

test("each time mode turns into the matching Host schedule", () => {
  const cases: Array<[Partial<AutomationDraft>, unknown]> = [
    [{ when: "daily", clock: "9:30" }, { triggerType: "cron", schedule: { cron: "30 9 * * *", timezone: undefined } }],
    [{ when: "weekdays", clock: "18:00", timezone: "Asia/Shanghai" }, { triggerType: "cron", schedule: { cron: "0 18 * * 1-5", timezone: "Asia/Shanghai" } }],
    [{ when: "interval", every: "90", unit: "minutes" }, { triggerType: "interval", schedule: { intervalMs: 5_400_000 } }],
    [{ when: "interval", every: "2", unit: "days" }, { triggerType: "interval", schedule: { intervalMs: 172_800_000 } }],
    [{ when: "once", at: "2026-12-05 07:15" }, { triggerType: "once", schedule: { at: new Date(2026, 11, 5, 7, 15).toISOString() } }],
    [{ when: "cron", cron: " 0  */2 * * * " }, { triggerType: "cron", schedule: { cron: "0 */2 * * *", timezone: undefined } }]
  ];
  for (const [patch, expected] of cases) {
    const { triggerType, schedule } = automationDraftInput(draft(patch), "main", now) as { triggerType: string; schedule: unknown };
    assert.deepEqual({ triggerType, schedule }, expected, JSON.stringify(patch));
  }
  assert.deepEqual(automationDraftInput(draft({ name: " 晨报 " }), "main", now), {
    name: "晨报", triggerType: "cron", schedule: { cron: "0 9 * * *", timezone: undefined }, executionTemplate: { prompt: "总结我的未读邮件", sessionId: "main" }
  });
  assert.equal((automationDraftInput(draft({ prompt: "把今天所有项目的进展整理成一页简报发给我\n第二行" }), undefined, now) as { name: string }).name, "把今天所有项目的进展整理成一页简报发给我", "an empty name comes from the first line");
});

test("invalid times are reported on the time field with a concrete hint", () => {
  for (const [patch, field, message] of [
    [{ prompt: "  " }, "prompt", "请填写要做什么"],
    [{ clock: "25:00" }, "when", "请输入时间，如 09:00"],
    [{ when: "interval", every: "1.5" }, "when", "请输入整数"],
    [{ when: "interval", every: "0" }, "when", "请输入整数"],
    [{ when: "once", at: "明天" }, "when", "请输入日期和时间，如 2026-12-04 09:00"],
    [{ when: "once", at: "2026-02-30 09:00" }, "when", "请输入日期和时间，如 2026-12-04 09:00"],
    [{ when: "once", at: "2026-12-04 07:59" }, "when", "这个时间已经过了"],
    [{ when: "cron", cron: "0 9 * *" }, "when", "Cron 表达式需要 5 至 7 段，可选秒和年"]
  ] as const) assert.deepEqual(automationDraftInput(draft(patch), undefined, now), { field, message }, JSON.stringify(patch));
});

const item = (patch: Partial<DesktopAutomationItem>): DesktopAutomationItem => ({
  projectId: "personal", projectName: "个人助手", automationId: "daily", name: "晨报", triggerType: "cron", schedule: { cron: "0 9 * * *", timezone: "UTC" },
  prompt: "总结我的未读邮件", sessionId: "main", status: "active", nextFireAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
  lastFireAt: new Date(Date.now() - 5 * 60_000).toISOString(),
  runs: [{ fireId: "f1", status: "failed", scheduledAt: new Date(Date.now() - 5 * 60_000).toISOString(), error: "Timed out after 10m" }], ...patch
});

test("existing tasks reopen in the simplest matching mode and read back in plain words", () => {
  const cases: Array<[Partial<DesktopAutomationItem>, Partial<AutomationDraft>, string]> = [
    [{ schedule: { cron: "30 9 * * *", timezone: "UTC" } }, { when: "daily", clock: "09:30", timezone: "UTC" }, "每天 09:30"],
    [{ schedule: { cron: "0 18 * * 1-5" } }, { when: "weekdays", clock: "18:00" }, "工作日 18:00"],
    [{ schedule: { cron: "30 9,13,17,21 * * *" } }, { when: "cron", cron: "30 9,13,17,21 * * *" }, "30 9,13,17,21 * * *"],
    [{ triggerType: "interval", schedule: { intervalMs: 7_200_000 } }, { when: "interval", every: "2", unit: "hours" }, "每 2 小时"],
    [{ triggerType: "interval", schedule: { intervalMs: 5_400_000 } }, { when: "interval", every: "90", unit: "minutes" }, "每 90 分钟"],
    [{ triggerType: "once", schedule: { at: new Date(2026, 11, 5, 7, 15).toISOString() } }, { when: "once", at: "2026-12-05 07:15" }, "于 12月5日 07:15 执行一次"]
  ];
  for (const [patch, expected, text] of cases) {
    const reopened = automationDraftFromItem(item(patch));
    assert.deepEqual(Object.fromEntries(Object.keys(expected).map(key => [key, reopened[key as keyof AutomationDraft]])), expected, text);
    assert.equal(reopened.prompt, "总结我的未读邮件");
    assert.equal(automationScheduleText(item(patch)), text);
  }
});

test("next and last run read as rough relative times", () => {
  const at = Date.parse("2026-12-04T09:00:00.000Z");
  assert.equal(automationNextText({ status: "active", nextFireAt: "2026-12-04T09:20:00.000Z" }, at), "20 分钟后运行");
  assert.equal(automationNextText({ status: "active", nextFireAt: "2026-12-04T11:00:00.000Z" }, at), "大约 2 小时后运行");
  assert.equal(automationNextText({ status: "active", nextFireAt: "2026-12-07T09:00:00.000Z" }, at), "3 天后运行");
  assert.equal(automationNextText({ status: "paused", nextFireAt: undefined }, at), "已停用");
  assert.equal(automationLastText({ lastFireAt: "2026-12-04T08:30:00.000Z", runs: [] }, at), "上次运行于 30 分钟前");
  assert.equal(automationLastText({ lastFireAt: undefined, runs: [] }, at), "尚未运行");
});

test("overview rows skip unreadable records and carry the newest runs first", () => {
  const fires = Array.from({ length: 22 }, (_, index) => ({ fireId: `f${index}`, automationId: "daily", scheduledAt: new Date(Date.UTC(2026, 11, 1, index)).toISOString(), status: "completed" }));
  const rows = desktopAutomationItems({ id: "p1", name: "Biny" }, [
    { automationId: "daily", name: "日报", triggerType: "cron", schedule: { cron: "0 9 * * *", timezone: "UTC" }, executionTemplate: { prompt: "写日报", sessionId: "s1" }, status: "active", nextFireAt: "2026-12-05T09:00:00.000Z", revision: 3 },
    { automationId: "broken", name: 42 }
  ], [...fires, { fireId: "other", automationId: "elsewhere", scheduledAt: "2026-12-04T00:00:00.000Z", status: "failed" }, { bad: true }]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.sessionId, "s1");
  assert.equal(rows[0]!.runs.length, 20);
  assert.equal(rows[0]!.runs[0]!.fireId, "f21");
  assert.equal(rows[0]!.runs.at(-1)!.fireId, "f2");
});

test("pending approvals list only sessions waiting for permission, with their project names", () => {
  const session = (id: string, projectId: string, status: DesktopSessionSummary["status"]): DesktopSessionSummary => ({ id, projectId, title: `会话 ${id}`, status } as DesktopSessionSummary);
  assert.deepEqual(pendingApprovalItems([session("a", "p1", "running"), session("b", "p2", "waiting_permission"), session("c", "p9", "waiting_permission")], [{ id: "p1", name: "Biny" }, { id: "p2", name: "网站" }]), [
    { projectId: "p2", projectName: "网站", sessionId: "b", title: "会话 b" },
    { projectId: "p9", projectName: "", sessionId: "c", title: "会话 c" }
  ]);
});

async function fixture(t: TestContext, overview: DesktopAutomationOverview, runResult: unknown = { status: "running" }) {
  const dom = new JSDOM("<div id='root'></div><div id='host'></div>");
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator, HTMLElement: dom.window.HTMLElement, HTMLInputElement: dom.window.HTMLInputElement, HTMLTextAreaElement: dom.window.HTMLTextAreaElement, HTMLSelectElement: dom.window.HTMLSelectElement, React, IS_REACT_ACT_ENVIRONMENT: true })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const calls: unknown[][] = [];
  const opened: string[] = [];
  const notices: string[] = [];
  Object.assign(dom.window, {
    biny: {
      automationOverview: async () => overview,
      runtimeMutation: async (...args: unknown[]) => { calls.push(["mutation", ...args]); return runResult; },
      personalSetCheckIn: async (enabled: boolean) => { calls.push(["checkIn", enabled]); return enabled; },
      personalMain: async () => { calls.push(["personalMain"]); return { projectId: "personal", sessionId: "main" }; },
      listSessionTreePage: async (projectId: string) => ({ projectId, revision: "r1", sessions: [
        { id: "main", projectId, title: "个人助手" }, { id: "s2", projectId, title: "周报草稿" }, { id: "s3", projectId, title: "旅行计划" }
      ] })
    }
  });
  const root = createRoot(dom.window.document.getElementById("root")!);
  const host = dom.window.document.getElementById("host")!;
  t.after(async () => {
    await act(async () => root.unmount()); dom.window.close();
    for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); }
  });
  const projects = [{ id: "personal", name: "个人助手" }, { id: "p1", name: "Biny" }] as DesktopProject[];
  await act(async () => root.render(createElement(SettingsDetailHostContext.Provider, { value: host },
    createElement(SettingsAutomations, {
      active: true, projects, personalProjectId: "personal",
      onOpenSession: (projectId: string, sessionId: string) => { opened.push(`${projectId}/${sessionId}`); },
      onNotify: (message: string) => { notices.push(message); }
    }))));
  const doc = dom.window.document;
  const button = (scope: ParentNode, label: string): HTMLButtonElement =>
    [...scope.querySelectorAll<HTMLButtonElement>("button")].find(candidate => candidate.getAttribute("aria-label") === label || candidate.textContent?.trim() === label)!;
  const type = async (element: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> => {
    const prototype = element instanceof dom.window.HTMLTextAreaElement ? dom.window.HTMLTextAreaElement.prototype : dom.window.HTMLInputElement.prototype;
    await act(async () => {
      Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
      element.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
    });
  };
  const choose = async (element: HTMLSelectElement, value: string): Promise<void> => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, "value")!.set!.call(element, value);
      element.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    });
  };
  const click = async (element: HTMLElement): Promise<void> => { await act(async () => element.click()); };
  return { dom, doc, host, calls, opened, notices, button, type, choose, click };
}

test("a task card reads like a schedule and its actions reach the owning project", async t => {
  const { doc, calls, opened, notices, button, click } = await fixture(t, { items: [item({})], failures: [{ projectId: "p2", projectName: "坏项目", error: "读不到" }] });
  const card = doc.querySelector(".settings-automation-card")!;
  assert.equal(card.querySelector("strong")?.textContent, "晨报");
  assert.equal(card.querySelectorAll("small")[0]?.textContent, "每天 09:00 · 大约 2 小时后运行 · 上次运行于 5 分钟前", "the personal project name is not repeated");
  assert.equal(card.querySelector("small.is-error")?.textContent, "Timed out after 10m");
  assert.match(doc.body.textContent ?? "", /坏项目：读不到/u);

  await click(button(card, "立即运行"));
  assert.deepEqual(notices, ["已开始运行"]);
  await click(button(card, "打开对话"));
  await click(card.querySelector<HTMLInputElement>("input[role=switch]")!);
  assert.deepEqual(calls, [["mutation", "personal", "automation.run", { automationId: "daily" }], ["mutation", "personal", "automation.pause", { automationId: "daily" }]]);
  assert.deepEqual(opened, ["personal/main"]);

  await click(button(card, "最近运行"));
  assert.match(card.querySelector(".settings-automation-runs")?.textContent ?? "", /最近运行5 分钟前 · 失败 · Timed out after 10m/u);
});

test("the check-in task is switched through the personal assistant setting and cannot be edited, moved or deleted here", async t => {
  const { doc, calls, button, click } = await fixture(t, { items: [item({ automationId: "personal-check-in", name: "主动问候" })], failures: [] });
  const card = doc.querySelector(".settings-automation-card")!;
  assert.equal(card.querySelector<HTMLButtonElement>("button[aria-label^='主动问候每次单独运行']")?.disabled, true, "move is disabled");
  assert.equal(card.querySelector<HTMLButtonElement>("button[aria-label^='主动问候在']")?.disabled, true, "edit is disabled with a pointer to the setting");
  assert.equal(button(card, "删除").disabled, true);
  await click(card.querySelector<HTMLInputElement>("input[role=switch]")!);
  assert.deepEqual(calls, [["checkIn", false]]);
});

test("new tasks are filled in a small dialog and run separately in the personal workspace by default", async t => {
  const { doc, host, calls, button, type, click } = await fixture(t, { items: [], failures: [] });
  assert.match(doc.body.textContent ?? "", /没有定时任务/u);
  await click(button(doc, "新建任务"));
  const dialog = host.querySelector<HTMLFormElement>("[role=dialog]")!;
  assert.equal(dialog.querySelector("h3")?.textContent, "新建定时任务");
  const save = button(dialog, "保存");
  assert.equal(save.disabled, true, "save waits for what to do");

  await type(dialog.querySelector("textarea")!, "总结我的未读邮件");
  await type(dialog.querySelector<HTMLInputElement>("input[aria-label=时刻]")!, "7:5");
  assert.equal(save.disabled, false);
  await click(save);
  assert.equal(dialog.querySelector("[role=alert]")?.textContent, "请输入时间，如 09:00");
  assert.deepEqual(calls, []);

  await type(dialog.querySelector<HTMLInputElement>("input[aria-label=时刻]")!, "07:30");
  await click(save);
  assert.deepEqual(calls, [["personalMain"], ["mutation", "personal", "automation.create", {
    name: "总结我的未读邮件", triggerType: "cron", schedule: { cron: "30 7 * * *", timezone: undefined }, executionTemplate: { prompt: "总结我的未读邮件", sessionId: undefined }
  }]]);
  assert.equal(host.querySelector("[role=dialog]"), null, "the dialog closes after saving");
});

test("a task created for a project runs in a fresh conversation each time", async t => {
  const { doc, host, calls, button, type, choose, click } = await fixture(t, { items: [], failures: [] });
  await click(button(doc, "新建任务"));
  const dialog = host.querySelector<HTMLFormElement>("[role=dialog]")!;
  await type(dialog.querySelector("textarea")!, "检查依赖更新");
  await choose(dialog.querySelector<HTMLSelectElement>("select[aria-label=重复方式]")!, "interval");
  await type(dialog.querySelector<HTMLInputElement>("input[aria-label=间隔]")!, "6");
  const location = [...dialog.querySelectorAll<HTMLSelectElement>("select")].find(select => [...select.options].some(option => option.value === "p1"))!;
  await choose(location, "p1");
  await click(button(dialog, "保存"));
  assert.deepEqual(calls, [["mutation", "p1", "automation.create", {
    name: "检查依赖更新", triggerType: "interval", schedule: { intervalMs: 21_600_000 }, executionTemplate: { prompt: "检查依赖更新", sessionId: undefined }
  }]]);
});

test("editing keeps the task's conversation and deleting asks first", async t => {
  const { doc, host, calls, button, type, click } = await fixture(t, { items: [item({})], failures: [] });
  const card = doc.querySelector(".settings-automation-card")!;
  await click(button(card, "编辑"));
  const dialog = host.querySelector<HTMLFormElement>("[role=dialog]")!;
  assert.equal(dialog.querySelector("h3")?.textContent, "编辑定时任务");
  assert.equal(dialog.querySelector("textarea")?.value, "总结我的未读邮件");
  assert.equal(dialog.querySelector<HTMLInputElement>("input[aria-label=时刻]")?.value, "09:00");
  assert.equal(dialog.querySelectorAll("select").length, 1, "the location is fixed when editing");
  await type(dialog.querySelector<HTMLInputElement>("input[aria-label=时刻]")!, "08:15");
  await click(button(dialog, "保存"));
  assert.deepEqual(calls.at(-1), ["mutation", "personal", "automation.update", {
    name: "晨报", triggerType: "cron", schedule: { cron: "15 8 * * *", timezone: "UTC" }, executionTemplate: { prompt: "总结我的未读邮件", sessionId: "main" }, automationId: "daily"
  }]);

  await click(button(doc.querySelector(".settings-automation-card")!, "删除"));
  const confirm = host.querySelector("[role=alertdialog]")!;
  assert.equal(confirm.querySelector("h3")?.textContent, "删除这个定时任务？");
  assert.equal(calls.length, 1, "nothing is deleted before confirming");
  await click(button(confirm, "删除"));
  assert.deepEqual(calls.at(-1), ["mutation", "personal", "automation.delete", { automationId: "daily" }]);
  assert.equal(host.querySelector("[role=alertdialog]"), null);
});

test("a task can move to another conversation in its project", async t => {
  const { doc, host, calls, button, type, click } = await fixture(t, { items: [item({})], failures: [] });
  await click(button(doc.querySelector(".settings-automation-card")!, "移到其他对话"));
  const dialog = host.querySelector("[role=dialog]")!;
  assert.deepEqual([...dialog.querySelectorAll(".settings-automation-move-list button")].map(node => node.textContent), ["周报草稿", "旅行计划"], "the current conversation is not offered");
  await type(dialog.querySelector<HTMLInputElement>("input[aria-label=搜索对话]")!, "旅行");
  const options = [...dialog.querySelectorAll<HTMLButtonElement>(".settings-automation-move-list button")];
  assert.deepEqual(options.map(node => node.textContent), ["旅行计划"]);
  await click(options[0]!);
  assert.deepEqual(calls, [["mutation", "personal", "automation.update", {
    name: "晨报", triggerType: "cron", schedule: { cron: "0 9 * * *", timezone: "UTC" }, executionTemplate: { prompt: "总结我的未读邮件", sessionId: "s3" }, automationId: "daily"
  }]]);
  assert.equal(host.querySelector("[role=dialog]"), null);
});

for (const [triggerType, schedule] of [
  ["heartbeat", { intervalMs: 90_000, jitterMs: 500 }],
  ["interval", { intervalMs: 1_250 }],
  ["interval", { intervalMs: 3_600_000, jitterMs: 5_000 }],
  ["once", { at: "2099-01-02T03:04:05.123Z" }],
  ["cron", { cron: "15 30 9 * * *", timezone: "UTC" }],
  ["cron", { cron: "15 30 9 * * * 2099", timezone: "Asia/Shanghai" }]
] as const) {
  test(`编辑任务说明或移到其他会话不改变计划 ${triggerType} ${JSON.stringify(schedule)}`, () => {
    const original = item({ triggerType, schedule });
    const [row] = desktopAutomationItems({ id: "project", name: "项目" }, [{
      ...original, executionTemplate: { prompt: "original", sessionId: "one" }
    }], []);
    const edit = automationDraftInput({ ...automationDraftFromItem(row!), prompt: "updated" }, "one", now);
    assert.ok(!("field" in edit));
    for (const input of [edit, automationRebindInput(row!, "two")]) {
      assert.equal(input.triggerType, triggerType);
      assert.deepEqual(JSON.parse(JSON.stringify(input.schedule)), schedule);
    }
  });
}

test("夏令时跳过的本地时间不能自动改成一小时后", t => {
  const previous = process.env.TZ;
  t.after(() => { if (previous === undefined) delete process.env.TZ; else process.env.TZ = previous; });
  process.env.TZ = "America/New_York";
  assert.ok("field" in automationDraftInput(draft({ when: "once", at: "2030-03-10 02:30" }), undefined, now));
  const repeated = item({ triggerType: "once", schedule: { at: "2030-11-03T06:30:00.000Z" } });
  const edit = automationDraftInput(automationDraftFromItem(repeated), "main", now);
  assert.ok(!("field" in edit));
  assert.equal(edit.schedule.at, repeated.schedule.at);
});

test("间隔显示不四舍五入，不接受 Host 无法调度的巨大值", () => {
  assert.equal(automationScheduleText(item({ triggerType: "interval", schedule: { intervalMs: 90_000 } })), "每 90 秒");
  assert.equal(automationScheduleText(item({ triggerType: "interval", schedule: { intervalMs: 250 } })), "每 250 毫秒");
  assert.ok("field" in automationDraftInput(draft({ when: "interval", every: "999999999999999" }), undefined, now));
});

test("创建个人任务等待主对话期间连点保存只创建一次", async t => {
  const { doc, host, calls, dom, button, type, click } = await fixture(t, { items: [], failures: [] });
  const main = Promise.withResolvers<{ projectId: string }>();
  Object.assign((dom.window as unknown as Window).biny, { personalMain: () => main.promise });
  await click(button(doc, "新建任务"));
  const dialog = host.querySelector<HTMLFormElement>("[role=dialog]")!;
  await type(dialog.querySelector("textarea")!, "写日报");
  const save = button(dialog, "保存");
  await click(save);
  await click(save);
  await act(async () => main.resolve({ projectId: "personal" }));
  assert.equal(calls.length, 1);
});

for (const [status, expected] of [["failed", "运行失败"], ["pending", "等待运行"], ["deferred", "稍后运行"], ["completed", "已完成"]]) {
  test(`立即运行按 Host 结果提示 ${status}`, async t => {
    const { doc, notices, button, click } = await fixture(t, { items: [item({})], failures: [] }, { status });
    await click(button(doc, "立即运行"));
    assert.ok(notices[0]?.includes(expected!), notices[0]);
  });
}

test("只改名称时原样保留已有计划，包括立即执行和带前导零的 Cron", () => {
  for (const original of [
    item({ triggerType: "once", schedule: {} }),
    item({ schedule: { cron: "00 09 * * *", timezone: "UTC" } }),
    item({ schedule: { cron: "0  9,13 * * *", timezone: "UTC" } })
  ]) {
    const edited = automationDraftInput({ ...automationDraftFromItem(original), name: "新名称" }, "main", now);
    assert.ok(!("field" in edited));
    assert.deepEqual(edited.schedule, original.schedule);
  }
});

test("按秒和毫秒创建任务时检查 Host 下限和实际时刻", () => {
  assert.ok("field" in automationDraftInput(draft({ when: "interval", unit: "milliseconds", every: "99" }), undefined, now));
  const once = automationDraftInput(draft({ when: "once", at: "2026-12-05 07:15:39.1" }), undefined, now);
  assert.ok(!("field" in once));
  assert.equal(once.schedule.at, new Date(2026, 11, 5, 7, 15, 39, 100).toISOString());
});

test("自动命名按字符截断，不拆开表情，也不在完整名称末尾加省略号", () => {
  const prefix = "字".repeat(23) + "🧑🏽‍💻";
  for (const [prompt, expected] of [[prefix, prefix], [prefix + "更多", prefix + "…"]] as const) {
    const input = automationDraftInput(draft({ prompt }), undefined, now);
    assert.ok(!("field" in input));
    assert.equal(input.name, expected);
  }
});
