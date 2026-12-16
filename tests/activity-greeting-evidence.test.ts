import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { recentActivityForGreeting } from "../src/activity/greeting.js";
import { ActivityStore, type ActivitySessionAnalysis } from "../src/activity/store.js";
import { buildPromptBundle } from "../src/agent/prompts.js";

const now = new Date(2026, 8, 24, 17, 0);

test("只有 analyzed 且有标题的活动进入问候，not_worth 仍可在活动查询里读到", async () => {
  await withStore(async (store) => {
    record(store, 60, 50, { project: "有效项目" });
    record(store, 50, 40, { project: "无意义浏览", title: "Idle scrolling", analysisStatus: "not_worth" });
    record(store, 40, 30, { project: "失败项目", analysisStatus: "failed" });
    record(store, 30, 20, { project: "跳过项目", analysisStatus: "skipped" });
    record(store, 20, 10, { project: "无标题项目", title: undefined });
    const context = recentActivityForGreeting(store, "hi", now) ?? "";
    assert.match(context, /- 有效项目：/u);
    assert.doesNotMatch(context, /无意义浏览|Idle scrolling|失败项目|跳过项目|无标题项目/u);
    const stored = store.listRecentSessionsWithAnalysis(new Date(now.getTime() - 3_600_000).toISOString());
    assert.ok(stored.some(({ analysis }) => analysis?.analysisStatus === "not_worth" && analysis.title === "Idle scrolling"));
  });
});

test("只有 not_worth 活动且没有应用记录时不提供背景，按普通问候处理", async () => {
  await withStore(async (store) => {
    record(store, 30 * 60, 30 * 60 - 10, { title: "Idle scrolling", analysisStatus: "not_worth" });
    assert.equal(recentActivityForGreeting(store, "你好", now), undefined);
    const bundle = buildPromptBundle({ cwd: os.tmpdir(), now, activityGreetingPrompt: undefined });
    assert.doesNotMatch(bundle.turnContext, /Personalize this greeting reply/u);
  });
});

test("问候只取项目名，标题和主题中的分支、命令、文件和错误码不进入背景", async () => {
  await withStore(async (store) => {
    record(store, 26 * 60, 26 * 60 - 70, {
      project: "星河笔记", topics: ["http-530", "queue.test.ts", "git rebase"],
      title: "Rebase feat/offline-sync in src/sync/queue.ts", description: "Ran git rebase main"
    });
    record(store, 60, 40, { title: "Rebase feat/private in src/client.ts" });
    record(store, 30, 20, { topics: ["error-1033", "branch-rebase"] });
    const context = recentActivityForGreeting(store, "hi", now) ?? "";
    assert.match(context, /^现在是下午$/mu);
    assert.match(context, /- 星河笔记：最近一次在昨天下午 4 点多，前后大约 1 小时/u);
    assert.doesNotMatch(context, /feat\/|queue\.|rebase|530|1033|2026-|\d+ 分钟/iu);
  });
});

test("同一项目的连续活动合成一条，不挤掉其他在忙的事", async () => {
  await withStore(async (store) => {
    record(store, 600, 590, { project: "另一个项目" });
    for (let index = 0; index < 12; index += 1) record(store, 200 - index * 15, 190 - index * 15, { project: "星河笔记", topics: [`主题${index}`] });
    const context = recentActivityForGreeting(store, "hi", now) ?? "";
    assert.equal(context.match(/- 星河笔记/gu)?.length, 1);
    assert.match(context, /大约 2 小时/u);
    assert.match(context, /- 另一个项目：/u);
  });
});

test("当前桌面会话的时长、事件数和截图数单独提供，结束后不再带入", async () => {
  await withStore(async (store) => {
    const id = store.startSession(minutesAgo(12));
    await store.recordFallbackCapture({ sessionId: id, occurredAt: minutesAgo(10), eventType: "fallback_capture",
      application: "Browser", rawOcrText: "OCR_PRIVATE_804", jpeg: Buffer.from("fixture") });
    const captureOnly = recentActivityForGreeting(store, "hi", now) ?? "";
    assert.match(captureOnly, /当前桌面会话：12 分钟，0 个事件，1 张截图/u);
    assert.doesNotMatch(captureOnly, /OCR_PRIVATE_804/u);
    for (const minutes of [5, 2]) {
      store.recordEvent({ sessionId: id, occurredAt: minutesAgo(minutes), eventType: "app_focus", application: "Editor" });
    }
    const active = recentActivityForGreeting(store, "早安", now) ?? "";
    assert.match(active, /当前桌面会话：12 分钟，2 个事件，1 张截图/u);
    assert.doesNotMatch(active, /OCR_PRIVATE_804/u);
    store.endSession(id, minutesAgo(1));
    assert.doesNotMatch(recentActivityForGreeting(store, "hi", now) ?? "", /当前桌面会话|个事件|张截图/u);
  });
});

