import type { AttachmentReference } from "../../attachments/store.js";
import { splitAttachmentReferences } from "../../attachments/references.js";
import { projectWorkCheckInput, projectWorkFixInput, projectWorkNextInput, projectWorkSummaryInput } from "../../runtime/projectWork.js";
import type { AgentPermissionEventRequest } from "../../runtime/agentEvents.js";
import { summarizeToolOptimizations } from "../../session/toolOptimization.js";
import {
  activityToolRow, buildUsageDetailRows, finishReasonTone, formatDuration, generationErrorSummary, parseCompactionNotice, turnMetrics, unknownToolOutcome, type FinishReasonTone
} from "../../presentation/chatModel.js";
import { markdownPlainText } from "../../presentation/markdownPlainText.js";
import { executionEntries, singleThinkingSeconds } from "../../presentation/activityGroup.js";
import { fileResourceLocation } from "../../presentation/fileResourceLocation.js";
import { skillActivities } from "../../presentation/skillActivity.js";
import {
  listChangedFiles, type TimelineNotice, type TimelineStep, type TimelineTool, type TimelineToolStep, type TimelineTurn
} from "../../presentation/sessionTimeline.js";
import { subagentColor, subagentDisplayName, subagentFailurePresentation, subagentStatusLabel, subagentTaskRunId } from "../../presentation/subagentPresentation.js";
import {
  activityOf, describePermission, permissionView, questionView, type BridgeActivity, type BridgePermission, type BridgeQuestion
} from "./activityRows.js";

export interface BridgeAttachment {
  name: string;
  path: string;
  mimeType: string;
  size: number;
}

/** 一行从哪一层开始：回合、回合内的区块、回复内的部分、执行过程内的步骤。界面据此留间距。 */
export type BridgeRowLevel = "turn" | "section" | "part" | "step";

export interface BridgeUserMessage {
  text: string;
  attachments?: BridgeAttachment[];
  messageId?: string;
  time?: string;
  label?: string;
  /** 回合中途插入的消息没有操作栏。 */
  inline?: true;
  retry?: string;
}

export interface BridgeTask {
  id: string;
  taskRunId?: string;
  deferred?: boolean;
  recorded?: string;
  failure?: string;
  title: string;
  name?: string;
  color: string;
  status: string;
  statusLabel: string;
  permission?: BridgePermission;
}

export interface BridgeTurnActions {
  messageId?: string;
  time?: string;
  duration?: string;
  hasContent: boolean;
  usage: { label: string; value: string }[];
  finish?: { reason: string; tone: FinishReasonTone };
  tools: string[];
  skills: string[];
  memory?: string;
  /** 这一轮实际放进上下文的长期记忆。 */
  usedMemories?: string[];
  version?: { index: number; count: number };
  retry?: string;
  /** 后台贴回来的结论：时间已经写在来源那一行，操作栏收紧。 */
  notice?: true;
}

export interface BridgeRunStatus {
  label: string;
  orb: "searching" | "shaping" | "connecting" | "weaving" | "solving" | "working";
  following: boolean;
  /** 已有步骤在进行，保留占位但不显示。 */
  suppressed: boolean;
}

/** 主动说的话下面的一行：快捷回应、为什么现在说，以及「少说这类」。 */
export interface BridgePersonalNote {
  why?: string;
  /** 「少说这类」指的是哪一类。 */
  topic: string;
  /** 只有最后一轮才有：你接着说过话之后，这些回应就过时了。 */
  replies?: string[];
}

/** 不是由用户消息开头的一轮从哪里来：后台贴回来的结论，或在这条会话里定时触发的一轮。 */
export type BridgeLabelSource = TimelineNotice["kind"] | "schedule" | "check";

