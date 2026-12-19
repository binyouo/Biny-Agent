/** 个人助手「今日」「例行任务」的汇总，以及安静时段、主动偏好、分流说明和承诺判断这些小规则。 */
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { test } from "node:test";
import { personalStateDir } from "../src/runtime/personalMain.js";
import { buildPersonalOverview, personalEndText, personalRunStatusText, personalScheduleText, type PersonalOverviewInput } from "../src/runtime/personalOverview.js";
import {
  isPersonalQuietTime, parsePersonalPromise, personalActionSchema, personalBusyRules, personalEmojiSchema, personalFollowUpInput
} from "../src/runtime/personalPolicy.js";
import { addPersonalPreference, listPersonalPreferences, personalPreferenceLimit, personalPreferencesPrompt, removePersonalPreference } from "../src/runtime/personalPreferences.js";

const now = new Date(2026, 11, 11, 15, 0);
const at = (day: number, hour: number, minute = 0): string => new Date(2026, 11, day, hour, minute).toISOString();

function input(overrides: Partial<PersonalOverviewInput> = {}): PersonalOverviewInput {
  return {
    now,
    backgroundRuns: [],
    routineRuns: [],
    notices: [],
    automations: [],
    approvals: [],
    checkInAutomationId: "personal-check-in",
    ...overrides
  };
}

test("后台运行和例行运行合在一起，进行中的在前，摘要取自贴回的结论或失败原因", () => {
  const overview = buildPersonalOverview(input({
    backgroundRuns: [
      { runId: "bg-000000000001", title: "比价", status: "completed", sessionId: "s1", createdAt: at(11, 9), endedAt: at(11, 9, 20), costUsd: 0.04 },
      { runId: "bg-000000000002", title: "订餐厅", status: "waiting", sessionId: "s2", createdAt: at(11, 8) },
      { runId: "bg-000000000003", title: "查航班", status: "failed", sessionId: "s3", createdAt: at(10, 20), reason: "model unavailable", costUsd: 0.5 }
    ],
    notices: [{ key: "run:bg-000000000001", kind: "task", title: "比价", content: "两家差 ¥80，建议买 A。", createdAt: at(11, 9, 21), status: "delivered" }],
    automations: [{
      projectId: "home", automationId: "a1", name: "看天气", triggerType: "cron", schedule: { cron: "0 8 * * *" }, prompt: "看看今天的天气",
      status: "active", nextFireAt: at(12, 8), maxFires: 5, fireCount: 2,
      source: { createdAt: at(7, 21), sessionId: "main", text: "每天早上告诉我天气" },
      runs: [
        { fireId: "f2", status: "completed", scheduledAt: at(11, 8) },
        { fireId: "f1", status: "failed", scheduledAt: at(10, 8), error: "network down" },
        { fireId: "f0", status: "pending", scheduledAt: at(9, 8) }
      ]
    }],
    routineRuns: [{ fireId: "f2", automationId: "a1", sessionId: "r2", startedAt: at(11, 8, 1), endedAt: at(11, 8, 3), costUsd: 0.01 }],
    approvals: [{ projectId: "home", sessionId: "s2", requestId: "p1", title: "预订" }]
  }));
  assert.deepEqual(overview.runs.map(run => run.id), ["bg-000000000002", "bg-000000000001", "f2", "bg-000000000003", "f1"]);
  assert.equal(overview.runs[1]?.summary, "两家差 ¥80，建议买 A。");
  assert.equal(overview.runs[1]?.told, true);
  assert.equal(overview.runs.find(run => run.id === "bg-000000000003")?.summary, "model unavailable");
  assert.equal(overview.runs.find(run => run.id === "f1")?.summary, "network down");
  // 例行运行的开始时间和会话来自运行记录；没有记下的「pending」不算一次运行。
  const routine = overview.routines[0]!;
  assert.deepEqual(routine.runs.map(run => [run.id, run.sessionId, run.costUsd]), [["f2", "r2", 0.01], ["f1", undefined, undefined]]);
  assert.equal(routine.scheduleText, "每天 8:00");
  assert.equal(routine.endText, "跑 5 次后结束（还剩 3 次）");
  assert.equal(routine.source?.text, "每天早上告诉我天气");
  // 今天的费用只算今天开始的；昨晚失败的那次不算。
  assert.ok(Math.abs((overview.costToday ?? 0) - 0.05) < 1e-9);
  assert.equal(overview.backgroundSessions, 4);
  // 授权请求标出来自哪次后台运行。
  assert.equal(overview.approvals[0]?.source, "订餐厅");
});

