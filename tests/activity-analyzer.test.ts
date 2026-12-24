import { removeTestRoot as rm } from "./helpers/memoryOwnerCleanup.js";
import { testModel } from "./helpers/model.js";
import assert from "node:assert/strict";
import { mkdtemp, } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  ACTIVITY_ANALYSIS_FAILED_SUMMARY,
  ACTIVITY_TRIVIAL_SUMMARY,
  analyzeActivitySession,
  analyzePendingActivitySessions,
  buildActivityReport,
  formatActivityDailyNote,
  resolveActivityReportRange,
  type ActivityAnalyzerDeps,
  type ActivityReportResult
} from "../src/activity/analyzer.js";
import { activityMemoryInput } from "../src/activity/memoryInput.js";
import { buildActivityDigest } from "../src/activity/digest.js";
import { ActivityStore, type ActivitySessionAnalysis } from "../src/activity/store.js";
import type { ActivityDataResidency } from "../src/activity/settings.js";
import type { ActivityModelRuntime } from "../src/activity/types.js";
import type { AgentModel, ModelStreamEvent } from "../src/agent/core/types.js";
import { refreshActivitySummaryWithNarrative } from "../src/activity/summary.js";
import { narrateActivityReport } from "../src/activity/reportNarrative.js";

const NOW = new Date(2026, 7, 26, 15, 30, 0);

for (const type of ["feedback", "user", "project", "reference"] as const) {
  const context = { sessionId: "activity-source", analyzedAt: NOW.toISOString(), project: "  Project A  ", model: {} as AgentModel };
  const candidate = { type, content: "A stable activity fact that should be retained.", why: "  repeated observation  " };
  const input = activityMemoryInput(candidate, context);
  assert.equal(input.importance, type === "feedback" || type === "user" ? 0.8 : 0.7);
  assert.deepEqual(input.tags, [type, "project:Project A"]);
  assert.equal(input.rationale, "repeated observation");
  assert.equal(input.source, "auto");
  assert.equal(input.activitySource, "activity_session");
  assert.equal(input.activitySessionId, "activity-source");
  assert.equal(input.durability, "permanent");
  assert.equal(input.content, candidate.content);
  assert.deepEqual(activityMemoryInput(candidate, { ...context, project: undefined }).tags, [type]);
  assert.equal(activityMemoryInput({ ...candidate, why: " " }, context).rationale, undefined);
}

const ANALYSIS_JSON = JSON.stringify({
  worth: true,
  project: "biny",
  title: "实现 analyzer",
  summary: "在 biny 仓库实现活动分析层",
  topics: ["实现 analyzer", "接入 activity_report 工具"],
  prs: [{ repo: "biny", number: 123, title: "Add analyzer" }],
  issues: [],
  people: ["@alice"],
  versions: ["v0.2.2"],
  decisions: ["改为主动拉取"],
  confidence: 0.8
});

await testTrivialSessionSkipsModel();
await testMergesPendingAdjacentSessions();
await testMergesRecentAdjacentSessionsBeyondPendingWindow();
await testUnendedSessionSkipped();
await testAnalyzeThenCacheIsIdempotent();
await testAnalysisPromptUsesFirstFourHundredOcrFrames();
await testLateOcrRequeuesAnalyzedSession();
await testAnalysisFeedsMemoryAndCallbacks();
await testMemoryCandidateTypesNormalizeBeforeProjection();
await testPendingProjectionSurvivesRestartWithoutReanalysis();
await testWorthGateSkipsLongTermProjections();
await testExternalModelWithoutExtraConsent();
await testSweepUsesExternalModel();
await testSweepPrioritizesNewestPendingSession();
await testSweepRetriesAfterModelError();
await testSweepBacksOffFailedSessions();
await testPromptKeepsLatePagesOfBusySessions();
await testFailedReanalysisKeepsEarlierResult();
await testSweepStopsWhileModelServiceIsUnavailable();
await testSweepCancellationKeepsRemainingSessionsPending();
await testCancelledAnalysisAndSummaryLeaveNoResult();
  await testAnalysisModelErrorRecordsFailed();
  await testParseFailureRecordsFailedStatus();
await testBuildReportGroupsAndFilters();
await testBuildReportLeavesPendingInRange();
await testBuildReportUsesSavedAnalysisWithExternalModel();
await testBuildReportCanRenderStoredAnalysesOnly();
await testBuildReportForceOnlyRebuildsReport();
await testDigestLimitsAnalyzedSessions();
await testDigestIncludesCurrentSessionAndToday();
await testDigestIncludesRedactedOcrExcerpt();
await testReportNarrativeAndSkeleton();
await testNarrativeAcceptsReportHeadingStructure();
await testForceReportFindsOlderDateBeyondRecentSessions();
testDailyNoteFormatter();
testReportRangeParsing();

async function testCancelledAnalysisAndSummaryLeaveNoResult(): Promise<void> {
  await withStore(async (store) => {
    const sessionId = seedEndedSession(store, todayAt(9), todayAt(10), 3);
    const controller = new AbortController();
    const { model } = scriptedModel([ANALYSIS_JSON]);
    const stream = model.stream.bind(model);
    model.stream = async (...args) => {
      controller.abort();
      return stream(...args);
    };
    let projections = 0;
    await assert.rejects(analyzeActivitySession({
      ...deps(store, model), signal: controller.signal,
      writeMemories: async () => { projections += 1; },
      onAnalyzed: async () => { projections += 1; }
    }, sessionId), { name: "AbortError" });
    assert.equal(store.getAnalysis(sessionId), undefined);
    assert.deepEqual(store.listSessionsPendingAnalysis().map((session) => session.id), [sessionId]);
    assert.equal(projections, 0);
    const dateKey = resolveActivityReportRange("today", NOW).label;
    const summaryController = new AbortController();
    model.stream = async (...args) => {
      summaryController.abort();
      return stream(...args);
    };
    await assert.rejects(refreshActivitySummaryWithNarrative(store, "daily", dateKey, {
      model, signal: summaryController.signal, withNarrative: true, now: NOW
    }), { name: "AbortError" });
    assert.equal(store.getSummary("daily", dateKey), undefined, "取消后也不能落盘 fallback 日结");
    await assert.rejects(buildActivityReport({ ...deps(store, model), signal: controller.signal }, "today"), { name: "AbortError" });
    const healthy = scriptedModel([ANALYSIS_JSON]);
    const resumed = await analyzeActivitySession(deps(store, healthy.model), sessionId);
    assert.equal(resumed.status, "analyzed");
    assert.equal(healthy.calls(), 1);
  });
}