export type BridgeRowContent =
  | { kind: "label"; text: string; time?: string; tip?: string; source: BridgeLabelSource; sourceId?: string }
  | { kind: "user"; user: BridgeUserMessage }
  | { kind: "reply"; reply: { messageId: string; text: string } }
  | { kind: "activity"; activity: BridgeActivity }
  | { kind: "assistant"; text: string; done: boolean; messageId?: string }
  | { kind: "task"; task: BridgeTask }
  | { kind: "work"; work: HandedWork }
  | { kind: "project"; project: { projectId: string; name: string } }
  | { kind: "note"; note: BridgePersonalNote }
  | { kind: "question"; question: BridgeQuestion; permission?: BridgePermission }
  | { kind: "permission"; permission: BridgePermission }
  | { kind: "compaction"; compaction: { title: string; summary?: string } }
  | { kind: "empty" }
  | { kind: "status"; status: BridgeRunStatus }
  | { kind: "files"; files: { path: string; description: string; location?: string; add?: number; del?: number }[] }
  | { kind: "reactions"; messageId: string }
  | { kind: "actions"; actions: BridgeTurnActions }
  | { kind: "outcome"; outcome: { text: string; canContinue: boolean; retry?: string } }
  | { kind: "saved"; saved: { messages: { id: string; label: string; text: string; attachments: { name: string; path: string }[] }[] } }
  | { kind: "steering"; messages: { id: string; text: string }[] }
  | { kind: "versions"; messageId: string; version: { index: number; count: number } };

export type BridgeRow = { key: string; turn: string; level: BridgeRowLevel } & BridgeRowContent;

/** Host 当前的运行事实。适配器重启后磁盘历史里没有这些，靠它恢复进行中的回合。 */
export interface BridgeRunState {
  runId: string;
  messageId?: string;
  permission?: { requestId: string; request: AgentPermissionEventRequest };
}

export interface BridgeTimelineContext {
  sessionId: string;
  readOnly: boolean;
  run?: BridgeRunState;
  /** 可以接着执行时的说明，只用在最后一轮。 */
  resume?: string;
}

const levels: Record<BridgeRowLevel, number> = { turn: 0, section: 1, part: 2, step: 3 };

class RowWriter {
  readonly rows: BridgeRow[] = [];
  private pending: BridgeRowLevel;

  constructor(readonly turn: string, first: BridgeRowLevel) {
    this.pending = first;
  }

  /** 进入一层但还没有内容；下一行从更靠外的那层算起。 */
  enter(level: BridgeRowLevel): void {
    if (levels[level] < levels[this.pending]) this.pending = level;
  }

  push(level: BridgeRowLevel, key: string, content: BridgeRowContent): void {
    this.enter(level);
    this.rows.push({ key: `${this.turn}/${key}`, turn: this.turn, level: this.pending, ...content });
    this.pending = "step";
  }
}

export function buildTimelineRows(turns: readonly TimelineTurn[], cache: WeakMap<TimelineTurn, BridgeRow[]>, context: BridgeTimelineContext): BridgeRow[] {
  const { run } = context;
  const rows = turns.flatMap((turn, index) => {
    const cached = cache.get(turn);
    if (cached) return cached;
    const last = index === turns.length - 1;
    const active = last && run !== undefined && (run.messageId === undefined || run.messageId === turn.userMessageId) ? run : undefined;
    const built = turnRows(turn, context, active, last ? context.resume : undefined, last && !context.readOnly);
    // 最后一轮的运行状态和继续入口取决于它是不是末轮，不缓存。
    if (!last) cache.set(turn, built);
    return built;
  });
  // 回合还没建立时先给出进行中的提示。
  if (run && !rows.some((row) => row.kind === "status")) rows.push({ key: "run/status", turn: "run", level: "turn", kind: "status", status: runStatus() });
  return rows;
}

export function timelineTurnKey(turn: TimelineTurn): string {
  return turn.userMessageId ?? turn.id;
}

export function turnText(turn: TimelineTurn | undefined, side: "user" | "assistant", format: "markdown" | "plain"): string | undefined {
  if (!turn) return undefined;
  const content = side === "assistant" ? turn.assistant : splitAttachmentReferences(turn.user).text;
  return format === "plain" ? markdownPlainText(content) : content;
}