test("交给项目的任务带项目名和交代它的消息，分得清等授权和等回答", () => {
  const task = { projectId: "p1", projectName: "Biny", sessionId: "s1", turn: 1, startedAt: at(11, 9), messageIds: ["m1"] };
  const overview = buildPersonalOverview(input({
    projectTasks: [
      { ...task, taskId: "pt-000000000001", title: "修复输入框", status: "waiting", costUsd: 0.2 },
      { ...task, taskId: "pt-000000000002", title: "改文案", status: "waiting_user", sessionId: "s2", question: "中文还是英文？" },
      { ...task, taskId: "pt-000000000003", title: "加测试", status: "completed", sessionId: "s3", projectId: undefined, endedAt: at(11, 10), result: "加好了", costUsd: 0.1, turn: 2 }
    ],
    notices: [{ key: "project:pt-000000000003:2", kind: "task", title: "加测试", content: "加好了", createdAt: at(11, 10), status: "delivered" }],
    approvals: [{ projectId: "p1", sessionId: "s1", requestId: "p1", title: "运行命令" }]
  }));
  const runs = new Map(overview.runs.map(run => [run.title, run]));
  assert.deepEqual(["修复输入框", "改文案", "加测试"].map(title => personalRunStatusText(runs.get(title)!)), ["等你确认", "等你回答", "完成"]);
  assert.deepEqual([runs.get("改文案")?.summary, runs.get("加测试")?.summary, runs.get("加测试")?.told, runs.get("加测试")?.projectId], ["中文还是英文？", "加好了", true, undefined]);
  assert.deepEqual(runs.get("修复输入框")?.project, { name: "Biny", messageIds: ["m1"] });
  assert.equal(overview.approvals[0]?.source, "Biny · 修复输入框");
  assert.ok(Math.abs((overview.costToday ?? 0) - 0.3) < 1e-9);
  assert.equal(personalActionSchema.safeParse({ kind: "stop-run", runId: "pt-000000000001" }).success, true);
});

test("没有任何用量时今天的费用为空，主动问候排在例行任务最前", () => {
  const routine = (automationId: string, name: string, status: "active" | "paused"): PersonalOverviewInput["automations"][number] => ({
    projectId: "home", automationId, name, triggerType: "interval", schedule: { intervalMs: 3_600_000 }, prompt: "p", status, runs: []
  });
  const overview = buildPersonalOverview(input({ automations: [routine("b", "B", "paused"), routine("a", "A", "active"), routine("personal-check-in", "主动问候", "active")] }));
  assert.equal(overview.costToday, undefined);
  assert.deepEqual(overview.routines.map(item => [item.name, item.checkIn]), [["主动问候", true], ["A", false], ["B", false]]);
  assert.equal(overview.routines[1]?.scheduleText, "每小时");
});

test("时间和结束条件写成中文", () => {
  assert.equal(personalScheduleText("cron", { cron: "30 9,13 * * *" }), "每天 9:30、13:30");
  assert.equal(personalScheduleText("cron", { cron: "0 9 * * 1-5" }), "工作日 9:00");
  assert.equal(personalScheduleText("cron", { cron: "0 9 * * 0" }), "每周日 9:00");
  assert.equal(personalScheduleText("cron", { cron: "*/5 * * * *" }), "*/5 * * * *");
  assert.equal(personalScheduleText("interval", { intervalMs: 2 * 86_400_000 }), "每 2 天");
  assert.equal(personalScheduleText("interval", { intervalMs: 90 * 60_000 }), "每 90 分钟");
  assert.equal(personalScheduleText("once", { at: at(13, 10) }), "12 月 13 日 10:00 一次");
  assert.equal(personalEndText({}, now), undefined);
  assert.equal(personalEndText({ expiresAt: new Date(2027, 0, 7).toISOString() }, now), "最晚 2027 年 1 月 7 日");
  assert.equal(personalEndText({ maxFires: 3, expiresAt: at(20, 0) }, now), "跑 3 次后结束；最晚 12 月 20 日");
});