async function testPendingProjectionSurvivesRestartWithoutReanalysis(): Promise<void> {
  await withStore(async (store) => {
    const id = seedEndedSession(store, todayAt(9), todayAt(10), 3);
    const scripted = scriptedModel([JSON.stringify({ ...JSON.parse(ANALYSIS_JSON), memoryCandidates: [
      { type: "project", content: "项目持续采用分阶段发布流程", why: "稳定约束" }
    ] })]);
    let memoryCalls = 0;
    let callbackCalls = 0;
    const options: ActivityAnalyzerDeps = {
      ...deps(store, scripted.model),
      writeMemories: async () => { memoryCalls++; throw new Error("memory unavailable"); },
      onAnalyzed: async () => { callbackCalls++; throw new Error("callback unavailable"); }
    };
    assert.equal((await analyzeActivitySession(options, id)).status, "analyzed");
    await analyzePendingActivitySessions(options);
    assert.equal(memoryCalls, 1, "失败的记忆写入不通过后台补偿重放");
    assert.equal(callbackCalls, 1, "失败的分析回调不通过后台补偿重放");
    assert.equal(scripted.calls(), 1);
    assert.ok(store.getAnalysis(id));
  });
}

async function testSweepCancellationKeepsRemainingSessionsPending(): Promise<void> {
  await withStore(async (store) => {
    const first = seedEndedSession(store, todayAt(9), todayAt(10), 2);
    const second = seedEndedSession(store, todayAt(11), todayAt(12), 2);
    const controller = new AbortController();
    const { model, calls } = scriptedModel([ANALYSIS_JSON]);
    await assert.rejects(analyzePendingActivitySessions({
      ...deps(store, model),
      signal: controller.signal,
      onAnalyzed: async () => { controller.abort(); }
    }), { name: "AbortError" });
    assert.equal(calls(), 1, "取消批次间隔后不能再请求下一个会话");
    assert.ok(store.getAnalysis(second));
    assert.deepEqual(store.listSessionsPendingAnalysis().map((session) => session.id), [first]);
  });
}

async function testSweepPrioritizesNewestPendingSession(): Promise<void> {
  await withStore(async (store) => {
    const ids: string[] = [];
    const firstStart = Date.parse(todayAt(0));
    for (let index = 0; index < 11; index += 1) {
      const start = firstStart + index * 60 * 60_000;
      ids.push(seedEndedSession(store, new Date(start).toISOString(), new Date(start + 30 * 60_000).toISOString(), 3));
    }
    const { model, calls } = scriptedModel([ANALYSIS_JSON]);
    const result = await analyzePendingActivitySessions(deps(store, model), 1);
    assert.equal(result.analyzed, 1);
    assert.equal(calls(), 1);
    assert.ok(store.getAnalysis(ids[10]!), "积压时本轮先分析最新结束的会话");
    assert.equal(store.getAnalysis(ids[0]!), undefined);
  });
}

async function testTrivialSessionSkipsModel(): Promise<void> {
  await withStore(async (store) => {
    const sessionId = seedEndedSession(
      store,
      todayAt(9),
      new Date(Date.parse(todayAt(9)) + 10_000).toISOString(),
      2
    );
    const { model, calls } = scriptedModel([ANALYSIS_JSON]);
    const outcome = await analyzeActivitySession(deps(store, model), sessionId);
    assert.equal(outcome.status, "trivial");
    assert.equal(calls(), 0, "零星 session 不应调用模型");
    const stored = store.getAnalysis(sessionId);
    assert.equal(stored?.summary, ACTIVITY_TRIVIAL_SUMMARY);
    assert.equal(stored?.analyzerModel, "none");
    assert.equal(stored?.confidence, 0);
    assert.equal(stored?.sourceEventCount, 2);
  });
}

async function testMergesPendingAdjacentSessions(): Promise<void> {
  await withStore(async (store) => {
    const first = seedEndedSession(store, todayAt(9), new Date(Date.parse(todayAt(9)) + 5 * 60_000).toISOString(), 2);
    const second = seedEndedSession(store, new Date(Date.parse(todayAt(9)) + 7 * 60_000).toISOString(), todayAt(10), 2);
    assert.equal(store.mergePendingAdjacent(), 1);
    const pending = store.listSessionsPendingAnalysis();
    assert.deepEqual(pending.map((session) => session.id), [first]);
    assert.equal(pending[0]?.eventCount, 4);
    assert.equal(store.getEndedSession(second), undefined);
  });
}

async function testMergesRecentAdjacentSessionsBeyondPendingWindow(): Promise<void> {
  await withStore(async (store) => {
    const baseline = Date.parse("2026-08-01T00:00:00.000Z");
    for (let index = 0; index < 200; index += 1) {
      const startedAt = baseline + index * 60 * 60_000;
      seedEndedSession(store, new Date(startedAt).toISOString(), new Date(startedAt + 10 * 60_000).toISOString(), 1);
    }
    const recentStart = baseline + 201 * 60 * 60_000;
    const first = seedEndedSession(store, new Date(recentStart).toISOString(), new Date(recentStart + 2 * 60_000).toISOString(), 1);
    const second = seedEndedSession(store, new Date(recentStart + 4 * 60_000).toISOString(), new Date(recentStart + 6 * 60_000).toISOString(), 1);
    assert.equal(store.mergePendingAdjacent(), 1, "积压超过 200 条时仍合并最新相邻会话");
    assert.equal(store.getEndedSession(first)?.eventCount, 2);
    assert.equal(store.getEndedSession(second), undefined);
  });
}