export function visibleSteps(turn: TimelineTurn): TimelineStep[] {
  return turn.steps.filter((step) => step.kind === "reasoning" ? step.notice ?? step.content.trim() : step.kind === "assistant" ? step.content.trim() : true);
}

/** 项目里的事自动触发的几种回合：输入换成你看得懂的说法。 */
const projectWorkLabels = new Map([
  [projectWorkCheckInput, "对照你的要求检查"], [projectWorkNextInput, "上一步做完了，接着安排"], [projectWorkSummaryInput, "都做完了"], [projectWorkFixInput, "PR 的检查没过，自己修"]
]);

function turnRows(turn: TimelineTurn, context: BridgeTimelineContext, active: BridgeRunState | undefined, resume: string | undefined, last: boolean): BridgeRow[] {
  const writer = new RowWriter(timelineTurnKey(turn), "turn");
  if (turn.recoveryOnly) {
    writer.push("section", "saved", savedMessages(turn));
    return writer.rows;
  }
  const running = active !== undefined || turn.status === "running" || turn.status === "waiting_permission";
  const retry = turn.user ? turn.assistantMessageId ?? turn.userMessageId : undefined;
  if (turn.notice) writer.push("section", "notice", { kind: "label", ...noticeLabel(turn.notice), time: turn.timestamp, source: turn.notice.kind, sourceId: turn.notice.sourceId });
  else if (turn.automated && projectWorkLabels.has(turn.user)) writer.push("section", "auto", { kind: "label", text: projectWorkLabels.get(turn.user)!, time: turn.timestamp, source: "check" });
  else if (turn.automated) writer.push("section", "auto", { kind: "label", text: "定时触发", time: turn.timestamp, tip: turn.user, source: "schedule" });
  else if (turn.user || turn.userAttachments?.length) {
    const { text, attachments } = splitAttachmentReferences(turn.user);
    writer.push("section", "user", { kind: "user", user: {
      text, attachments: attachmentViews(turn.userAttachments?.length ? turn.userAttachments : attachments), messageId: turn.userMessageId, time: turn.timestamp,
      label: turn.userSteering ? "↳ 补充本轮" : undefined, retry
    } });
  }

  const steps = visibleSteps(turn);
  const hasText = turn.assistant.trim().length > 0;
  writer.enter("section");
  if (turn.notice?.replyTo) writer.push("part", "reply", { kind: "reply", reply: turn.notice.replyTo });
  executionRows(writer, steps, {
    running, readOnly: context.readOnly, sessionId: context.sessionId, messageId: turn.assistantMessageId, activeRunId: active?.runId,
    summaryReady: turn.status === "completed", thinkingSeconds: singleThinkingSeconds(steps, turn.reasoningDurationMs)
  });
  if (!running && turn.status === "completed" && !hasText && !steps.some((step) => step.kind === "reasoning" && step.notice === "compaction")) writer.push("part", "empty", { kind: "empty" });
  if (!steps.some((step) => step.kind === "assistant") && turn.assistant) {
    writer.push("part", "t0", { kind: "assistant", text: turn.assistant, done: !running, messageId: turn.assistantMessageId });
  }
  if (running) {
    const waiting = active?.permission;
    if (waiting && !context.readOnly && !turn.tools.some((tool) => tool.permission?.requestId === waiting.requestId)) {
      writer.push("part", `p:${waiting.requestId}`, { kind: "permission", permission: describePermission(waiting.requestId, waiting.request) });
    }
    writer.push("part", "status", { kind: "status", status: runStatus(turn) });
    if (turn.pendingSteering?.length) {
      writer.push("section", "steering", { kind: "steering", messages: turn.pendingSteering.map(({ messageId, content }) => ({ id: messageId, text: content })) });
    }
    return writer.rows;
  }
  const files = listChangedFiles(turn).filter((file) => file.status === "completed");
  if (files.length) {
    writer.push("part", "files", { kind: "files", files: files.map(({ path, operation }) => ({
      path, description: `${operation === "write" ? "写入文件" : "更新文件"} · ${path}`, location: fileResourceLocation(path), ...changedLines(turn, path)
    })) });
  }
  const note = turn.notice && personalNote(turn.notice, last);
  if (note) writer.push("part", "note", { kind: "note", note });
  if (turn.assistantMessageId) writer.push("part", "reactions", { kind: "reactions", messageId: turn.assistantMessageId });
  const version = turn.versionCount !== undefined && turn.versionCount > 1 && turn.versionIndex !== undefined ? { index: turn.versionIndex, count: turn.versionCount } : undefined;
  const withActions = hasText || turn.status === "completed" && turn.tools.length > 0;
  if (withActions) writer.push("part", "actions", { kind: "actions", actions: turnActions(turn, hasText, version, retry) });
  const outcome = outcomeNotice(turn) ?? resume;
  if (outcome) {
    writer.push("section", "end", { kind: "outcome", outcome: {
      text: outcome, canContinue: resume !== undefined && !(turn.status === "failed" && !turn.tools.length && !hasText), retry: turn.status === "failed" ? retry : undefined
    } });
  }
  if (turn.savedMessages?.length) writer.push("section", "saved", savedMessages(turn));
  if (!withActions && version && turn.assistantMessageId && !context.readOnly) writer.push("section", "versions", { kind: "versions", messageId: turn.assistantMessageId, version });
  return writer.rows;
}