test("只有应用统计时给出应用名，不带 Bundle ID，也不标成在忙的事", async () => {
  await withStore(async (store, root) => {
    const id = store.startSession(minutesAgo(10));
    for (const [minutes, application, bundleId] of [[9, "Browser", "org.example.browser"], [2, "Chat Client", "org.example.editor"], [-1, "Future App", "org.example.future"]] as const) {
      store.recordEvent({ sessionId: id, occurredAt: minutesAgo(minutes), eventType: "app_focus", application, bundleId });
    }
    await store.close();
    await store.open(path.join(root, "activity"), root);
    const context = recentActivityForGreeting(store, "hi", now) ?? "";
    assert.match(context, /刚才在用：Chat Client、Browser/u, "最后聚焦的应用排在前面");
    assert.doesNotMatch(context, /org\.example|近两天在忙的事|Future App|来回切换/u);
  });
});

test("长会话的早期应用不算刚才在用，今日应用不附会话总时长", async () => {
  await withStore(async (store) => {
    const id = store.startSession(minutesAgo(125));
    for (const [minutes, application] of [[125, "EarlyApp"], [124, "Editor"], [2, "Browser"]] as const) {
      store.recordEvent({ sessionId: id, occurredAt: minutesAgo(minutes), eventType: "app_focus", application });
    }
    const context = recentActivityForGreeting(store, "hi", now) ?? "";
    assert.match(context, /^刚才在用：Browser$/mu);
    assert.match(context, /^今天用得较多的应用：Editor$/mu);
    assert.doesNotMatch(context, /EarlyApp|累计|来回切换/u);
    store.recordEvent({ sessionId: id, occurredAt: minutesAgo(1), eventType: "app_focus", application: "Editor" });
    assert.doesNotMatch(recentActivityForGreeting(store, "hi", now) ?? "", /来回切换/u);
    store.recordEvent({ sessionId: id, occurredAt: minutesAgo(0), eventType: "app_focus", application: "Browser" });
    assert.match(recentActivityForGreeting(store, "hi", now) ?? "", /刚才来回切换：Browser、Editor/u);
  });
});

test("已结束的会话用焦点时间，短暂使用的唯一应用不算常用", async () => {
  await withStore(async (store) => {
    const id = store.startSession(minutesAgo(61));
    store.recordEvent({ sessionId: id, occurredAt: minutesAgo(60), eventType: "app_focus", application: "Editor" });
    store.endSession(id, minutesAgo(2));
    assert.match(recentActivityForGreeting(store, "hi", now) ?? "", /今天下午 4 点多在用：Editor/u);
  });
  await withStore(async (store) => {
    const brief = store.startSession(minutesAgo(1));
    store.recordEvent({ sessionId: brief, occurredAt: minutesAgo(1), eventType: "app_focus", application: "Brief" });
    store.endSession(brief, minutesAgo(0.9));
    assert.doesNotMatch(recentActivityForGreeting(store, "hi", now) ?? "", /今天用得较多的应用：.*Brief/u);
  });
});

test("只开过一小会儿的应用不算今天用得较多", async () => {
  await withStore(async (store) => {
    const id = store.startSession(minutesAgo(60));
    store.recordEvent({ sessionId: id, occurredAt: minutesAgo(60), eventType: "app_focus", application: "Browser" });
    store.recordEvent({ sessionId: id, occurredAt: minutesAgo(2), eventType: "app_focus", application: "Brief App" });
    store.endSession(id, minutesAgo(1));
    const context = recentActivityForGreeting(store, "hi", now) ?? "";
    assert.match(context, /^今天用得较多的应用：Browser$/mu);
    assert.match(context, /刚才在用：.*Brief App/u);
  });
});

test("最近一段已结束时仍给出应用，并标明是什么时候", async () => {
  await withStore(async (store) => {
    const id = store.startSession(minutesAgo(21 * 60));
    store.recordEvent({ sessionId: id, occurredAt: minutesAgo(21 * 60 - 1), eventType: "app_focus", application: "Browser" });
    store.endSession(id, minutesAgo(21 * 60 - 10));
    const context = recentActivityForGreeting(store, "早安", now) ?? "";
    assert.match(context, /昨天晚上 8 点多在用：Browser/u);
    assert.doesNotMatch(context, /刚才|今天用得较多/u);
  });
});

function minutesAgo(minutes: number): string {
  return new Date(now.getTime() - minutes * 60_000).toISOString();
}

function record(store: ActivityStore, from: number, to: number, analysis: Partial<ActivitySessionAnalysis>): void {
  const id = store.startSession(minutesAgo(from));
  store.endSession(id, minutesAgo(to));
  store.recordAnalysis({
    sessionId: id, analyzedAt: now.toISOString(), analyzerModel: "fixture", title: "发布检查", summary: "确认发布配置",
    topics: [], prs: [], issues: [], people: [], versions: [], decisions: [], entities: [], highlights: [],
    worthMemory: false, worthKnowledge: false, isMeeting: false, storageTier: "standard",
    confidence: 1, sourceEventCount: 3, inputHash: id, ...analysis
  });
}

async function withStore(run: (store: ActivityStore, root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-activity-evidence-"));
  const store = new ActivityStore();
  try {
    await store.open(path.join(root, "activity"), root);
    await run(store, root);
  } finally {
    await store.close();
    await rm(root, { recursive: true, force: true });
  }
}