async function testUnendedSessionSkipped(): Promise<void> {
  await withStore(async (store) => {
    const sessionId = store.startSession(todayAt(9));
    for (let index = 0; index < 3; index += 1) {
      store.recordEvent({
        sessionId,
        occurredAt: new Date(Date.parse(todayAt(9)) + index * 1_000).toISOString(),
        eventType: "focus_changed",
        application: "Test App",
        rawText: `event ${index}`
      });
    }
    const { model, calls } = scriptedModel([ANALYSIS_JSON]);
    const outcome = await analyzeActivitySession(deps(store, model), sessionId);
    assert.equal(outcome.status, "skipped");
    assert.equal(outcome.status === "skipped" ? outcome.reason : undefined, "session_not_ended");
    assert.equal(calls(), 0);
    assert.equal(store.getAnalysis(sessionId), undefined);
  });
}

async function testAnalyzeThenCacheIsIdempotent(): Promise<void> {
  await withStore(async (store) => {
    const sessionId = seedEndedSession(store, todayAt(9), todayAt(10), 3);
    const { model, calls } = scriptedModel([ANALYSIS_JSON]);
    const dependencies = deps(store, model);

    const first = await analyzeActivitySession(dependencies, sessionId);
    assert.equal(first.status, "analyzed");
    assert.equal(first.status === "analyzed" ? first.cached : undefined, false);
    assert.equal(calls(), 1);
    const stored = store.getAnalysis(sessionId);
    assert.equal(stored?.project, "biny");
    assert.equal(stored?.summary, "在 biny 仓库实现活动分析层");
    assert.deepEqual(stored?.topics, ["实现 analyzer", "接入 activity_report 工具"]);
    assert.deepEqual(stored?.prs, [{ repo: "biny", number: 123, title: "Add analyzer" }]);
    assert.equal(stored?.analyzerModel, "analyzer-test-model");
    assert.equal(stored?.sourceEventCount, 3);
    assert.equal(stored?.confidence, 0.8);

    const second = await analyzeActivitySession(dependencies, sessionId);
    assert.equal(second.status, "analyzed");
    assert.equal(second.status === "analyzed" ? second.cached : undefined, true);
    assert.equal(calls(), 1, "输入未变应命中缓存");
  });
}

async function testAnalysisPromptUsesFirstFourHundredOcrFrames(): Promise<void> {
  await withStore(async (store) => {
    const sessionId = seedEndedSession(store, todayAt(9), todayAt(10), 3);
    for (let index = 0; index < 401; index += 1) {
      const capture = await store.recordFallbackCapture({
        sessionId,
        occurredAt: new Date(Date.parse(todayAt(9)) + index * 1_000).toISOString(),
        eventType: "screenshot",
        source: "screenshot_fallback",
        application: "Test App",
        jpeg: new Uint8Array([1, 2, 3])
      });
      assert.ok(capture.snapshotId);
      store.updateSnapshotOcr(capture.snapshotId, index === 400 ? "Excluded frame four hundred one" : "Repeated frame text");
    }
    const prompts: string[] = [];
    const { model } = scriptedModel([ANALYSIS_JSON, ANALYSIS_JSON]);
    const stream = model.stream!.bind(model);
    model.stream = async (context, options) => {
      prompts.push(JSON.stringify(context.messages));
      return stream(context, options);
    };
    const first = await analyzeActivitySession(deps(store, model), sessionId);
    assert.equal(first.status, "analyzed");
    assert.match(prompts[0]!, /Repeated frame text/u);
    assert.doesNotMatch(prompts[0]!, /Excluded frame four hundred one/u);

    const capture = await store.recordFallbackCapture({
      sessionId,
      occurredAt: new Date(Date.parse(todayAt(9)) + 401_000).toISOString(),
      eventType: "screenshot",
      source: "screenshot_fallback",
      application: "Test App",
      jpeg: new Uint8Array([1, 2, 3])
    });
    assert.ok(capture.snapshotId);
    store.updateSnapshotOcr(capture.snapshotId, "Another excluded frame");
    const second = await analyzeActivitySession(deps(store, model), sessionId);
    assert.equal(second.status, "analyzed");
    assert.equal(prompts.length, 2, "窗口外的新 OCR 仍触发重分析");
    assert.notEqual(first.status === "analyzed" ? first.analysis.inputHash : undefined,
      second.status === "analyzed" ? second.analysis.inputHash : undefined);
    assert.doesNotMatch(prompts[1]!, /Another excluded frame/u);
  });
}

async function testLateOcrRequeuesAnalyzedSession(): Promise<void> {
  await withStore(async (store) => {
    const sessionId = seedEndedSession(store, todayAt(9), todayAt(10), 3);
    const { model } = scriptedModel([ANALYSIS_JSON]);
    assert.equal((await analyzeActivitySession(deps(store, model), sessionId)).status, "analyzed");
    const capture = await store.recordFallbackCapture({
      sessionId,
      occurredAt: todayAt(10),
      eventType: "screenshot",
      source: "screenshot_fallback",
      application: "Test App",
      jpeg: new Uint8Array([1, 2, 3])
    });
    assert.ok(capture.snapshotId !== undefined);
    store.updateSnapshotOcr(capture.snapshotId!, "late OCR text");
    assert.equal(store.getAnalysis(sessionId), undefined);
    assert.ok(store.listSessionsPendingAnalysis().some((session) => session.id === sessionId));
  });
}