interface ExecutionOptions {
  running: boolean;
  readOnly: boolean;
  sessionId: string;
  /** 子代理记录中的嵌套任务仍可查看。 */
  taskTranscript?: boolean;
  messageId?: string;
  activeRunId?: string;
  thinkingSeconds?: number;
  summaryReady?: boolean;
}

export function executionRows(writer: RowWriter, steps: readonly TimelineStep[], options: ExecutionOptions): void {
  const { running, readOnly, sessionId } = options;
  const entries = executionEntries(steps, (tool) => !readOnly && (handedWork(tool) ?? handedProject(tool)) !== undefined);
  if (entries.length) writer.enter("part");
  let activities = 0;
  let texts = 0;
  for (const [index, entry] of entries.entries()) {
    const last = index === entries.length - 1;
    if (Array.isArray(entry)) {
      writer.push("step", `a${String(activities++)}`, { kind: "activity", activity: activityOf(entry, {
        running: running && last, interactive: !readOnly, thinkingSeconds: options.thinkingSeconds, summaryReady: options.summaryReady
      }) });
    } else if (entry.kind === "reasoning") {
      const { count, savedTokens } = entry.compaction ?? parseCompactionNotice(entry.status);
      const title = ["上下文已压缩", count !== undefined && `${String(count)} 条消息已摘要`, savedTokens !== undefined && savedTokens > 0 && `节省约 ${savedTokens.toLocaleString("en-US")} tokens`].filter(Boolean).join(" · ");
      writer.push("step", entry.id, { kind: "compaction", compaction: { title, summary: entry.content.trim() || undefined } });
    } else if (entry.kind === "user") {
      writer.push("step", `s:${entry.messageId}`, { kind: "user", user: {
        text: entry.content, attachments: attachmentViews(entry.attachments), messageId: entry.messageId, label: entry.delivery === "steer" ? "↳ 补充本轮" : undefined, inline: true
      } });
    } else if (entry.kind === "assistant") {
      writer.push("step", `t${String(texts++)}`, {
        kind: "assistant", text: entry.content, done: !(running && last && !entry.completed && !entry.summary), messageId: options.messageId
      });
    } else if (readOnly && options.taskTranscript && entry.tool.tool === "Task") {
      writer.push("step", `k:${entry.tool.id}`, { kind: "task", task: taskRow(entry, sessionId, true) });
    } else if (readOnly) {
      writer.push("step", `a${String(activities++)}`, { kind: "activity", activity: activityOf([entry], { running: false, interactive: false }) });
    } else if (handedWork(entry.tool)) {
      writer.push("step", `w:${entry.tool.id}`, { kind: "work", work: handedWork(entry.tool)! });
    } else if (handedProject(entry.tool)) {
      writer.push("step", `h:${entry.tool.id}`, { kind: "project", project: handedProject(entry.tool)! });
    } else if (entry.tool.tool === "AskUserQuestion") {
      writer.push("step", `q:${entry.tool.id}`, {
        kind: "question", question: questionView(entry.tool, running, options.activeRunId), permission: entry.tool.permission && permissionView(entry.tool)
      });
    } else writer.push("step", `k:${entry.tool.id}`, { kind: "task", task: taskRow(entry, sessionId) });
  }
}

