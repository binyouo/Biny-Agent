/** 从真实事件投影到消息组件，验证空失败、部分输出和历史回放的展示边界。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { JSDOM } from "jsdom";
import type { AgentHostEvent } from "../src/runtime/agentEvents.js";
import { GenerationErrorBanner } from "../src/desktop/renderer/src/components/chat/GenerationErrorBanner.js";
import { ActivitySegment } from "../src/desktop/renderer/src/components/chat/ActivitySegment.js";
import { ChatResponseContext } from "../src/desktop/renderer/src/chatResponseSettings.js";
import { MessageTimeline } from "../src/desktop/renderer/src/components/MessageTimeline.js";
import { buildSessionTimeline, createSessionTimelineProjector, type TimelineTurn } from "../src/desktop/renderer/src/sessionTimeline.js";
import type { SessionEvent } from "../src/session/events.js";

const base = { sessionId: "session", runId: "run", timestamp: "2026-09-11T00:00:00.000Z" };
const start: AgentHostEvent[] = [
  { ...base, type: "message.user", messageId: "user-message", content: "检查项目" },
  { ...base, type: "reasoning.started", phase: "initial" }
];
const failure: AgentHostEvent = { ...base, timestamp: "2026-09-11T00:00:12.000Z", type: "run.failed", error: "Connection timed out", durationMs: 12_000 };
const noop = (): void => undefined;
const noopAsync = (): Promise<void> => Promise.resolve();

test("普通模式澄清卡直接显示选项和自由输入，历史答案可回放", () => {
  const args = { questions: [{ id: "place", question: "项目放在哪里？", options: [{ label: "桌面" }, { label: "下载目录" }] }] };
  const events: AgentHostEvent[] = [
    { ...base, type: "message.user", messageId: "ask", content: "做个应用" },
    { ...base, type: "tool.started", toolCallId: "question", tool: "AskUserQuestion", args }
  ];
  const pending = renderTurns(buildSessionTimeline([], events), true, "run");
  assert.match(pending, /user-input-card/);
  assert.match(pending, /项目放在哪里？/);
  assert.match(pending, /type="radio"/);
  assert.match(pending, /textarea/);
  assert.doesNotMatch(pending, /checked=""/);
  const done = renderTurns(buildSessionTimeline([], [...events, {
    ...base, type: "tool.completed", toolCallId: "question", tool: "AskUserQuestion", durationMs: 20,
    result: { questions: args.questions, response: { status: "answered", answers: [{ id: "place", selected: [], text: "工作目录" }] } }
  }]));
  assert.match(done, /工作目录/);
  assert.match(done, /已回答/);
});

function renderTurns(turns: TimelineTurn[], thinking = false, runtimeActiveRunId?: string, pendingUserMessage?: { id: string; messageId: string; content: string }, externalAgent = false): string {
  return renderToStaticMarkup(createElement(MessageTimeline, {
    externalAgent,
    sessionId: "session",
    projectId: "project",
    turns,
    thinking,
    runtimeActiveRunId,
    pendingUserMessage,
    onPreviewFile: noop,
    onOpenExternal: noop,
    onResolvePermission: noopAsync,
    onRetry: noopAsync,
    onSwitchVersion: noopAsync,
    onEditRequest: noop,
    onCreateBranch: noop,
    onRollbackFiles: noop,
  }));
}

test("只从历史重建的待答问题按当前运行快照恢复，不能把旧问题激活", () => {
  const history: SessionEvent[] = [
    { type: "user_message", content: "做个工具", messageId: "history-user", time: base.timestamp, runtime: { eventId: "question-e1", eventSeq: 1, runId: "active-question-run" } },
    { type: "tool_call", tool: "AskUserQuestion", toolCallId: "pending-question", args: { questions: [{ id: "target", question: "放在哪里？" }] }, time: base.timestamp, runtime: { eventId: "question-e2", eventSeq: 2, runId: "active-question-run" } }
  ];
  const turns = buildSessionTimeline(history, []);
  assert.ok(renderTurns(turns, true, "active-question-run").includes('class="user-input-card" open=""'), "历史卡应由当前运行身份恢复等待状态");
  assert.ok(!renderTurns(turns, true, "another-run").includes('class="user-input-card" open=""'), "新运行不得激活历史卡");
});

test("模型尚未输出就失败：保留用户消息和回合内失败原因，不生成助手错误回复", () => {
  const turns = buildSessionTimeline([], [...start, failure]);
  assert.equal(turns[0]?.reasoningDurationMs, 12_000, "展示筛选不改写真实计时记录");
  const markup = renderTurns(turns.map((turn) => ({
    ...turn,
    capabilitySelection: { tools: ["Read"], skills: ["browser"] },
    memoryInjectedCount: 1,
    memoryInjectedSummaries: ["失败轮次不应展示这条记忆"]
  })));
  assert.match(markup, /检查项目/u);
  assert.match(markup, /class="execution-empty-response turn-outcome-notice" role="status"><span class="turn-outcome-notice-text">Connection timed out<\/span>/u);
  assert.match(markup, />重试<\/button>/u);
  assert.doesNotMatch(markup, />继续<\/button>/u, "没有恢复断点时不提供继续");
  assert.match(markup, /aria-label="重新生成"/u);
  assert.doesNotMatch(markup, /data-sender="assistant"|技术详情/u);
  assert.doesNotMatch(markup, /已思考|chat-activity|Worked for|assistant-actions|复制回复|更多回复操作/u);
  assert.doesNotMatch(markup, /chat-meta-indicator|1 条记忆|1 个工具|1 个技能/u);
});

test("中断上下文标记不作为用户消息展示", () => {
  const marker = "<turn_aborted>hidden model context</turn_aborted>";
  const turns = buildSessionTimeline([
    { type: "user_message", content: "停止前的请求", messageId: "user-message", time: base.timestamp },
    { type: "turn_interrupted", reason: "interrupted", content: marker, time: "2026-09-11T00:00:01.000Z" },
    { type: "turn_status", status: "cancelled", stopReason: "interrupted", steps: 0, time: "2026-09-11T00:00:02.000Z" }
  ], []);
  assert.equal(turns.length, 1);
  assert.equal(turns[0]?.user, "停止前的请求");
  assert.doesNotMatch(renderTurns(turns), /hidden model context/u);
});

test("后台通知 XML 不进入实时或历史消息界面", () => {
  const notification = "<biny_notification>修复完成。</biny_notification>";
  const historical = buildSessionTimeline([
    { type: "user_message", content: "修复问题", messageId: "user-message", time: base.timestamp },
    { type: "assistant_message", content: `正文内容。\n\n${notification}`, messageId: "assistant-message", time: "2026-09-11T00:00:01.000Z" }
  ], []);
  assert.equal(historical[0]?.assistant, "正文内容。");
  assert.doesNotMatch(renderTurns(historical), /biny_notification|修复完成/u);

  const live = buildSessionTimeline([], [
    { ...base, type: "message.user", messageId: "live-user", content: "修复问题" },
    { ...base, type: "run.started", messageId: "live-assistant", model: { alias: "test", provider: "test", label: "test", reasoning: "" } },
    { ...base, type: "assistant.delta", content: "正文内容。\n\n<bin" },
    { ...base, type: "assistant.delta", content: "y_notification>修复完成。" }
  ]);
  assert.equal(live[0]?.assistant, "正文内容。");
  assert.doesNotMatch(renderTurns(live), /biny_notification|修复完成/u);
});

test("记忆召回降级保留在回合元数据，不占用回复顶部", () => {
  const history: SessionEvent[] = [
    { type: "user_message", content: "检查项目", messageId: "user-message", time: "2026-09-11T00:00:00.000Z" },
    {
      type: "assistant_message",
      content: "已完成检查。",
      messageId: "assistant-message",
      time: "2026-09-11T00:00:10.000Z",
      metadata: { memoryRecallDegraded: "model_mismatch" }
    }
  ];
  const turns = buildSessionTimeline(history, []);
  const completed = turns.find((turn) => turn.memoryRecallDegraded !== undefined);
  assert.ok(completed, "会话时间线必须解析 assistant_message 元数据中的降级原因");
  assert.equal(completed.memoryRecallDegraded, "model_mismatch");
  const markup = renderTurns(turns);
  assert.doesNotMatch(markup, /chat-meta-indicator|记忆召回降级/u);
});

test("历史失败只有请求耗时：不能用总耗时生成思考步骤", () => {
  const markup = renderTurns(buildSessionTimeline([
    { type: "user_message", content: "检查项目", messageId: "user-message", time: base.timestamp },
    { type: "error", message: "Connection timed out", time: failure.timestamp }
  ], []));
  assert.match(markup, /turn-outcome-notice-text">Connection timed out</u, "重启后失败原因仍跟随对应消息");
  assert.doesNotMatch(markup, /data-sender="assistant"/u);
  assert.doesNotMatch(markup, /已思考|Worked for|chat-activity/u);
});

test("部分回复后失败：保留已收到的正文、真实思考和工具结果", () => {
  const turns = buildSessionTimeline([], [
    ...start,
    { ...base, type: "reasoning.delta", content: "先检查项目入口。" },
    { ...base, type: "tool.started", toolCallId: "read", tool: "Read", args: { path: "package.json" } },
    { ...base, type: "tool.completed", toolCallId: "read", tool: "Read", result: { content: "{}" }, durationMs: 20 },
    { ...base, type: "assistant.delta", content: "已读取项目配置。" },
    failure
  ]);
  const markup = renderTurns(turns.map((turn) => ({
    ...turn,
    capabilitySelection: { tools: ["Read"], skills: ["browser"] },
    memoryInjectedCount: 1,
    memoryInjectedSummaries: ["失败轮次不应展示这条记忆"]
  })));
  assert.match(markup, /已读取项目配置。/u);
  assert.match(markup, /chat-activity/u);
  assert.equal(turns[0]?.tools[0]?.status, "success");
  assert.equal(turns[0]?.reasoning, "先检查项目入口。");
  assert.match(markup, /turn-outcome-notice-text">Connection timed out</u);
  assert.match(markup, /复制回复/u);
  assert.doesNotMatch(markup, /chat-meta-indicator|1 条记忆|1 个技能/u);
});

test("实时思考只显示最新一行，代码块等全文在落定并展开后才渲染", () => {
  // 运行中的全文会撑开活动段；投影保持完整，chip 只渲染最新一行，未展开时正文不进入 DOM。
  // 围栏代码的渲染由落定后的展开交互覆盖（tests/thinking-chip-expand.test.ts）。
  const reasoning = `先检查入口。\n\n\`\`\`ts\nconst answer = 42;\n\`\`\`\n${"继续分析。".repeat(140)}`;
  const turns = buildSessionTimeline([], [
    ...start,
    { ...base, type: "reasoning.delta", content: reasoning }
  ]);
  assert.equal(turns[0]?.reasoning, reasoning);
  const markup = renderTurns(turns);
  assert.match(markup, /chat-think-chip is-live/u);
  assert.match(markup, /继续分析。继续分析。/u);
  assert.doesNotMatch(markup, /markdown-code-block|const answer = 42/u);
});

test("仅有工具结果的失败不会补出思考或空助手操作栏", () => {
  const markup = renderTurns(buildSessionTimeline([], [
    ...start,
    { ...base, type: "tool.started", toolCallId: "read", tool: "Read", args: { path: "package.json" } },
    { ...base, type: "tool.completed", toolCallId: "read", tool: "Read", result: { content: "{}" } },
    failure
  ]));
  assert.match(markup, /chat-activity/u);
  assert.match(markup, /turn-outcome-notice-text">Connection timed out</u);
  assert.doesNotMatch(markup, /已思考|Worked for|assistant-actions/u);
});

test("只有工具产出的成功轮次保留活动记录，清单移入更多菜单", () => {
  const markup = renderTurns(buildSessionTimeline([], [
    ...start,
    { ...base, type: "tool.started", toolCallId: "read", tool: "Read", args: { path: "package.json" } },
    { ...base, type: "tool.completed", toolCallId: "read", tool: "Read", result: { content: "{}" } },
    { ...base, type: "run.completed", durationMs: 20 }
  ]));
  assert.doesNotMatch(markup, /chat-meta-indicator/u);
  assert.match(markup, /更多回复操作/u);
  assert.match(markup, /chat-activity/u);
  assert.match(markup, /用了 1 个工具/u);
  assert.doesNotMatch(markup, /条记忆|个技能/u);
});

test("空回复的完成轮次说明没有正文，版本切换器只出现一次", () => {
  const turns = buildSessionTimeline([], [
    ...start,
    { ...base, type: "tool.started", toolCallId: "search", tool: "ToolSearch", args: { query: "桌面应用 UI 操作" } },
    { ...base, type: "tool.failed", toolCallId: "search", tool: "ToolSearch", error: "No matching tools." },
    { ...base, type: "run.completed", durationMs: 1_000 }
  ]).map((turn) => ({ ...turn, assistantMessageId: "assistant-version", versionIndex: 2, versionCount: 3 }));
  const markup = renderTurns(turns);
  assert.match(markup, /本轮已结束，但没有生成回复正文/u);
  assert.equal(markup.match(/message-version-switcher/gu)?.length, 1);
});

test("只有思考、没有正文的可恢复终态保留失败原因", () => {
  const reason = "模型结束响应时没有输出可展示的正文。";
  const turns = buildSessionTimeline([], [
    ...start,
    { ...base, type: "reasoning.delta", content: "先检查一下。" },
    { ...base, type: "reasoning.completed" },
    {
      ...base,
      type: "run.incomplete",
      durationMs: 12_000,
      reason,
      resumable: true,
      stopReason: "provider_error",
      steps: 1
    }
  ]);
  const markup = renderTurns(turns);
  assert.doesNotMatch(markup, /先检查一下。/u);
  assert.match(markup, new RegExp(reason, "u"));
  const expanded = renderToStaticMarkup(createElement(ChatResponseContext, { value: { collapseThinking: false } },
    createElement(ActivitySegment, {
      steps: turns[0]!.steps.filter(step => step.kind === "reasoning"),
      running: false,
      projectId: "project",
      onPreviewFile: noop,
      onOpenExternal: noop,
    })
  ));
  assert.match(expanded, /先检查一下。/u);
});

test("成功回复没有思考内容：展示正文但不凭总耗时补出思考", () => {
  const markup = renderTurns(buildSessionTimeline([
    { type: "user_message", content: "检查项目", time: base.timestamp },
    { type: "assistant_message", content: "检查完成。", time: failure.timestamp }
  ], []));
  assert.match(markup, /检查完成。/u);
  assert.match(markup, /复制回复/u);
  assert.doesNotMatch(markup, /已思考|chat-run-notice/u);
});

test("历史真实思考走事件步骤，缺失思考耗时时不借用整轮耗时", () => {
  const markup = renderTurns(buildSessionTimeline([
    { type: "user_message", content: "检查项目", time: base.timestamp },
    { type: "assistant_message", content: "检查完成。", reasoningContent: "先检查入口。", time: failure.timestamp }
  ], []));
  assert.match(markup, /已思考/u);
  assert.match(markup, /检查完成。/u);
  assert.doesNotMatch(markup, /已思考 12 秒/u);
});

test("停止后不补错误回复，保留真实压缩通知", () => {
  const markup = renderTurns(buildSessionTimeline([], [
    ...start,
    { ...base, type: "context.retrying", attempt: 1, compactedMessages: 10 },
    { ...base, type: "run.cancelled", reason: "Cancelled by user.", durationMs: 1_000 }
  ]));
  assert.doesNotMatch(markup, /Cancelled by user|chat-run-notice/u);
  assert.match(markup, /compaction/u);
  assert.doesNotMatch(markup, /已思考|回复生成失败|Worked for/u);
});

test("运行中保留活动反馈，并禁止重试旧失败消息", () => {
  const running = renderTurns(buildSessionTimeline([], start).map((turn) => ({
    ...turn,
    capabilitySelection: { tools: ["Read"], skills: ["browser"] },
    memoryInjectedCount: 1,
    memoryInjectedSummaries: ["运行中的记忆摘要"]
  })), true);
  assert.match(running, /chat-run-status-label[^>]*>思考中/u);
  assert.doesNotMatch(running, /chat-meta-indicator|1 条记忆|个工具|个技能/u);
  assert.doesNotMatch(running, /chat-run-status-time/u);
  assert.doesNotMatch(running, /chat-activity/u);
  assert.doesNotMatch(running, /回复生成失败|assistant-actions/u);
  const busy = renderTurns(buildSessionTimeline([], [...start, failure]), true);
  assert.doesNotMatch(busy, /aria-label="重新生成"/u);
});

test("空失败版本仍能切回已有的回复版本", () => {
  const turns = buildSessionTimeline([], [...start, failure]);
  const markup = renderTurns(turns.map((turn) => ({ ...turn, assistantMessageId: "failed-version", versionIndex: 2, versionCount: 2 })));
  assert.match(markup, /message-version-switcher/u);
  assert.doesNotMatch(markup, /assistant-actions/u);
});

test("生成错误横幅显示原文、模型和关闭按钮，回合内只保留失败原因", () => {
  const error = "Cannot connect to API: Client network socket disconnected before secure TLS connection was established";
  const markup = renderTurns(buildSessionTimeline([], [...start, { ...failure, error: `${error}\n    at connect (file:///app.js:1)` }]));
  assert.doesNotMatch(markup, /data-sender="assistant"|技术详情|file:\/\/\/app\.js/u);
  assert.match(markup, /turn-outcome-notice-text">Cannot connect to API/u);
  const banner = renderToStaticMarkup(createElement(GenerationErrorBanner, { error, model: "test-model", onDismiss: noop }));
  assert.match(banner, /role="alert"/u);
  assert.match(banner, /生成错误/u);
  assert.match(banner, /Cannot connect to API/u);
  assert.match(banner, /模型 test-model/u);
  assert.match(banner, /关闭错误提示/u);
  assert.doesNotMatch(banner, /重试<|技术详情|复制错误|请检查/u);
});

test("错误横幅保留原文解释，去掉重复行和堆栈", () => {
  const banner = renderToStaticMarkup(createElement(GenerationErrorBanner, {
    error: "自定义服务错误\n自定义服务错误\n    at internalFunction (file:///app.js:1)", onDismiss: noop
  }));
  assert.equal(banner.match(/自定义服务错误/gu)?.length, 1);
  assert.doesNotMatch(banner, /internalFunction/u);
});

test("工具结果未知后回合停止：实时与历史保留同一工具原因", () => {
  const operationId = "op_test";
  const reason = "原生服务拒绝输入参数";
  const stop = `Cannot continue: tool ComputerAction (${operationId}) has an unknown side effect. Inspect its outcome before retrying.`;
  const result = { status: "unknown", error: reason };
  const live = buildSessionTimeline([], [
    ...start,
    { ...base, type: "tool.started", toolCallId: "action", tool: "ComputerAction", args: {} },
    { ...base, type: "tool.completed", toolCallId: "action", tool: "ComputerAction", result, executionStatus: "unknown", operationId },
    { ...failure, error: stop }
  ])[0]!;
  const history = buildSessionTimeline([
    { type: "user_message", content: "检查项目", messageId: "user-message", time: base.timestamp },
    { type: "tool_call", tool: "ComputerAction", toolCallId: "action", args: {}, time: base.timestamp },
    { type: "tool_result", tool: "ComputerAction", toolCallId: "action", result, executionStatus: "unknown", operationId, time: base.timestamp },
    { type: "error", message: stop, time: base.timestamp },
    { type: "turn_status", status: "failed", stopReason: "provider_error", steps: 1, summary: stop, time: base.timestamp }
  ], [])[0]!;
  assert.equal(live.tools[0]?.error, reason);
  assert.equal(history.tools[0]?.error, reason);
});

test("回合结束后的技能提取和建议通知不会截断已保存的回复和工具记录", () => {
  const history: SessionEvent[] = [
    { type: "user_message", content: "处理任务", messageId: "user", time: base.timestamp, runtime: { eventId: "one", eventSeq: 1, runId: "run" } },
    { type: "tool_call", tool: "Read", toolCallId: "read", args: {}, time: base.timestamp, runtime: { eventId: "two", eventSeq: 2, runId: "run" } },
    { type: "tool_result", tool: "Read", toolCallId: "read", result: { content: "已读取" }, time: base.timestamp, runtime: { eventId: "three", eventSeq: 3, runId: "run" } },
    { type: "assistant_message", content: "任务完成。", time: base.timestamp, runtime: { eventId: "four", eventSeq: 4, runId: "run" } },
    { type: "turn_status", status: "completed", steps: 1, time: base.timestamp, runtime: { eventId: "five", eventSeq: 5, runId: "run" } }
  ];
  const notifications: AgentHostEvent[] = [
    { ...base, type: "skill_extraction.updated", stage: "skipped" },
    { ...base, type: "recipe.ready", recipe: { id: "thread-to-workflow", title: "工作流", description: "建议", slots: [], extractPrompt: "提取" } }
  ];
  for (const notification of notifications) {
    const projector = createSessionTimelineProjector();
    for (const turns of [buildSessionTimeline(history, [notification]), projector.update({ sessionId: "session", events: history, liveEvents: [notification] })]) {
      assert.equal(turns.length, 1);
      assert.equal(turns[0]?.assistant, "任务完成。");
      assert.equal(turns[0]?.tools.length, 1);
      assert.equal(turns[0]?.status, "completed");
    }
  }
});

test("失败后正常再发一条消息：保留两条用户消息，第一条标明失败，不插入失败助手消息", () => {
  const markup = renderTurns(buildSessionTimeline([], [
    ...start, failure,
    { ...base, runId: "next-run", type: "message.user", messageId: "next-user", content: "再试一次" },
    { ...base, runId: "next-run", type: "reasoning.started", phase: "initial" }
  ]), true);
  assert.match(markup, /检查项目/u);
  assert.match(markup, /再试一次/u);
  assert.ok(markup.indexOf("Connection timed out") > markup.indexOf("检查项目") && markup.indexOf("Connection timed out") < markup.indexOf("再试一次"),
    "失败原因紧跟失败的那条消息，重发后仍能看出两条消息的关系");
  assert.doesNotMatch(markup, /生成错误|>重试<\/button>/u, "新回合运行中不提供旧回合重试");
  assert.equal(markup.match(/data-sender="assistant"/gu)?.length, 1, "仅新一轮活动占用助手区域");
});

for (const [stage, label] of [["memory", "正在检索记忆"], ["skills", "正在分析 Skill"], ["tools", "正在分析工具"], ["workspace", "思考中"], ["waiting", "思考中"]] as const) {
  test(`展示有效准备阶段，省略工作区与模型等待提示：${stage}`, () => {
    const events: AgentHostEvent[] = [start[0]!, { ...base, type: "preparation.updated", stage }];
    const turns = buildSessionTimeline([], events);
    assert.equal(turns[0]?.preparationStage, stage, "展示精简不改写运行事件投影");
    const markup = renderTurns(turns, true);
    assert.match(markup, new RegExp(`role="status"[^>]*>${label.replace(/\./gu, "\\.")}`, "u"));
    assert.doesNotMatch(markup, /正在准备 workspace|正在等待模型|Sketching things out/u);
    assert.equal((markup.match(/chat-run-status-orb/gu) ?? []).length, 1);
    const ready = buildSessionTimeline([], [...events, { ...base, type: "preparation.updated", stage: "ready" }]);
    assert.equal(ready[0]?.preparationStage, undefined);
    assert.match(renderTurns(ready, true), /role="status"[^>]*>思考中/u);
    const failed = buildSessionTimeline([], [...events, failure]);
    assert.equal(failed[0]?.preparationStage, undefined);
    assert.doesNotMatch(renderTurns(failed), /chat-run-status/u);
    const cancelled = buildSessionTimeline([], [...events, { ...base, type: "run.cancelled", reason: "Stopped", durationMs: 1_000 }]);
    assert.doesNotMatch(renderTurns(cancelled), /chat-run-status/u);
  });
}

test("临时发送投影接入真实用户消息后，思考提示和尺寸保持一致且不重复消息", () => {
  const pending = { id: "pending", messageId: "user-message", content: "检查项目" };
  for (const turns of [[], buildSessionTimeline([], start.slice(0, 1)), buildSessionTimeline([], start)]) {
    const markup = renderTurns(turns, true, undefined, pending);
    assert.match(markup, /role="status"[^>]*>思考中/u);
    assert.doesNotMatch(markup, /Sketching things out|is-following/u);
    assert.match(markup, /<canvas(?=[^>]*class="chat-run-status-orb")(?=[^>]*style="width:16px;height:16px)[^>]*>/u);
    assert.equal((markup.match(/data-sender="user"/gu) ?? []).length, 1);
    assert.equal((markup.match(/chat-run-status-orb/gu) ?? []).length, 1);
  }
});

test("实际压缩上下文仍显示独立进度，完成后回到统一思考反馈", () => {
  const events: AgentHostEvent[] = [start[0]!, { ...base, type: "preparation.updated", stage: "compacting" }];
  assert.match(renderTurns(buildSessionTimeline([], events), true), /正在压缩上下文/u);
  const ready = buildSessionTimeline([], [...events, { ...base, type: "preparation.updated", stage: "ready" }]);
  assert.doesNotMatch(renderTurns(ready, true), /正在压缩上下文/u);
  assert.match(renderTurns(ready, true), /role="status"[^>]*>思考中/u);
});

test("残留准备状态不能覆盖正文、思考、工具或待授权反馈", () => {
  const activeEvents: AgentHostEvent[] = [
    { ...base, type: "reasoning.delta", content: "正在检查配置" },
    { ...base, type: "assistant.delta", content: "开始检查" },
    { ...base, type: "tool.started", toolCallId: "read", tool: "Read", args: { path: "package.json" } }
  ];
  for (const event of activeEvents) {
    for (const preparationStage of ["memory", "skills", "tools", "workspace", "waiting"] as const) {
      const turns = buildSessionTimeline([], [...start, event]).map((turn) => ({ ...turn, preparationStage }));
      assert.match(renderTurns(turns), /aria-hidden="true" class="chat-run-status[^"<>]*is-suppressed/u);
    }
  }
  const turn = buildSessionTimeline([], start)[0]!;
  assert.match(renderTurns([{ ...turn, status: "waiting_permission", preparationStage: "waiting" }]), /aria-hidden="true" class="chat-run-status[^"<>]*is-suppressed/u);
});

test("等待首个增量、思考增量、工具执行及工具间空档都有准确状态", () => {
  const events = [...start];
  let markup = renderTurns(buildSessionTimeline([], events));
  assert.match(markup, /chat-run-status-label[^>]*>思考中/u);
  assert.doesNotMatch(markup, /已思考/u);
  events.push({ ...base, type: "reasoning.delta", content: "检查配置" });
  markup = renderTurns(buildSessionTimeline([], events));
  assert.match(markup, /思考中/u);
  assert.match(markup, /继续推进中/u);
  assert.doesNotMatch(markup, /已思考/u);
  events.push({ ...base, type: "tool.started", toolCallId: "read", tool: "Read", args: { path: "package.json" } });
  markup = renderTurns(buildSessionTimeline([], events));
  assert.match(markup, /探索中/u);
  assert.match(markup, /is-suppressed/u);
  events.push({ ...base, type: "tool.completed", toolCallId: "read", tool: "Read", result: { content: "{}" } });
  markup = renderTurns(buildSessionTimeline([], events));
  assert.match(markup, /role="status"[^>]*>继续推进中/u);
  assert.doesNotMatch(markup, /is-suppressed/u);
  events.push({ ...base, type: "assistant.delta", content: "配置检查完成" });
  markup = renderTurns(buildSessionTimeline([], events));
  const dom = new JSDOM(markup);
  assert.match(dom.window.document.body.textContent ?? "", /配置检查完成/u);
  dom.window.close();
  assert.match(markup, /is-suppressed/u);
  events.push({ ...base, type: "run.cancelled", reason: "Stopped", durationMs: 1_000 });
  assert.doesNotMatch(renderTurns(buildSessionTimeline([], events)), /chat-run-status|思考中|探索中|继续推进中/u);
});

test("待授权状态让位给授权卡片，终态移除运行反馈", () => {
  const turn = buildSessionTimeline([], start)[0]!;
  assert.match(renderTurns([{ ...turn, status: "waiting_permission" }]), /aria-hidden="true" class="chat-run-status[^"<>]*is-suppressed/u);
  for (const status of ["completed", "failed", "cancelled"] as const) {
    assert.doesNotMatch(renderTurns([{ ...turn, status }]), /chat-run-status/u);
  }
});

test("实时内容接管反馈，空档显示等待，较早活动段不再自动展开", () => {
  const events: AgentHostEvent[] = [...start, { ...base, type: "reasoning.delta", content: "第一段思考" }];
  let html = renderTurns(buildSessionTimeline([], events));
  assert.match(html, /role="status">思考中/u);
  assert.match(html, /aria-hidden="true" class="chat-run-status[^"<>]*is-suppressed/u);
  events.push({ ...base, type: "reasoning.completed" });
  html = renderTurns(buildSessionTimeline([], events));
  assert.match(html, /role="status"[^>]*>继续推进中/u);
  assert.doesNotMatch(html, /is-suppressed/u);
  // 助手说明隔开两段活动，只有最后一段自动跟随。
  events.push({ ...base, type: "assistant.delta", content: "接下来检查文件" });
  events.push({ ...base, type: "tool.started", toolCallId: "read", tool: "Read", args: { path: "package.json" } });
  html = renderTurns(buildSessionTimeline([], events));
  const sections = [...html.matchAll(/<section class="chat-activity[^>]+>/gu)].map((match) => match[0]);
  assert.equal(sections.length, 2);
  assert.doesNotMatch(sections[0]!, /is-open|data-running/u);
  assert.match(sections[1]!, /is-open.*data-running="true"/u);
  assert.match(html, /is-suppressed/u);
});

test("正文流结束但轮次未结束时恢复等待反馈，下一次输出接管", () => {
  const events: AgentHostEvent[] = [...start,
    { ...base, type: "assistant.delta", content: "准备检查入口" },
    { ...base, type: "assistant.completed", content: "准备检查入口" }
  ];
  let html = renderTurns(buildSessionTimeline([], events));
  assert.match(html, /role="status"[^>]*>继续推进中/u);
  assert.doesNotMatch(html, /with-streaming-cursor|is-suppressed/u);
  events.push({ ...base, type: "assistant.delta", content: "入口已经确认" });
  html = renderTurns(buildSessionTimeline([], events));
  assert.match(html, /is-suppressed/u);
  assert.equal((html.match(/with-streaming-cursor/gu) ?? []).length, 1);
});

test("messageId 对齐不受时间戳偏差影响：同一回合不渲染两遍", () => {
  // 真实回归场景：实时 message.user 的时间戳晚于落盘时间（时钟偏差/事件重发），
  // 旧的内容+时间匹配会失配，历史副本和实时副本各渲染一遍。
  const history: SessionEvent[] = [
    { type: "user_message", content: "构建一个harness agent", messageId: "user-message", time: "2026-09-18T03:34:07.000Z" },
    { type: "tool_call", tool: "Write", args: { path: "harness/errors.py" }, toolCallId: "call-1", time: "2026-09-18T03:38:14.000Z", runtime: { eventId: "e2", eventSeq: 2, runId: "run" } }
  ];
  const live: AgentHostEvent[] = [
    { ...base, timestamp: "2026-09-18T03:38:00.000Z", type: "message.user", messageId: "user-message", content: "构建一个harness agent" },
    { ...base, timestamp: "2026-09-18T03:38:20.000Z", type: "tool.started", toolCallId: "call-2", tool: "Write", args: { path: "harness/llm.py" } }
  ];
  const turns = buildSessionTimeline(history, live);
  assert.equal(turns.length, 1);
  assert.equal(turns[0]?.user, "构建一个harness agent");
  assert.deepEqual(turns[0]?.tools.map((tool) => tool.id), ["call-2"], "落盘的工具调用由实时流接管，不重复出现");
});

test("实时流丢失 message.user 锚点时按 runId 截断，用户气泡保留在历史段", () => {
  const history: SessionEvent[] = [
    { type: "user_message", content: "构建一个harness agent", messageId: "user-message", time: "2026-09-18T03:34:07.000Z", runtime: { eventId: "e1", eventSeq: 1, runId: "run" } },
    { type: "tool_call", tool: "Write", args: { path: "harness/errors.py" }, toolCallId: "call-1", time: "2026-09-18T03:38:14.000Z", runtime: { eventId: "e2", eventSeq: 2, runId: "run" } }
  ];
  // 草稿首发的头部事件被丢掉后，实时流里没有 message.user，只剩工具事件能证明 runId 归属。
  const live: AgentHostEvent[] = [
    { ...base, type: "tool.started", toolCallId: "call-2", tool: "Write", args: { path: "harness/llm.py" } },
    { ...base, type: "tool.completed", toolCallId: "call-2", tool: "Write", result: { status: "succeeded" } }
  ];
  const turns = buildSessionTimeline(history, live);
  assert.deepEqual(turns.flatMap((turn) => turn.tools.map((tool) => tool.id)), ["call-2"], "runId 对齐截断后工具调用不重复出现");
  assert.equal(turns[0]?.user, "构建一个harness agent");
  assert.equal(turns[1]?.user, "");
});

test("回合状态停在 idle 时由 runtime 活动 run 兜底，不渲染完成态操作栏", () => {
  // message.user 和 run.started 都被丢掉时，live 回合状态停在 idle；没有兜底就会按完成态渲染操作行和产出卡。
  const turn = buildSessionTimeline([], [
    { ...base, type: "reasoning.started", phase: "initial" },
    { ...base, type: "tool.started", toolCallId: "read", tool: "Read", args: { path: "package.json" } },
    { ...base, type: "tool.completed", toolCallId: "read", tool: "Read", result: { content: "{}" } },
    { ...base, type: "assistant.delta", content: "检查完成" }
  ])[0]!;
  assert.equal(turn.status, "idle");
  const stale = renderTurns([{ ...turn, assistant: "检查完成" }]);
  assert.match(stale, /assistant-actions/u);
  const live = renderTurns([{ ...turn, assistant: "检查完成" }], false, "run");
  assert.doesNotMatch(live, /assistant-actions/u);
  assert.match(live, /chat-run-status/u);
  // runtime 报告的 run 已结束（未传 runtimeActiveRunId）时恢复原判断。
  assert.match(renderTurns([{ ...turn, assistant: "检查完成", status: "completed" }]), /assistant-actions/u);
});


test("external Agent history keeps its content but exposes no unsupported rewrite actions", () => {
  const turns = buildSessionTimeline([
    { type: "user_message", messageId: "acp-user", content: "External task" },
    { type: "assistant_message", content: "External result" }
  ], []);
  const normal = renderTurns(turns);
  assert.match(normal, /aria-label="重新生成"/u);
  const external = renderTurns(turns, false, undefined, undefined, true);
  assert.match(external, /External result/u);
  assert.doesNotMatch(external, /aria-label="重新生成"|aria-label="编辑消息"/u);
});

test("执行中的公开正文完整保留 Markdown，并按两次工具阶段逐步展示", () => {
  const projector = createSessionTimelineProjector();
  const events: AgentHostEvent[] = [{ ...base, type: "message.user", messageId: "interleaved-user", content: "检查两个目录" }];
  const first = `## 先检查入口\n\n${"需要核对入口与配置。".repeat(40)}\n\n**第一阶段尾部**`;
  const second = "入口已确认。\n\n| 目录 | 状态 |\n| --- | --- |\n| src | 已读取 |";
  const project = () => projector.update({ sessionId: "session", events: [], liveEvents: events });
  events.push({ ...base, type: "assistant.delta", content: first.slice(0, 18) });
  assert.equal(project()[0]?.steps.find(step => step.kind === "assistant")?.content, first.slice(0, 18));
  events.push({ ...base, type: "assistant.delta", content: first.slice(18) });
  events.push({ ...base, type: "tool.input", toolCallId: "entry", tool: "Read", args: { path: "src/index.ts" } });
  events.push({ ...base, type: "tool.started", toolCallId: "entry", tool: "Read", args: { path: "src/index.ts" } });
  let turns = project();
  assert.deepEqual(turns[0]?.steps.filter(step => step.kind === "assistant").map(step => step.content), [first]);
  let dom = new JSDOM(renderTurns(turns, true, "run"));
  try {
    assert.equal(dom.window.document.querySelector(".execution-assistant-step h2")?.textContent, "先检查入口");
    assert.equal(dom.window.document.querySelector(".execution-assistant-step strong")?.textContent, "第一阶段尾部");
    assert.equal(dom.window.document.querySelectorAll(".chat-activity").length, 1);
  } finally { dom.window.close(); }
  events.push({ ...base, type: "tool.completed", toolCallId: "entry", tool: "Read", result: { content: "entry" } });
  events.push({ ...base, type: "assistant.delta", content: second });
  turns = project();
  assert.equal(turns[0]?.status, "running");
  assert.equal(turns[0]?.steps.findLast(step => step.kind === "assistant")?.content, second, "第二阶段正文须在轮次结束前出现");
  events.push({ ...base, type: "tool.started", toolCallId: "config", tool: "Read", args: { path: "package.json" } });
  events.push({ ...base, type: "tool.completed", toolCallId: "config", tool: "Read", result: { content: "config" } });
  events.push({ ...base, type: "assistant.delta", content: "两个目录检查完成。" });
  events.push({ ...base, type: "assistant.completed", content: "两个目录检查完成。" });
  events.push({ ...base, type: "run.completed", durationMs: 100 });
  turns = project();
  assert.deepEqual(turns[0]?.steps.map(step => step.kind), ["assistant", "tool", "assistant", "tool", "assistant"]);
  assert.deepEqual(turns[0]?.steps.filter(step => step.kind === "assistant").map(step => step.content), [first, second, "两个目录检查完成。"]);
  dom = new JSDOM(renderTurns(turns));
  try {
    const entries = [...dom.window.document.querySelector(".execution-timeline")!.children];
    assert.deepEqual(entries.map(element => element.classList.contains("chat-activity") ? "tools" : "text"), ["text", "tools", "text", "tools", "text"]);
    assert.equal(entries[2]?.querySelector("table td")?.textContent, "src");
    assert.equal(dom.window.document.querySelectorAll(".with-streaming-cursor").length, 0);
  } finally { dom.window.close(); }
});

for (const versioned of [false, true]) {
  test(`历史回放完整保留工具间正文，长公共前缀不吞掉后续阶段（${versioned ? "版本化" : "旧格式"}）`, () => {
    const common = `## 检查进展\n\n${"已核对目录中的公开文件。".repeat(35)}`;
    const first = `${common}\n\n**入口已确认**`;
    const second = `${common}\n\n**配置已确认**`;
    const history: SessionEvent[] = [
      { type: "user_message", messageId: "history-user", content: "检查两个目录", time: base.timestamp },
      { type: "tool_call", tool: "Read", toolCallId: "entry", args: {}, assistantContent: `${first}\n<biny_notification>后台通知</biny_notification>`, time: base.timestamp },
      { type: "tool_call", tool: "Read", toolCallId: "entry-extra", args: {}, assistantContent: first, time: base.timestamp },
      { type: "tool_result", tool: "Read", toolCallId: "entry", result: { content: "entry" }, time: base.timestamp },
      { type: "tool_result", tool: "Read", toolCallId: "entry-extra", result: { content: "entry extra" }, time: base.timestamp },
      { type: "tool_call", tool: "Read", toolCallId: "config", args: {}, assistantContent: second, time: base.timestamp },
      { type: "tool_result", tool: "Read", toolCallId: "config", result: { content: "config" }, time: base.timestamp },
      { type: "assistant_message", content: "检查完成。", messageId: "history-answer", slotId: versioned ? "history-user" : undefined, replyToMessageId: versioned ? "history-user" : undefined, time: base.timestamp }
    ];
    const turns = buildSessionTimeline(history, []);
    assert.deepEqual(turns[0]?.steps.filter(step => step.kind === "assistant").map(step => step.content), [first, second, "检查完成。"]);
    assert.deepEqual(createSessionTimelineProjector().update({ sessionId: "history", events: history, liveEvents: [] }), turns);
    const dom = new JSDOM(renderTurns(turns));
    try {
      assert.deepEqual([...dom.window.document.querySelectorAll(".execution-assistant-step strong")].map(element => element.textContent), ["入口已确认", "配置已确认"]);
      assert.equal(dom.window.document.querySelectorAll(".chat-activity").length, 2);
      assert.doesNotMatch(dom.window.document.body.textContent ?? "", /后台通知|biny_notification/u);
    } finally { dom.window.close(); }
  });
}

test("非暂停的可恢复中断在最后一个回合下提供继续，暂停交给输入框", () => {
  const recovery = { canContinue: true, message: "上次任务已中断，已保存的进度可以继续。", paused: false };
  const render = (turns: TimelineTurn[], options: { recovery?: typeof recovery; thinking?: boolean } = {}): string => renderToStaticMarkup(createElement(MessageTimeline, {
    sessionId: "session", projectId: "project", turns, thinking: options.thinking ?? false,
    recovery: options.recovery, onResume: noopAsync,
    onPreviewFile: noop, onOpenExternal: noop, onReferenceMessage: noop, onShowMessageReferences: noop,
    onAddQuoteToConversation: noopAsync, onResolvePermission: noopAsync, onRetry: noopAsync,
    onSwitchVersion: noopAsync, onEditRequest: noop, onCreateBranch: noop, onRollbackFiles: noop
  }));
  const tool: AgentHostEvent[] = [
    { ...base, type: "tool.started", toolCallId: "read", tool: "Read", args: { path: "package.json" } },
    { ...base, type: "tool.completed", toolCallId: "read", tool: "Read", result: { content: "{}" }, durationMs: 20 }
  ];
  const progressed = render(buildSessionTimeline([], [...start, ...tool, failure]), { recovery });
  assert.match(progressed, />继续<\/button>/u, "已有工具进度的失败可以保留进度继续");
  assert.match(progressed, />重试<\/button>/u);

  const empty = render(buildSessionTimeline([], [...start, failure]), { recovery });
  assert.doesNotMatch(empty, />继续<\/button>/u, "没有进度时继续等同重试，只保留重试");
  assert.match(empty, />重试<\/button>/u);

  assert.doesNotMatch(render(buildSessionTimeline([], [...start, ...tool, failure]), { recovery: { ...recovery, paused: true } }), />继续<\/button>/u,
    "用户暂停由输入框的继续按钮承接");
  assert.doesNotMatch(render(buildSessionTimeline([], [...start, ...tool, failure]), { recovery: { ...recovery, canContinue: false } }), />继续<\/button>/u);
  assert.doesNotMatch(render(buildSessionTimeline([], [...start, ...tool, failure]), { recovery, thinking: true }), />继续<\/button>|>重试<\/button>/u);

  // 进程中断没有终态：用断点给出的原因说明，并提供继续。
  const crashed = render(buildSessionTimeline([
    { type: "user_message", content: "检查项目", messageId: "user-message", time: base.timestamp },
    { type: "tool_call", tool: "Read", toolCallId: "read", args: { path: "package.json" }, time: base.timestamp },
    { type: "tool_result", tool: "Read", toolCallId: "read", result: { content: "{}" }, time: base.timestamp }
  ], []), { recovery });
  assert.match(crashed, /turn-outcome-notice-text">上次任务已中断，已保存的进度可以继续。</u);
  assert.match(crashed, />继续<\/button>/u);
  assert.doesNotMatch(crashed, />重试<\/button>/u);

  const earlier = render(buildSessionTimeline([], [
    ...start, ...tool, failure,
    { ...base, runId: "next-run", type: "message.user", messageId: "next-user", content: "再试一次" },
    { ...base, runId: "next-run", type: "run.completed", durationMs: 1, stopReason: "model_stop", steps: 1 }
  ]), { recovery });
  assert.equal(earlier.match(/>继续<\/button>/gu)?.length, 1, "只有最后一个回合承接继续");
  assert.ok(earlier.lastIndexOf(">继续</button>") > earlier.indexOf("再试一次"));
});