async function testAnalysisFeedsMemoryAndCallbacks(): Promise<void> {
  await withStore(async (store) => {
    const sessionId = seedEndedSession(store, todayAt(9), todayAt(10), 3);
    const { model } = scriptedModel([JSON.stringify({
      ...JSON.parse(ANALYSIS_JSON) as Record<string, unknown>,
      memoryCandidates: [{ type: "project", content: "项目采用主动活动回顾", why: "多个事件显示该流程已稳定使用。" }],
      worthMemory: true,
      worthKnowledge: true
    })]);
    const memories: string[] = [];
    const analyzed: string[] = [];
    const dependencies = {
      ...deps(store, model),
      writeMemories: async (candidates: readonly { content: string }[]) => {
        memories.push(...candidates.map((candidate) => candidate.content));
      },
      onAnalyzed: async (analysis: ActivitySessionAnalysis) => {
        analyzed.push(analysis.sessionId);
      }
    } satisfies ActivityAnalyzerDeps;
    const first = await analyzeActivitySession(dependencies, sessionId);
    assert.equal(first.status, "analyzed");
    assert.deepEqual(memories, ["项目采用主动活动回顾"]);
    assert.deepEqual(analyzed, [sessionId]);
    const cached = await analyzeActivitySession(dependencies, sessionId);
    assert.equal(cached.status, "analyzed");
    assert.deepEqual(memories, ["项目采用主动活动回顾"]);
    assert.deepEqual(analyzed, [sessionId], "已确认的投影不重复执行");
  });
}

async function testMemoryCandidateTypesNormalizeBeforeProjection(): Promise<void> {
  await withStore(async (store) => {
    const sessionId = seedEndedSession(store, todayAt(9), todayAt(10), 3);
    const { model } = scriptedModel([JSON.stringify({
      ...JSON.parse(ANALYSIS_JSON) as Record<string, unknown>,
      memoryCandidates: [
        { type: " User ", content: "用户偏好先看证据", why: "多次明确表达" },
        { type: "FEEDBACK", content: "报告应列出验证边界", why: "明确反馈" },
        { type: "other", content: "不能写入", why: "类型无效" }
      ]
    })]);
    const candidates: Array<{ type: string; content: string }> = [];
    const result = await analyzeActivitySession({
      ...deps(store, model),
      writeMemories: async (items) => { candidates.push(...items); }
    }, sessionId);
    assert.equal(result.status, "analyzed");
    assert.deepEqual(candidates.map(({ type, content }) => ({ type, content })), [
      { type: "user", content: "用户偏好先看证据" },
      { type: "feedback", content: "报告应列出验证边界" }
    ]);
  });
}

async function testWorthGateSkipsLongTermProjections(): Promise<void> {
  await withStore(async (store) => {
    const sessionId = seedEndedSession(store, todayAt(9), todayAt(10), 3);
    const { model } = scriptedModel([JSON.stringify({
      worth: false,
      project: "biny",
      title: "普通浏览",
      description: "这次活动没有可长期保留的结论。",
      summary: "这次活动没有可长期保留的结论。",
      memoryCandidates: [{ type: "project", content: "不应写入长期记忆", why: "测试 worth 门控" }],
      worthKnowledge: true
    })]);
    const memories: string[] = [];
    const analyzed: string[] = [];
    const outcome = await analyzeActivitySession({
      ...deps(store, model),
      writeMemories: async (candidates) => { memories.push(...candidates.map((candidate) => candidate.content)); },
      onAnalyzed: async (analysis) => { analyzed.push(analysis.sessionId); }
    }, sessionId);
    assert.equal(outcome.status, "analyzed");
    if (outcome.status !== "analyzed") return;
    assert.equal(outcome.analysis.analysisStatus, "not_worth");
    assert.equal(outcome.analysis.worthMemory, false);
    assert.equal(outcome.analysis.worthKnowledge, false);
    assert.deepEqual(memories, []);
    assert.deepEqual(analyzed, []);
    assert.equal(store.getAnalysis(sessionId)?.analysisStatus, "not_worth");
    assert.equal(store.listAnalysisForDateRange(
      new Date(Date.parse(todayAt(0))).toISOString(),
      new Date(Date.parse(todayAt(24))).toISOString()
    ).length, 1, "not_worth 行仍应可审计读取");
  });
}

async function testExternalModelWithoutExtraConsent(): Promise<void> {
  await withStore(async (store) => {
    const sessionId = seedEndedSession(store, todayAt(9), todayAt(10), 3);
    const capture = await store.recordFallbackCapture({
      sessionId, occurredAt: todayAt(9), eventType: "fallback_capture",
      rawOcrText: "CLOUD_OCR_TEXT_731 token=private-ocr-secret\n" + "正文".repeat(1_500) + "AFTER_2K_731\n" + "正文".repeat(10_000) + "LONG_FRAME_END_731",
      jpeg: Buffer.from("PRIVATE_JPEG_CONTENT_731"), fallbackReason: "test"
    });
    const { model, calls } = scriptedModel([ANALYSIS_JSON], { runtime: "provider" });
    let sent = "";
    const stream = model.stream.bind(model);
    model.stream = async (...args) => {
      sent = JSON.stringify(args[0]);
      return stream(...args);
    };
    const outcome = await analyzeActivitySession(deps(store, model), sessionId);
    assert.equal(outcome.status, "analyzed");
    assert.equal(calls(), 1, "云模型分析不需要额外确认");
    assert.ok(store.getAnalysis(sessionId));
    assert.equal(store.listSessionsPendingAnalysis().length, 0);
    assert.match(sent, /CLOUD_OCR_TEXT_731/u, "脱敏 OCR 文字进入云工具模型输入");
    assert.match(sent, /AFTER_2K_731/u, "两千字之后的内容仍能参与分析");
    assert.doesNotMatch(sent, /LONG_FRAME_END_731/u, "完整帧入库后，分析输入仍按会话预算裁剪");
    assert.ok(store.listSessionEventSummaries(sessionId).some((event) => event.ocrText?.includes("LONG_FRAME_END_731")), "模型预算不能截断持久化 OCR");
    assert.doesNotMatch(sent, /private-ocr-secret|PRIVATE_JPEG_CONTENT_731|data:image|\.jpg/u);
    assert.ok(capture.snapshotId, "本地确实保存了截图，不能用无截图输入冒充未外发测试");
  });
}