/** 本轮成功写入一个文件的累计增删行数。没有统计时不带字段，界面不显示 +0 −0。 */
function changedLines(turn: TimelineTurn, path: string): { add?: number; del?: number } {
  let add = 0;
  let del = 0;
  for (const tool of turn.tools) {
    if (tool.status !== "success" || !tool.fileChange || (tool.path ?? (tool.display?.kind === "file_io" ? tool.display.path : undefined)) !== path) continue;
    const row = activityToolRow(tool);
    add += row.plus ?? 0;
    del += row.minus ?? 0;
  }
  return add || del ? { add, del } : {};
}

/** 子代理记录与主对话用同一套行，只是没有授权和操作入口。 */
export function subagentRows(base: string, steps: readonly TimelineStep[], running: boolean, sessionId: string): BridgeRow[] {
  const writer = new RowWriter(base, "step");
  executionRows(writer, steps, { running, readOnly: true, sessionId, taskTranscript: true });
  return writer.rows;
}

/** 项目对话交出去的一件事；followUp 表示交给已有的那件，不是新派的。 */
interface HandedWork { workId: string; title: string; followUp?: true }

/** 进展不在时间线里，界面按 workId 另外读取。 */
function handedWork(tool: TimelineTool): HandedWork | undefined {
  const action = (tool.args as { action?: unknown } | undefined)?.action;
  if (tool.tool !== "ProjectWork" || tool.status !== "success" || (action !== "start" && action !== "message")) return undefined;
  const raw = typeof tool.result === "string" ? parseJson(tool.result) : tool.result;
  const { workId, title } = (raw ?? {}) as { workId?: unknown; title?: unknown };
  return typeof workId === "string" && typeof title === "string" ? { workId, title, ...(action === "message" ? { followUp: true as const } : {}) } : undefined;
}

/** 个人助手主对话转给某个项目的一句话；进展留在那个项目里，这里只有入口。 */
function handedProject(tool: TimelineTool): { projectId: string; name: string } | undefined {
  if (tool.tool !== "ProjectHandoff" || tool.status !== "success") return undefined;
  const raw = typeof tool.result === "string" ? parseJson(tool.result) : tool.result;
  const { projectId, projectName } = (raw ?? {}) as { projectId?: unknown; projectName?: unknown };
  return typeof projectId === "string" && typeof projectName === "string" ? { projectId, name: projectName } : undefined;
}

function parseJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return undefined; }
}