test("安静时段可以跨午夜，起止相同视为关闭", () => {
  const quiet = { start: "22:00", end: "08:00" };
  assert.equal(isPersonalQuietTime(quiet, new Date(2026, 11, 11, 23, 30)), true);
  assert.equal(isPersonalQuietTime(quiet, new Date(2026, 11, 11, 7, 59)), true);
  assert.equal(isPersonalQuietTime(quiet, new Date(2026, 11, 11, 8, 0)), false);
  assert.equal(isPersonalQuietTime({ start: "13:00", end: "14:00" }, new Date(2026, 11, 11, 13, 30)), true);
  assert.equal(isPersonalQuietTime({ start: "13:00", end: "13:00" }, new Date(2026, 11, 11, 13, 0)), false);
  assert.equal(isPersonalQuietTime(null, new Date(2026, 11, 11, 23, 0)), false);
});

test("回执表情只收单个表情，操作只收已知的几种", () => {
  for (const emoji of ["👀", "❤️", "👍🏻", "🧑‍💻"]) assert.equal(personalEmojiSchema.safeParse(emoji).success, true, emoji);
  for (const value of ["", "ok", "👀 好", "a👀"]) assert.equal(personalEmojiSchema.safeParse(value).success, false, value);
  assert.equal(personalActionSchema.safeParse({ kind: "stop-run", runId: "bg-0123456789ab" }).success, true);
  assert.equal(personalActionSchema.safeParse({ kind: "stop-run", runId: "../etc" }).success, false);
  assert.equal(personalActionSchema.safeParse({ kind: "routine", projectId: "p", automationId: "a", action: "edit" }).success, false);
  assert.equal(personalActionSchema.safeParse({ kind: "approval", projectId: "p", requestId: "r", approved: true, extra: 1 }).success, false);
});

test("承诺判断只认明确的 promise: true，跟进说明带上要做的事", () => {
  assert.equal(parsePersonalPromise('{"promise": true, "action": "查  一下\\n机票"}'), "查 一下 机票");
  assert.equal(parsePersonalPromise('好的：{"promise": true, "action": ""}'), "what you said you would do");
  assert.equal(parsePersonalPromise('{"promise": false, "action": "订餐厅"}'), undefined);
  assert.equal(parsePersonalPromise("yes"), undefined);
  assert.equal(parsePersonalPromise("{not json}"), undefined);
  assert.match(personalFollowUpInput("查机票"), /"查机票"/u);
});

test("主对话有后台运行在跑时给出分流说明，否则不加", () => {
  assert.equal(personalBusyRules([{ runId: "bg-1", title: "比价", status: "completed", createdAt: at(11, 9) }]), undefined);
  const rules = personalBusyRules([
    { runId: "bg-000000000001", title: "比价", status: "running", createdAt: at(11, 9) },
    { runId: "bg-000000000002", title: "订餐厅", status: "waiting", createdAt: at(11, 10) }
  ]);
  assert.match(rules ?? "", /bg-000000000001 「比价」 running/u);
  assert.match(rules ?? "", /bg-000000000002 「订餐厅」 waiting for the user's approval/u);
  assert.match(rules ?? "", /biny background message/u);
});

test("主动偏好：去重、增删、上限，以及给例行运行的提示", async t => {
  await rm(personalStateDir(), { recursive: true, force: true });
  t.after(async () => { await rm(personalStateDir(), { recursive: true, force: true }); });
  assert.deepEqual(await listPersonalPreferences(), []);
  assert.equal(personalPreferencesPrompt([]), "");
  const first = await addPersonalPreference("  价格变化超过 ¥100\n再告诉我 ");
  assert.equal(first.text, "价格变化超过 ¥100 再告诉我");
  assert.match(first.id, /^pref-[a-f0-9]{8}$/u);
  assert.equal((await addPersonalPreference("价格变化超过 ¥100 再告诉我")).id, first.id);
  await assert.rejects(addPersonalPreference("   "), /empty/u);
  await assert.rejects(addPersonalPreference("x".repeat(201)), /under 200/u);
  const second = await addPersonalPreference("晚上别提醒我开会");
  assert.match(personalPreferencesPrompt(await listPersonalPreferences()), /- 价格变化超过 ¥100 再告诉我\n- 晚上别提醒我开会/u);
  assert.equal(await removePersonalPreference(second.id), true);
  assert.equal(await removePersonalPreference(second.id), false);
  assert.deepEqual((await listPersonalPreferences()).map(item => item.id), [first.id]);
  for (let index = 1; index < personalPreferenceLimit; index += 1) await addPersonalPreference(`偏好 ${String(index)}`);
  await assert.rejects(addPersonalPreference("再多一条"), /remove one first/u);
});