async function testSweepUsesExternalModel(): Promise<void> {
  await withStore(async (store) => {
    const first = seedEndedSession(store, todayAt(9), todayAt(10), 3);
    const second = seedEndedSession(store, todayAt(11), todayAt(12), 3);
    const { model, calls } = scriptedModel([ANALYSIS_JSON, ANALYSIS_JSON], { runtime: "provider" });
    const result = await analyzePendingActivitySessions(deps(store, model));
    assert.equal(result.evaluated, 2);
    assert.equal(result.blocked, 0);
    assert.equal(result.analyzed, 2);
    assert.equal(calls(), 2);
    assert.ok(store.getAnalysis(first));
    assert.ok(store.getAnalysis(second));
    assert.equal(store.listSessionsPendingAnalysis().length, 0);
  });
}

async function testSweepRetriesAfterModelError(): Promise<void> {
  await withStore(async (store) => {
    const sessionId = seedEndedSession(store, todayAt(9), todayAt(10), 3);
    const failing = scriptedModel([new Error("boom")]);
    const first = await analyzePendingActivitySessions(deps(store, failing.model));
    assert.equal(first.evaluated, 1);
    assert.equal(first.errors, 1);
    assert.equal(first.analyzed, 0);
    assert.equal(store.getAnalysis(sessionId), undefined, "失败不生成伪分析行");
    assert.equal(store.listSessionsPendingAnalysis().some((session) => session.id === sessionId), false);

    assert.equal(store.retryFailedAnalysis(), 1);
    const recovering = scriptedModel([ANALYSIS_JSON]);
    const second = await analyzePendingActivitySessions(deps(store, recovering.model));
    assert.equal(second.errors, 0);
    assert.equal(second.analyzed, 1);
    assert.ok(store.getAnalysis(sessionId), "下一轮 sweep 自然重试成功");
  });
}

/** 单条失败的会话等 30 分钟后自动重试，间隔翻倍，5 次后不再自动重试；手动重新排队会清零。 */
async function testSweepBacksOffFailedSessions(): Promise<void> {
  await withStore(async (store) => {
    const sessionId = seedEndedSession(store, todayAt(9), todayAt(10), 3);
    let at = NOW.getTime();
    const sweep = async (replies: Array<string | Error>): Promise<number> => {
      const { model, calls } = scriptedModel(replies);
      await analyzePendingActivitySessions({ ...deps(store, model), now: () => new Date(at) });
      return calls();
    };
    assert.equal(await sweep([new Error("boom")]), 1);
    for (const minutes of [30, 60, 120, 240]) {
      at += minutes * 60_000 - 1;
      assert.equal(await sweep([ANALYSIS_JSON]), 0, `第 ${minutes} 分钟之前不重试`);
      at += 1;
      assert.equal(await sweep([new Error("boom")]), 1);
    }
    at += 30 * 24 * 60 * 60_000;
    assert.equal(await sweep([ANALYSIS_JSON]), 0, "失败 5 次后不再自动重试");
    assert.equal(store.retryFailedAnalysis(), 1);
    assert.equal(await sweep([new Error("boom")]), 1);
    at += 30 * 60_000;
    assert.equal(await sweep([ANALYSIS_JSON]), 1, "手动重新排队后重新计次");
    assert.ok(store.getAnalysis(sessionId));
  });
}

async function testFailedReanalysisKeepsEarlierResult(): Promise<void> {
  await withStore(async (store) => {
    const sessionId = seedEndedSession(store, todayAt(9), todayAt(10), 3);
    await analyzeActivitySession(deps(store, scriptedModel([ANALYSIS_JSON]).model), sessionId);
    const before = store.getAnalysis(sessionId);
    assert.ok(before);
    const outcome = await analyzeActivitySession(deps(store, scriptedModel([new Error("boom")]).model), sessionId, true);
    assert.equal(outcome.status, "error");
    assert.deepEqual(store.getAnalysis(sessionId), before, "重新分析失败不能丢掉原来的结果");
  });
}

async function testPromptKeepsLatePagesOfBusySessions(): Promise<void> {
  await withStore(async (store) => {
    const startedAt = todayAt(9);
    const sessionId = store.startSession(startedAt);
    const time = (seconds: number): string => new Date(Date.parse(startedAt) + seconds * 1_000).toISOString();
    for (let index = 0; index < 120; index++) store.recordEvent({ sessionId, occurredAt: time(index), eventType: "click", application: "Editor" });
    const page = { sessionId, occurredAt: time(200), application: "Arc", bundleId: "company.thebrowser.Browser", url: "https://example.test/late", windowTitle: "Late page" };
    store.recordEvent({ ...page, eventType: "browser_visit" });
    store.recordEvent({ ...page, eventType: "window_title" });
    store.endSession(sessionId, todayAt(10));
    const { model, prompts } = scriptedModel([ANALYSIS_JSON]);
    await analyzeActivitySession(deps(store, model), sessionId);
    assert.match(prompts().join("\n"), /example\.test\/late/u, "前 80 条之后的网址也要交给模型");
    assert.match(prompts().join("\n"), /Late page/u);
  });
}

/** 网关 5xx、DNS 失败等服务不可用：本轮立即停下，失败的与其余会话都保持 pending 等退避后重试。 */
async function testSweepStopsWhileModelServiceIsUnavailable(): Promise<void> {
  for (const error of [
    Object.assign(new Error("Bad gateway"), { statusCode: 502 }),
    new TypeError("fetch failed", { cause: Object.assign(new Error("getaddrinfo ENOTFOUND relay.invalid"), { code: "ENOTFOUND" }) }),
    Object.assign(new Error("request (9000 tokens) exceeds the available context size (4096 tokens)"), { statusCode: 400 })
  ]) {
    await withStore(async (store) => {
      const ids = [seedEndedSession(store, todayAt(9), todayAt(10), 3), seedEndedSession(store, todayAt(11), todayAt(12), 3), seedEndedSession(store, todayAt(13), todayAt(14), 3)];
      const { model, calls } = scriptedModel([error, ANALYSIS_JSON, ANALYSIS_JSON]);
      const result = await analyzePendingActivitySessions(deps(store, model));
      assert.equal(result.serviceUnavailable, true, error.message);
      assert.equal(calls(), 1, "服务不可用后不能继续请求剩余会话");
      assert.deepEqual(store.listSessionsPendingAnalysis().map((session) => session.id).sort(), [...ids].sort());
    });
  }
}