function taskRow({ tool }: TimelineToolStep, sessionId: string, readOnly = false): BridgeTask {
  const taskRunId = subagentTaskRunId(tool, sessionId);
  const args = tool.args as { background?: unknown; description?: unknown } | undefined;
  const progress = tool.updates.findLast((update) => update.customKind === "subagent")?.customData as { status?: unknown } | undefined;
  const waiting = tool.permission !== undefined && !tool.permission.resolved;
  const status = waiting ? "needs_approval"
    : progress?.status ?? (args?.background === true && tool.status === "success" ? "delegated" : (tool.result as { status?: unknown } | undefined)?.status ?? tool.status);
  const name = subagentDisplayName(tool);
  const result = tool.result as { output?: unknown; error?: unknown; taskRunId?: unknown } | undefined;
  const deferred = (waiting || tool.status === "running" || tool.status === "waiting")
    && typeof result?.taskRunId !== "string"
    && !tool.updates.some(update => update.customKind === "subagent" && typeof (update.customData as { taskId?: unknown } | undefined)?.taskId === "string");
  const failure = subagentFailurePresentation(tool.error ?? (typeof result?.error === "string" ? result.error : undefined));
  const recorded = typeof tool.result === "string" ? tool.result : typeof result?.output === "string" ? result.output : failure.output;
  return {
    id: tool.id, taskRunId, ...taskTitle(name, args?.description), color: subagentColor(taskRunId ?? tool.id), status: typeof status === "string" ? status : "unknown",
    statusLabel: status === "completed" ? "已完成" : subagentStatusLabel(status), permission: waiting && !readOnly ? permissionView(tool) : undefined,
    deferred: deferred || undefined, recorded: recorded?.slice(0, 16_000), failure: failure.reason
  };
}

export function taskTitle(name: string, rawDescription: unknown): { title: string; name?: string } {
  const description = typeof rawDescription === "string" ? rawDescription.replace(/\s+/gu, " ").trim().slice(0, 120) : "";
  return {
    title: description || (name === "子代理" ? name : `子代理 · ${name}`),
    name: description && name !== "子代理" && name !== description ? name : undefined
  };
}

const preparationStatus: Partial<Record<NonNullable<TimelineTurn["preparationStage"]>, Pick<BridgeRunStatus, "label" | "orb">>> = {
  memory: { label: "正在检索记忆", orb: "searching" },
  skills: { label: "正在分析 Skill", orb: "shaping" },
  tools: { label: "正在分析工具", orb: "connecting" },
  compacting: { label: "正在压缩上下文", orb: "weaving" }
};

function runStatus(turn?: TimelineTurn): BridgeRunStatus {
  const last = turn?.steps.at(-1);
  const streaming = (last?.kind === "reasoning" || last?.kind === "assistant") && !last.completed && last.content.trim().length > 0;
  const suppressed = streaming || turn?.status === "waiting_permission"
    || turn?.tools.some((tool) => tool.status === "running" || tool.status === "waiting" || tool.permission && !tool.permission.resolved) === true;
  const preparation = turn?.preparationStage && preparationStatus[turn.preparationStage];
  if (preparation) return { ...preparation, following: false, suppressed };
  if (!last || last.kind === "reasoning" && !last.completed && !last.content.trim()) return { label: "思考中", orb: "solving", following: false, suppressed };
  return { label: "继续推进中", orb: "working", following: true, suppressed };
}

/** 失败、阻塞和无正文的未完成回合在时间线内保留原因；重发新消息后仍能看出上一条为何没有回复。 */
function outcomeNotice(turn: TimelineTurn): string | undefined {
  if (turn.status === "failed") return unknownToolOutcome(turn) ?? generationErrorSummary(turn.error ?? "");
  if (turn.status === "blocked") return turn.error?.trim() || "本轮已阻塞，需要处理后再继续。";
  if (turn.status === "incomplete" && !turn.assistant.trim()) return turn.error || "本轮未完成，尚未生成回复正文。";
  return undefined;
}

const memoryRecallDetails: Record<string, string> = {
  no_vector_index: "记忆的向量索引尚未建立，这次按文字查找。可在设置 → 记忆中重建索引。",
  no_embedding_runtime: "记忆的嵌入模型不可用，这次按文字查找。可在设置 → 记忆中检查模型。",
  model_mismatch: "索引与当前嵌入模型不匹配，这次按文字查找。可在设置 → 记忆中重建索引。",
  memory_server_failed: "作为记忆来源的 MCP 服务器没有返回结果。可在设置 → 记忆中检查记忆来源。"
};

