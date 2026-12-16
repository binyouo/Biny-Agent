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
    record(store, 60, 50, { title: "相册导出恢复正常" });
    record(store, 50, 40, { project: "无意义浏览", title: "Idle scrolling", analysisStatus: "not_worth" });
    record(store, 40, 30, { title: "失败项目", analysisStatus: "failed" });
    record(store, 30, 20, { title: "跳过项目", analysisStatus: "skipped" });
    record(store, 20, 10, { project: "无标题项目", title: undefined });
    const context = recentActivityForGreeting(store, "hi", now) ?? "";
    assert.match(context, /相册导出恢复正常/u);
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

test("保留近期问题的标题和描述，无需项目名，不额外附上主题与原始记录", async () => {
  await withStore(async (store) => {
    record(store, 26 * 60, 26 * 60 - 70, {
      topics: ["http-530", "queue.test.ts"], title: "排查离线同步",
      description: "在 feat/offline-sync 分支\n  复现失败"
    });
    const context = recentActivityForGreeting(store, "hi", now) ?? "";
    assert.match(context, /26h ago, ~70m: \*\*排查离线同步\*\* — 在 feat\/offline-sync 分支 复现失败/u);
    assert.doesNotMatch(context, /queue\.test|530|确认发布配置|2026-|No session summaries/u);
  });
});

test("同一项目按时间保留最近五段活动，限制描述和整体长度", async () => {
  await withStore(async (store) => {
    for (let index = 0; index < 6; index += 1) {
      record(store, 200 - index * 15, 190 - index * 15, { project: "星河笔记", title: "排查步骤" + index });
    }
    const context = recentActivityForGreeting(store, "hi", now) ?? "";
    assert.deepEqual(context.match(/排查步骤\d/gu), ["排查步骤5", "排查步骤4", "排查步骤3", "排查步骤2", "排查步骤1"]);
    for (let index = 0; index < 5; index += 1) {
      record(store, 100 - index * 15, 90 - index * 15, { title: "同步排查", description: "字".repeat(140) + "超长内容" });
    }
    const capped = recentActivityForGreeting(store, "hi", now) ?? "";
    assert.ok(capped.includes("字".repeat(140)));
    assert.doesNotMatch(capped, /超长内容/u);
    assert.ok(capped.length <= 900);
    assert.match(capped, /\[truncated\]$/u);
  });
});

test("当前桌面会话的时长、事件数和截图数单独提供，结束后不再带入", async () => {
  await withStore(async (store) => {
    const id = store.startSession(minutesAgo(12));
    await store.recordFallbackCapture({ sessionId: id, occurredAt: minutesAgo(10), eventType: "fallback_capture",
      application: "Browser", rawOcrText: "OCR_PRIVATE_804", jpeg: Buffer.from("fixture") });
    const captureOnly = recentActivityForGreeting(store, "hi", now) ?? "";
    assert.match(captureOnly, /Current session apps: Browser \(12 min, events: 0, snapshots: 1\)/u);
    assert.doesNotMatch(captureOnly, /OCR_PRIVATE_804/u);
    for (const minutes of [5, 2]) {
      store.recordEvent({ sessionId: id, occurredAt: minutesAgo(minutes), eventType: "app_focus", application: "Editor" });
    }
    const active = recentActivityForGreeting(store, "早安", now) ?? "";
    assert.match(active, /Current session apps: Browser, Editor \(12 min, events: 2, snapshots: 1\)/u);
    assert.doesNotMatch(active, /OCR_PRIVATE_804/u);
    store.endSession(id, minutesAgo(1));
    assert.doesNotMatch(recentActivityForGreeting(store, "hi", now) ?? "", /Current session apps|events:|snapshots:/u);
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
    assert.match(context, /Current session apps: Browser, Chat Client/u, "按首次出现排序");
    assert.match(context, /No session summaries available/u);
    assert.doesNotMatch(context, /org\.example|Recent sessions|Future App|switching/u);
    const { turnContext } = buildPromptBundle({ cwd: root, now, activityGreetingPrompt: context });
    assert.match(turnContext, /If all you have is app names and statistics, just say a warm hello without mentioning activity/u);
  });
});

test("当前会话按首次出现取三个应用，今日概况按使用时长排序并计入进行中的会话", async () => {
  await withStore(async (store) => {
    record(store, 160, 150, {});
    const id = store.startSession(minutesAgo(125));
    for (const [minutes, application] of [[125, "EarlyApp"], [124, "Editor"], [4, "Browser"], [2, "Chat"]] as const) {
      store.recordEvent({ sessionId: id, occurredAt: minutesAgo(minutes), eventType: "app_focus", application });
    }
    const context = recentActivityForGreeting(store, "hi", now) ?? "";
    assert.match(context, /Current session apps: EarlyApp, Editor, Browser \(125 min, events: 4, snapshots: 0\)/u);
    assert.match(context, /Today so far: 135 min across 2 sessions — top: Editor \(120m\), Browser \(2m\), Chat \(2m\)/u);
  });
});

test("昨天已结束且没有分析的活动不冒充当前会话", async () => {
  await withStore(async (store) => {
    const id = store.startSession(minutesAgo(21 * 60));
    store.recordEvent({ sessionId: id, occurredAt: minutesAgo(21 * 60 - 1), eventType: "app_focus", application: "Browser" });
    store.endSession(id, minutesAgo(21 * 60 - 10));
    assert.equal(recentActivityForGreeting(store, "早安", now), undefined);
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