async function testAnalysisModelErrorRecordsFailed(): Promise<void> {
  await withStore(async (store) => {
    const sessionId = seedEndedSession(store, todayAt(9), todayAt(10), 3);
    const { model, calls } = scriptedModel([new Error("boom")]);
    const outcome = await analyzeActivitySession(deps(store, model), sessionId);
    assert.equal(outcome.status, "error");
    assert.equal(outcome.status === "error" ? outcome.error : undefined, "boom");
    assert.equal(calls(), 1);
    assert.equal(store.getAnalysis(sessionId), undefined);
    assert.equal(store.listSessionsPendingAnalysis().some((session) => session.id === sessionId), false);
  });
}

async function testParseFailureRecordsFailedStatus(): Promise<void> {
  await withStore(async (store) => {
    const sessionId = seedEndedSession(store, todayAt(9), todayAt(10), 3);
    const { model, calls } = scriptedModel(["not json", "still not json"]);
    const outcome = await analyzeActivitySession(deps(store, model), sessionId);
    assert.equal(outcome.status, "error");
    assert.equal(calls(), 2, "解析失败重试一次后记录 failed");
    assert.equal(store.getAnalysis(sessionId), undefined);
    assert.equal(store.listSessionsPendingAnalysis().some((session) => session.id === sessionId), false);
  });
}