function turnActions(turn: TimelineTurn, hasContent: boolean, version: BridgeTurnActions["version"], retry: string | undefined): BridgeTurnActions {
  const metrics = turnMetrics(turn);
  const usage = buildUsageDetailRows(turn.usage, metrics).map(({ label, value }) => ({ label, value }));
  const optimization = summarizeToolOptimizations(turn.tools);
  if (optimization.runs) {
    const tokens = (value: number): string => `${value.toLocaleString()} tokens`;
    usage.push(
      { label: optimization.savedTokens < 0 ? "增加上下文（估算）" : "减少上下文（估算）", value: tokens(Math.abs(optimization.savedTokens)) },
      { label: "命令输出压缩", value: tokens(optimization.rtkTokens) }, { label: "脚本筛选与聚合", value: tokens(optimization.ptcTokens) }
    );
  }
  const selected = turn.capabilitySelection?.skills;
  return {
    messageId: turn.assistantMessageId, hasContent, usage, version, retry,
    time: turn.timestamp, notice: turn.notice ? true : undefined,
    // 后台结论是现成的正文直接贴进来，没有执行过程，用时总是 0 秒。
    duration: turn.notice ? undefined : turn.durationMs !== undefined ? `Worked for ${formatDuration(turn.durationMs)}` : metrics.llmMs === undefined ? undefined : `LLM ${formatDuration(metrics.llmMs)}`,
    finish: turn.finishReason ? { reason: turn.finishReason, tone: finishReasonTone(turn.finishReason) } : undefined,
    tools: [...new Set(turn.tools.map((tool) => tool.tool))].filter((name) => name.trim() && name !== "Skill" && name !== "skill_call"),
    skills: skillActivities(turn.skills, selected, turn.tools).map((skill) => skill.name),
    memory: turn.memoryRecallDegraded && (memoryRecallDetails[turn.memoryRecallDegraded] ?? `未执行：${turn.memoryRecallDegraded}`),
    usedMemories: turn.memoryInjectedSummaries
  };
}

/** 标题只写是哪一件事，类别由图标表示，悬停时给出全称。 */
function noticeLabel({ kind, title }: TimelineNotice): { text: string; tip?: string } {
  // 外部消息的标题就是来源和发信人（「Telegram · 某人」）。
  if (kind === "message") return { text: title || "外部消息" };
  // 例行检查只有一项，标题「心跳」是内部叫法。
  if (kind === "heartbeat") return { text: "例行检查" };
  const source = kind === "task" ? "后台运行" : "例行任务";
  return title ? { text: title, tip: `${source} · ${title}` } : { text: source };
}

/** 后台运行是你让它做的，来源行已经引用了你那句话，不用再说明原因。 */
function personalNote({ kind, title, why, topic, replies }: TimelineNotice, last: boolean): BridgePersonalNote | undefined {
  const answers = last ? replies : undefined;
  if (kind === "task" ? !answers : !why && !answers) return undefined;
  return { why: kind === "task" ? undefined : why, topic: topic ?? (kind === "heartbeat" ? "例行检查发现的事" : title), replies: answers };
}

function savedMessages(turn: TimelineTurn): BridgeRowContent {
  return { kind: "saved", saved: {
    messages: (turn.savedMessages ?? []).map((message) => ({
      id: message.messageId, label: `${message.targetMessageId === undefined ? "原目标未知 · " : ""}${message.delivery === "steer" ? "插话" : "排队消息"}`,
      text: message.content, attachments: message.attachments.map(({ name, path }) => ({ name, path }))
    }))
  } };
}

export function attachmentViews(references: readonly AttachmentReference[] | undefined): BridgeAttachment[] | undefined {
  return references?.length ? references.map(({ name, path, mimeType, size }) => ({ name, path, mimeType, size: size ?? 0 })) : undefined;
}