async function testBuildReportGroupsAndFilters(): Promise<void> {
  await withStore(async (store) => {
    const a = seedEndedSession(store, todayAt(9), todayAt(10), 1);
    const b = seedEndedSession(store, todayAt(11), todayAt(12), 1);
    const c = seedEndedSession(store, todayAt(13), todayAt(14), 1);
    const d = seedEndedSession(store, todayAt(14), todayAt(15), 1);
    const e = seedEndedSession(store, yesterdayAt(9), yesterdayAt(10), 1);
    store.recordAnalysis(analysisRow(a, {
      project: "biny",
      title: "实现 analyzer",
      topics: ["实现 analyzer"],
      prs: [{ repo: "biny", number: 123, title: "Add analyzer" }],
      confidence: 0.9
    }));
    store.recordAnalysis(analysisRow(b, { analysisStatus: "skipped", summary: ACTIVITY_TRIVIAL_SUMMARY, analyzerModel: "none", confidence: 0 }));
    store.recordAnalysis(analysisRow(c, { analysisStatus: "failed", summary: ACTIVITY_ANALYSIS_FAILED_SUMMARY, confidence: 0 }));
    store.recordAnalysis(analysisRow(d, { project: "biny", title: "接入 activity_report", topics: ["接入 activity_report"], confidence: 0.7 }));
    store.recordAnalysis(analysisRow(e, { project: "side", topics: ["昨日任务"], confidence: 0.8 }));

    const { model, calls } = scriptedModel([ANALYSIS_JSON]);
    const result = await buildActivityReport(deps(store, model), "today");
    assert.equal(result.sessionCount, 2, "只统计可入报告的 session（过滤占位）");
    assert.equal(result.blocked, false);
    assert.equal(result.analyzedNow, 0, "范围内没有待分析 session");
    assert.equal(calls(), 0, "已有分析结果时渲染不再调用模型");
    assert.match(result.markdown, /^# 2026-08-26 周三 打工日记\n/mu);
    assert.match(result.markdown, /^## biny$/mu);
    assert.match(result.markdown, /— 实现 analyzer/u);
    assert.match(result.markdown, /\*\*PRs\*\*: biny#123 Add analyzer/u);
    assert.match(result.markdown, /— 接入 activity_report/u);
    assert.ok(!result.markdown.includes(ACTIVITY_TRIVIAL_SUMMARY), "零星占位不进报告");
    assert.ok(!result.markdown.includes(ACTIVITY_ANALYSIS_FAILED_SUMMARY), "失败占位不进报告");
    assert.ok(!result.markdown.includes("昨日任务"), "其它日期的 session 不进当天报告");
  });
}

async function testBuildReportLeavesPendingInRange(): Promise<void> {
  await withStore(async (store) => {
    const sessionId = seedEndedSession(store, todayAt(9), todayAt(10), 3);
    const { model, calls } = scriptedModel([ANALYSIS_JSON]);
    const result = await buildActivityReport(deps(store, model), "today");
    assert.equal(result.analyzedNow, 0);
    assert.equal(result.sessionCount, 0);
    assert.equal(result.pendingModel, 1);
    assert.equal(result.blocked, true);
    assert.equal(calls(), 0);
    assert.equal(store.getAnalysis(sessionId), undefined);
  });
}

async function testBuildReportUsesSavedAnalysisWithExternalModel(): Promise<void> {
  await withStore(async (store) => {
    const sessionId = seedEndedSession(store, todayAt(9), todayAt(10), 3);
    const { model, calls } = scriptedModel([ANALYSIS_JSON], { runtime: "provider" });
    const result = await buildActivityReport(deps(store, model), "today");
    assert.equal(result.blocked, true);
    assert.equal(result.pendingModel, 1);
    assert.equal(result.sessionCount, 0);
    assert.equal(calls(), 0);
    assert.equal(store.getAnalysis(sessionId), undefined);
  });
}

async function testBuildReportCanRenderStoredAnalysesOnly(): Promise<void> {
  await withStore(async (store) => {
    seedEndedSession(store, todayAt(9), todayAt(10), 3);
    const { model, calls } = scriptedModel([ANALYSIS_JSON]);
    const result = await buildActivityReport(deps(store, model), "today", { skeletonOnly: true });
    assert.equal(result.analyzedNow, 0);
    assert.equal(result.pendingModel, 1);
    assert.equal(result.blocked, true);
    assert.equal(calls(), 0, "只渲染已落库分析时不应临时调用模型");
    assert.match(result.message ?? "", /尚未完成分析/u);
  });
}

async function testBuildReportForceOnlyRebuildsReport(): Promise<void> {
  await withStore(async (store) => {
    const today = seedEndedSession(store, todayAt(9), todayAt(10), 3);
    const yesterday = seedEndedSession(store, yesterdayAt(9), yesterdayAt(10), 3);
    store.recordAnalysis(analysisRow(today, { title: "saved result", project: "biny" }));
    const original = store.getAnalysis(today);
    const { model, calls } = scriptedModel([ANALYSIS_JSON]);
    await buildActivityReport(deps(store, model), "today");
    assert.equal(calls(), 0);
    const forced = await buildActivityReport(deps(store, model), "today", { force: true });
    assert.equal(forced.analyzedNow, 0);
    assert.equal(forced.sessionCount, 1);
    assert.equal(calls(), 0, "force 只重建日报骨架");
    assert.deepEqual(store.getAnalysis(today), original);
    assert.equal(store.getAnalysis(yesterday), undefined);
  });
}

function testDailyNoteFormatter(): void {
  const result: ActivityReportResult = {
    date: "2026-08-26",
    startIso: "2026-08-25T16:00:00.000Z",
    endIso: "2026-08-26T16:00:00.000Z",
    markdown: "# 2026-08-26 周三 打工日记\n\n## biny\n- 完成 Activity 日报",
    stats: { sessionCount: 1, analyzedCount: 1, totalActiveMinutes: 60, clusterCount: 1, topApps: [] },
    sessionCount: 1,
    analyzedNow: 1,
    pendingModel: 1,
    blocked: true,
    message: "尚未配置工具模型。"
  };
  const note = formatActivityDailyNote(result);
  assert.match(note, /^# 2026-08-26 每日摘要/u);
  assert.match(note, /^### biny$/mu);
  assert.doesNotMatch(note, /打工日记/u, "每日摘要只有自己的一级标题");
  assert.match(note, /尚未配置工具模型/u);
  assert.match(note, /尚未分析/u);
}

function testReportRangeParsing(): void {
  const today = resolveActivityReportRange("today", NOW);
  assert.equal(today.label, "2026-08-26");
  assert.equal(new Date(today.startIso).getHours(), 0, "start 应落在本地零点");
  assert.ok(today.startIso < today.endIso);

  const yesterday = resolveActivityReportRange("yesterday", NOW);
  assert.equal(yesterday.label, "2026-08-25");

  const explicit = resolveActivityReportRange("2026-08-01", NOW);
  assert.equal(explicit.label, "2026-08-01");
  assert.equal(new Date(explicit.startIso).getHours(), 0);

  assert.throws(() => resolveActivityReportRange("last week", NOW), /无法识别/u);
  assert.throws(() => resolveActivityReportRange("2026-02-29", NOW), /无效日期/u);
  assert.throws(() => resolveActivityReportRange("2026-02-31", NOW), /无效日期/u);
  assert.throws(() => resolveActivityReportRange("2026-13-01", NOW), /无效日期/u);
  const leapDay = resolveActivityReportRange("2028-02-29", NOW);
  assert.equal(leapDay.label, "2028-02-29", "真正的闰日仍应解析成功");
}

async function testDigestLimitsAnalyzedSessions(): Promise<void> {
  await withStore(async (store) => {
    const first = seedEndedSession(store, todayAt(13), todayAt(14), 1);
    const second = seedEndedSession(store, todayAt(14), todayAt(15), 1);
    seedEndedSession(store, todayAt(15), todayAt(16), 1);
    store.recordAnalysis(analysisRow(first, { title: "较早的已分析活动", summary: "较早的已分析活动" }));
    store.recordAnalysis(analysisRow(second, { title: "较新的已分析活动", summary: "较新的已分析活动" }));
    const result = await buildActivityDigest({ store, maxAnalyzed: 1, now: () => NOW }, 180);
    assert.equal(result.analyzed, 1);
    assert.equal(result.sessions, 1);
    assert.match(result.markdown, /较新的已分析活动/u);
    assert.doesNotMatch(result.markdown, /未分析/u);
  });
}

async function testDigestIncludesCurrentSessionAndToday(): Promise<void> {
  await withStore(async (store) => {
    const ended = seedEndedSession(store, todayAt(12), todayAt(13), 1);
    store.recordEvent({ sessionId: ended, occurredAt: todayAt(12), eventType: "app_focus", application: "Editor" });
    const active = store.startSession(todayAt(15));
    store.recordEvent({ sessionId: active, occurredAt: todayAt(15), eventType: "app_focus", application: "Browser" });
    const result = await buildActivityDigest({ store, now: () => NOW }, 120);
    assert.match(result.markdown, new RegExp(`Active session.*${active}`, "u"));
    assert.match(result.markdown, /Today.*60 min active.*2 sessions/u);
    assert.match(result.markdown, /Editor \(60m\)/u);
  });
}

async function testDigestIncludesRedactedOcrExcerpt(): Promise<void> {
  await withStore(async (store) => {
    const sessionId = seedEndedSession(store, todayAt(14), todayAt(15), 1);
    await store.recordFallbackCapture({
      sessionId,
      occurredAt: todayAt(14),
      eventType: "fallback_capture",
      rawOcrText: "活动摘要中的可检索文字 token=private-activity-secret",
      jpeg: Buffer.from("LOCAL_JPEG_TEST"),
      fallbackReason: "test"
    });
    store.recordAnalysis(analysisRow(sessionId, { title: "已分析的活动", summary: "已分析的活动" }));
    const result = await buildActivityDigest({ store, now: () => NOW }, 120);
    assert.match(result.markdown, /活动摘要中的可检索文字/u);
    assert.doesNotMatch(result.markdown, /private-activity-secret/u);
  });
}

async function testReportNarrativeAndSkeleton(): Promise<void> {
  await withStore(async (store) => {
    const sessionId = seedEndedSession(store, todayAt(14), todayAt(15), 1);
    store.recordAnalysis(analysisRow(sessionId, { project: "biny", summary: "检查 PR #123 的构建结果" }));
    const skeleton = await buildActivityReport(deps(store), "today", { skeletonOnly: true });
    const { model, calls } = scriptedModel(["# 2026-08-26 工作日记\n\n## biny\n我检查了 PR #123 的构建结果，并整理了这次会话已经保存的活动证据、分析标题与时间线；报告只陈述骨架已有的信息，不把观察写成发布结果。"]);
    const narrative = await narrateActivityReport(skeleton, { model });
    assert.match(narrative.markdown, /我检查了 PR #123/u);
    assert.equal(narrative.narrativeModel, model.modelId);
    assert.equal(calls(), 1);
    const raw = await narrateActivityReport(skeleton, { model, skeleton: true });
    assert.equal(raw.markdown, skeleton.markdown);
    assert.equal(calls(), 1);
    const unsupported = scriptedModel(["# 工作日记\n新增了 PR #999。"]).model;
    assert.equal((await narrateActivityReport(skeleton, { model: unsupported })).markdown, skeleton.markdown);
  });
}

async function testNarrativeAcceptsReportHeadingStructure(): Promise<void> {
  await withStore(async (store) => {
    const sessionId = seedEndedSession(store, todayAt(14), todayAt(15), 1);
    store.recordAnalysis(analysisRow(sessionId, { project: "biny", summary: "检查 PR #123 的构建结果" }));
    const skeleton = await buildActivityReport(deps(store), "today", { skeletonOnly: true });
    const { model } = scriptedModel([skeleton.markdown]);
    const narrative = await narrateActivityReport(skeleton, { model });
    assert.equal(narrative.markdown, skeleton.markdown);
    assert.equal(narrative.narrativeModel, model.modelId, "忠实保留日报结构的模型结果应被接受");
  });
}

async function testForceReportFindsOlderDateBeyondRecentSessions(): Promise<void> {
  await withStore(async (store) => {
    const target = seedEndedSession(store, yesterdayAt(9), yesterdayAt(10), 3);
    store.recordAnalysis(analysisRow(target, { project: "biny", title: "较早日期已保存分析" }));
    const newer = todayAt(8);
    for (let index = 0; index < 1_001; index += 1) {
      const id = store.startSession(new Date(Date.parse(newer) + index * 1_000).toISOString());
      store.endSession(id, new Date(Date.parse(newer) + index * 1_000 + 500).toISOString());
    }
    const { model, calls } = scriptedModel([ANALYSIS_JSON]);
    const forced = await buildActivityReport(deps(store, model), "yesterday", { force: true });
    assert.equal(forced.analyzedNow, 0);
    assert.equal(forced.sessionCount, 1);
    assert.equal(calls(), 0);
    assert.match(forced.markdown, /较早日期已保存分析/u);
    assert.ok(store.getAnalysis(target));
  });
}

function deps(store: ActivityStore, model?: AgentModel): ActivityAnalyzerDeps {
  return { store, model, now: () => new Date(NOW.getTime()) };
}

function todayAt(hour: number): string {
  return new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate(), hour, 0, 0).toISOString();
}

function yesterdayAt(hour: number): string {
  return new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - 1, hour, 0, 0).toISOString();
}

function seedEndedSession(store: ActivityStore, startedAt: string, endedAt: string, eventCount: number): string {
  const sessionId = store.startSession(startedAt);
  const startMs = Date.parse(startedAt);
  for (let index = 0; index < eventCount; index += 1) {
    store.recordEvent({
      sessionId,
      occurredAt: new Date(startMs + index * 1_000).toISOString(),
      eventType: "focus_changed",
      application: "Test App",
      rawText: `Test App event ${index}`
    });
  }
  store.endSession(sessionId, endedAt);
  return sessionId;
}

function analysisRow(sessionId: string, overrides: Partial<ActivitySessionAnalysis> = {}): ActivitySessionAnalysis {
  return {
    sessionId,
    analyzedAt: todayAt(23),
    analyzerModel: "analyzer-test-model",
    project: undefined,
    title: "做了些事",
    summary: "做了些事",
    topics: [],
    prs: [],
    issues: [],
    people: [],
    versions: [],
    decisions: [],
    entities: [],
    highlights: [],
    worthMemory: false,
    worthKnowledge: false,
    isMeeting: false,
    storageTier: "standard",
    confidence: 0.5,
    sourceEventCount: 1,
    inputHash: `hash-${sessionId}`,
    ...overrides
  };
}

function scriptedModel(
  script: Array<string | Error>,
  identity: { runtime?: ActivityModelRuntime; dataResidency?: ActivityDataResidency } = {}
): { model: AgentModel; calls: () => number; prompts: () => string[] } {
  let calls = 0;
  const prompts: string[] = [];
  const model: AgentModel = testModel({
    provider: "test",
    modelId: "analyzer-test-model",
    runtime: identity.runtime ?? "builtin-llama.cpp",
    dataResidency: identity.dataResidency ?? "local",
    stream: async (request) => {
      calls += 1;
      prompts.push(JSON.stringify(request));
      const next = script.length > 0 ? script.shift()! : "{}";
      return (async function* (): AsyncGenerator<ModelStreamEvent> {
        if (next instanceof Error) {
          yield { type: "error", error: next };
          return;
        }
        yield { type: "text-delta", text: next };
        yield { type: "finish", reason: "stop" };
      })();
    }
  });
  return { model, calls: () => calls, prompts: () => prompts };
}

async function withStore(run: (store: ActivityStore) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-activity-analyzer-"));
  const store = new ActivityStore();
  try {
    await store.open(root, root);
    await run(store);
  } finally {
    await store.close();
    await rm(root, { recursive: true, force: true });
  }
}
