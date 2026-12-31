import { toolDisplayName } from "../../../tools/presentation.js";
import type { TimelineReasoningStep, TimelineTool, TimelineToolStep, TimelineTurn } from "./sessionTimeline.js";
import { readReportedCacheUsage, reportedCacheTokenValue, type SessionUsage } from "../../../session/metadata.js";
import { countToolDiffStats } from "./sessionChanges.js";

export function hasSubmittedUserMessage(turns: TimelineTurn[], messageId: string | undefined): boolean {
  return messageId !== undefined && turns.some((turn) => turn.userMessageId === messageId);
}

export function formatDuration(ms: number): string {
  const s = ms / 1_000;
  if (s < 60) return `${Math.round(s * 10) / 10}s`;
  const whole = Math.round(s);
  return `${Math.floor(whole / 60)}m${String(whole % 60).padStart(2, "0")}s`;
}

export function formatLatencySeconds(ms: number): string {
  const s = Math.max(0, ms) / 1_000;
  return s < 10 ? String(Math.round(s * 10) / 10) : String(Math.round(s));
}

export function formatTokensPerSecond(tps: number): string {
  const clamped = Math.max(0, tps);
  return clamped >= 10 ? String(Math.round(clamped)) : String(Math.round(clamped * 10) / 10);
}

export function formatMessageClock(time: number, now: number = Date.now()): string {
  const d = new Date(time);
  const n = new Date(now);
  const pad2 = (value: number): string => String(value).padStart(2, "0");
  const clock = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()) {
    return clock;
  }
  const date = d.getFullYear() === n.getFullYear()
    ? `${d.getMonth() + 1}/${d.getDate()}`
    : `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
  return `${date} ${clock}`;
}

export interface TurnMetrics {
  ttftMs?: number;
  tokensPerSecond?: number;
  llmMs?: number;
}

export function turnMetrics(turn: TimelineTurn): TurnMetrics {
  const metrics: TurnMetrics = {};
  if (turn.ttftMs !== undefined) metrics.ttftMs = turn.ttftMs;
  if (turn.decodeMs !== undefined && turn.decodeTokens !== undefined && turn.decodeMs > 0) {
    metrics.tokensPerSecond = turn.decodeTokens / (turn.decodeMs / 1_000);
  }
  if (turn.ttftMs !== undefined && turn.decodeMs !== undefined) {
    metrics.llmMs = turn.ttftMs + turn.decodeMs;
  }
  return metrics;
}

export interface UsageDetailRow {
  key: string;
  label: string;
  value: string;
}

function formatTokenCountExact(value: number | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "N/A";
  return value.toLocaleString("en-US");
}

function formatCacheHitRate(cacheRead: number | undefined, input: number | undefined): string {
  if (typeof cacheRead !== "number" || typeof input !== "number") return "N/A";
  if (!Number.isFinite(cacheRead) || !Number.isFinite(input) || input <= 0 || cacheRead < 0) return "N/A";
  return `${Math.min(100, (cacheRead / input) * 100).toFixed(1)}%`;
}

function formatTokensPerSecondPrecise(tps: number): string {
  if (typeof tps !== "number" || !Number.isFinite(tps) || tps <= 0) return "N/A";
  return tps >= 10 ? tps.toFixed(1) : tps.toFixed(2);
}

export function buildUsageDetailRows(usage: SessionUsage | undefined, metrics: TurnMetrics): UsageDetailRow[] {
  if (!usage) return [];
  const projection = readReportedCacheUsage(usage);
  const input = projection
    ? projection.latestRequestRecorded === true ? reportedCacheTokenValue(projection.latestRequestInputTokens) : undefined
    : usage.latestRequestInputTokens ?? usage.inputTokens;
  const cacheRead = projection
    ? projection.latestRequestRecorded === true ? reportedCacheTokenValue(projection.latestRequestCacheReadTokens) : undefined
    : usage.latestRequestCacheReadTokens ?? usage.cacheReadTokens;
  const rows: UsageDetailRow[] = [
    { key: "input", label: "输入 Token", value: formatTokenCountExact(input) },
    { key: "output", label: "输出 Token", value: formatTokenCountExact(usage.outputTokens) },
    { key: "cacheRead", label: "缓存读取", value: formatTokenCountExact(cacheRead) },
    { key: "cacheHit", label: "缓存命中率", value: formatCacheHitRate(cacheRead, input) },
    { key: "cacheWrite", label: "缓存写入", value: formatTokenCountExact(usage.cacheWriteTokens) },
    { key: "total", label: "总 Token", value: formatTokenCountExact(usage.totalTokens) },
    { key: "ttft", label: "首个 Token 时间", value: metrics.ttftMs !== undefined ? formatDuration(metrics.ttftMs) : "N/A" },
    { key: "tps", label: "Token/秒", value: metrics.tokensPerSecond !== undefined ? formatTokensPerSecondPrecise(metrics.tokensPerSecond) : "N/A" },
  ];
  return rows.filter((row) => row.value !== "N/A");
}

export type FinishReasonTone = "ok" | "limit" | "tool" | "filter" | "error" | "unknown";

export function finishReasonTone(reason: string): FinishReasonTone {
  if (/^(stop|end_turn|stop_sequence)$/i.test(reason)) return "ok";
  if (/^(length|max_tokens)$/i.test(reason)) return "limit";
  if (/^(tool[-_]calls|tool_use|function_call)$/i.test(reason)) return "tool";
  if (/^(content_filter|safety|recitation)$/i.test(reason)) return "filter";
  if (/^(error|aborted|cancelled|failed)$/i.test(reason)) return "error";
  return "unknown";
}

export interface CompactionNotice {
  count?: number;
  savedTokens?: number;
  summary?: string;
}

export function parseCompactionNotice(status: string | undefined): CompactionNotice {
  if (!status) return {};
  const notice: CompactionNotice = {};
  const count = /已压缩\s*([\d,]+)\s*条消息/.exec(status);
  if (count?.[1]) notice.count = Number.parseInt(count[1].replaceAll(",", ""), 10);
  const tokens = /节省[约了]\s*([\d,]+)\s*tokens?/.exec(status);
  if (tokens?.[1]) notice.savedTokens = Number.parseInt(tokens[1].replaceAll(",", ""), 10);
  return notice;
}

export interface ActivityPhaseItem {
  step: TimelineToolStep | TimelineReasoningStep;
  index: number;
}

export type ActivityPhaseKind = "thinking" | "exploring" | "making" | "running" | "generic";

export interface ActivityPhase {
  kind: ActivityPhaseKind;
  items: ActivityPhaseItem[];
  startIndex: number;
}

const EXPLORING_TOOLS = new Set([
  "Read", "Glob", "Grep", "WebSearch", "WebFetch",
  "read_skill_resource",
  "mcp_list_resources", "mcp_read_resource",
  "activity_search", "activity_search_semantic", "activity_sessions", "activity_session_show",
  "activity_report", "activity_digest",
  "recall_memory", "skill_search", "BrowserRead", "BrowserReadDom", "BrowserListEnvironments",
  "ChromeRelayStatus", "ChromeRelayListTabs", "ChromeRelayRead",
]);

const MAKING_TOOLS = new Set(["Write", "Edit", "TodoWrite", "save_memory", "skill_install"]);

const RUNNING_TOOLS = new Set(["Bash", "ProcessStatus", "KillShell"]);

export function activityPhaseKindOf(step: TimelineToolStep | TimelineReasoningStep): ActivityPhaseKind {
  if (step.kind === "reasoning") return "thinking";
  if (EXPLORING_TOOLS.has(step.tool.tool)) return "exploring";
  if (MAKING_TOOLS.has(step.tool.tool)) return "making";
  if (RUNNING_TOOLS.has(step.tool.tool)) return "running";
  return "generic";
}

export function buildActivityPhases(items: ActivityPhaseItem[]): ActivityPhase[] {
  const phases: ActivityPhase[] = [];
  for (const item of items) {
    const kind = activityPhaseKindOf(item.step);
    const last = phases.at(-1);
    if (last && last.kind === kind) {
      last.items.push(item);
    } else {
      phases.push({ kind, items: [item], startIndex: item.index });
    }
  }
  return phases;
}

export function phaseThinkingSeconds(phase: ActivityPhase): number | undefined {
  let ms = 0;
  let found = false;
  for (const { step } of phase.items) {
    if (step.kind !== "reasoning") continue;
    const d = step.durationMs;
    if (typeof d === "number" && Number.isFinite(d) && d >= 0) {
      ms += d;
      found = true;
    }
  }
  return found ? ms / 1000 : undefined;
}

export function thinkingDuration(seconds?: number): string {
  return seconds && seconds > 0 ? `${String(Math.max(1, Math.round(seconds)))} 秒` : "";
}

export interface ActivityPhaseLabel {
  verb: string;
  rest: string;
}

export function phaseLabel(phase: ActivityPhase, live: boolean, thinkingSeconds?: number): ActivityPhaseLabel {
  const n = phase.items.length;
  switch (phase.kind) {
    case "thinking":
      if (live) return { verb: "思考中", rest: "" };
      return { verb: "已思考", rest: thinkingDuration(thinkingSeconds) };
    case "exploring": {
      const reads = phase.items.filter(({ step }) => step.kind === "tool" && step.tool.tool === "Read").length;
      const rest = reads === n ? `${String(n)} 个文件` : `${String(n)} 处`;
      return { verb: live ? "探索中" : "已探索", rest };
    }
    case "making": {
      let creates = 0;
      let edits = 0;
      for (const { step } of phase.items) {
        if (step.kind === "tool" && step.tool.tool === "Write") creates += 1;
        else edits += 1;
      }
      const pieces: string[] = [];
      if (creates) pieces.push(`新建 ${String(creates)}`);
      if (edits) pieces.push(`编辑 ${String(edits)}`);
      return { verb: live ? "修改中" : "已修改", rest: pieces.join(", ") };
    }
    case "running":
      return { verb: live ? "执行中" : "已执行", rest: `${String(n)} 条命令` };
    default: {
      const names = new Set(phase.items.flatMap(({ step }) => step.kind === "tool" ? [step.tool.tool] : []));
      if (names.size === 1) {
        const name = toolDisplayName([...names][0] ?? "tool");
        return { verb: live ? "使用中" : "已使用", rest: n === 1 ? name : `${name} ×${String(n)}` };
      }
      return { verb: live ? "进行中" : "已完成", rest: `${String(n)} 步` };
    }
  }
}

export const toolStatusLabels: Record<TimelineTool["status"], string> = {
  success: "成功", running: "运行中", waiting: "等待中", failed: "失败", denied: "已拒绝",
  aborted: "已中止", cancelled: "已取消", skipped: "已跳过", unknown: "结果未知"
};

export interface ActivityToolRowModel {
  verb: string;
  object: string;
  plus?: number;
  minus?: number;
  running: boolean;
  error: boolean;
}

function shortenPath(path: string): string {
  const parts = path.split("/").filter(Boolean);
  return parts.length <= 3 ? path.replace(/^\//, "") : parts.slice(-3).join("/");
}

function countLines(value: unknown): number | undefined {
  if (typeof value !== "string" || value.length === 0) return undefined;
  return value.split("\n").length;
}

function stringArg(tool: TimelineTool, key: string): string | undefined {
  const args = typeof tool.args === "object" && tool.args !== null ? tool.args as Record<string, unknown> : undefined;
  const value = args?.[key];
  return typeof value === "string" && value ? value : undefined;
}

const activeToolVerbs: Record<string, string> = {
  Bash: "运行", run_script: "运行脚本", exec: "运行脚本", Read: "读取", Glob: "查找", Grep: "搜索",
  Edit: "编辑", Write: "写入", apply_patch: "修改", Skill: "使用技能", skill_call: "使用技能",
  WebSearch: "网上搜索", WebFetch: "获取", KillShell: "停止", ProcessStatus: "查看"
};

export function toolActivityVerb(tool: TimelineTool, verb: string): string {
  const active = activeToolVerbs[tool.tool] ?? verb;
  if (tool.permission && !tool.permission.resolved) return active;
  if (tool.status === "running") return active ? `正在${active}` : "执行中";
  return ["Bash", "run_script", "exec"].includes(tool.tool) && verb === "运行" ? "执行" : verb;
}

export function toolDetailDefaultOpen(name: string, mode: NonNullable<import("../../../config/schema.js").ChatResponseSettings["toolDetailExpansion"]>): boolean {
  return mode === "always" || mode === "auto" && ["Bash", "Edit", "Write", "apply_patch"].includes(name);
}

export function toolDescription(tool: TimelineTool): string | undefined {
  return stringArg(tool, "description")?.trim() || tool.description?.trim();
}

export function activityToolRow(tool: TimelineTool): ActivityToolRowModel {
  const display = tool.display?.kind === "file_io" ? tool.display : undefined;
  const args = typeof tool.args === "object" && tool.args !== null ? tool.args as Record<string, unknown> : undefined;
  const argPath = typeof args?.path === "string" ? args.path : undefined;
  const filePath = shortenPath(display?.path ?? tool.path ?? argPath ?? "");
  const running = tool.status === "running" || tool.status === "waiting";
  const error = tool.status === "failed" || tool.status === "denied" || tool.status === "unknown";
  const row: ActivityToolRowModel = { verb: "", object: "", running, error };
  switch (tool.tool) {
    case "exec":
    case "run_script":
      row.verb = "运行";
      row.object = toolDescription(tool) || "运行代码";
      return row;
    case "Read":
    case "read_skill_resource":
    case "mcp_read_resource":
      row.verb = "读取";
      row.object = toolDescription(tool) || filePath || display?.detail || stringArg(tool, "uri") || stringArg(tool, "name") || "…";
      return row;
    case "Glob":
      row.verb = "匹配";
      row.object = display?.detail ?? stringArg(tool, "pattern") ?? stringArg(tool, "path") ?? "…";
      return row;
    case "Grep":
    case "activity_search":
    case "activity_search_semantic":
      row.verb = "搜索";
      row.object = display?.detail ?? stringArg(tool, "pattern") ?? stringArg(tool, "query") ?? "…";
      return row;
    case "WebSearch":
      row.verb = "搜索网页";
      row.object = stringArg(tool, "query") ?? tool.description ?? "…";
      return row;
    case "WebFetch":
      row.verb = "抓取";
      row.object = stringArg(tool, "url") ?? tool.description ?? "…";
      return row;
    case "Edit": {
      row.verb = display?.operation === "delete" ? "删除" : display?.operation === "move" ? "移动" : "编辑";
      row.object = display?.operation === "move"
        ? `${filePath || "…"} → ${display.destinationPath ?? stringArg(tool, "to") ?? "…"}`
        : filePath || "…";
      const stats = tool.diff ? countToolDiffStats(tool) : undefined;
      row.minus = stats?.del;
      row.plus = stats?.add;
      return row;
    }
    case "Write": {
      row.verb = "写入";
      row.object = filePath || "…";
      row.plus = countLines(display?.content ?? stringArg(tool, "content"));
      return row;
    }
    case "TodoWrite":
      row.verb = "更新";
      row.object = "待办事项";
      return row;
    case "Bash": {
      row.verb = args?.background === true ? "启动" : "运行";
      row.object = toolDescription(tool) || (stringArg(tool, "command") ?? tool.command?.command ?? "").trim().slice(0, 80) || "Shell 命令";
      return row;
    }
    case "KillShell":
      row.verb = "终止";
      row.object = stringArg(tool, "processId") ?? stringArg(tool, "id") ?? "进程";
      return row;
    case "ProcessStatus":
      row.verb = "查看";
      row.object = stringArg(tool, "processId") ?? "后台进程状态";
      return row;
    case "Skill":
    case "skill_call":
      row.verb = "使用技能";
      row.object = stringArg(tool, "skill") ?? stringArg(tool, "name") ?? "…";
      return row;
    case "mcp_list_resources":
      row.verb = "列出";
      row.object = stringArg(tool, "server") ?? "资源";
      return row;
    case "recall_memory":
      row.verb = "检索记忆";
      row.object = stringArg(tool, "query") ?? tool.description ?? "…";
      return row;
    case "save_memory":
      row.verb = "保存记忆";
      row.object = stringArg(tool, "topic") ?? stringArg(tool, "title") ?? "…";
      return row;
    case "skill_search":
      row.verb = "搜索技能";
      row.object = stringArg(tool, "query") ?? "…";
      return row;
    case "skill_install":
      row.verb = "安装技能";
      row.object = stringArg(tool, "slug") ?? stringArg(tool, "name") ?? stringArg(tool, "id") ?? "…";
      return row;
    case "BrowserOpen":
      row.verb = "打开";
      row.object = [stringArg(tool, "url"), stringArg(tool, "environment")].filter(Boolean).join(" · ") || tool.description || "…";
      return row;
    case "BrowserListEnvironments":
      row.verb = "列出登录环境";
      row.object = tool.description ?? "";
      return row;
    case "BrowserClick":
      row.verb = "点击";
      row.object = stringArg(tool, "selector") ?? stringArg(tool, "element") ?? stringArg(tool, "target") ?? tool.description ?? "…";
      return row;
    case "BrowserType":
      row.verb = "输入";
      row.object = stringArg(tool, "selector") ?? tool.description ?? "…";
      return row;
    case "BrowserPress":
      row.verb = "按键";
      row.object = stringArg(tool, "key") ?? tool.description ?? "…";
      return row;
    case "BrowserRead":
    case "BrowserReadDom":
      row.verb = "读取页面";
      row.object = tool.description ?? "";
      return row;
    case "BrowserSelectOption":
      row.verb = "选择选项";
      row.object = stringArg(tool, "selector") ?? "…";
      return row;
    case "BrowserSetChecked":
      row.verb = args?.checked === true ? "勾选" : "取消勾选";
      row.object = stringArg(tool, "selector") ?? "…";
      return row;
    case "BrowserScroll":
      row.verb = "滚动页面";
      row.object = typeof args?.deltaY === "number" ? `垂直 ${String(args.deltaY)} px` : tool.description ?? "…";
      return row;
    case "BrowserDialogRespond":
      row.verb = stringArg(tool, "action") === "accept" ? "接受对话框" : "取消对话框";
      row.object = tool.description ?? "网页确认框";
      return row;
    case "BrowserDialogAutoReply":
      row.verb = stringArg(tool, "action") === "stop" ? "停止自动响应" : "设置自动响应";
      row.object = stringArg(tool, "behavior") === "accept" ? "接受网页对话框" : "取消网页对话框";
      return row;
    case "BrowserEval":
      row.verb = "执行网页脚本";
      row.object = tool.description ?? "…";
      return row;
    case "BrowserCDP":
      row.verb = "发送浏览器协议命令";
      row.object = stringArg(tool, "method") ?? tool.description ?? "…";
      return row;
    case "Task":
      row.verb = "委派子代理";
      row.object = stringArg(tool, "task") ?? "…";
      return row;
    default: {
      row.verb = toolDisplayName(tool.tool);
      row.object = tool.description ?? "";
      if (!row.object && args) {
        const first = Object.values(args).find((value) => typeof value === "string" && value.length > 0 && value.length < 200);
        if (typeof first === "string") row.object = first;
      }
      return row;
    }
  }
}

/** 工具有没有生效不确定时回合会停下，先让用户核对实际结果，再决定要不要重试。 */
export function unknownToolOutcome(turn: TimelineTurn | undefined): string | undefined {
  if (turn?.status !== "failed") return undefined;
  const tool = turn.tools.find((candidate) => candidate.executionStatus === "unknown" && candidate.operationId && candidate.error
    && turn.error?.trim() === `Cannot continue: tool ${candidate.tool} (${candidate.operationId}) has an unknown side effect. Inspect its outcome before retrying.`);
  return tool && `工具 ${toolDisplayName(tool.tool)} 的执行结果未知，请先检查实际结果，再决定是否重试。\n原因：${tool.error}`;
}

export interface ModelFailure {
  text: string;
  /** 要改模型设置才能解决，重试没有用。 */
  settings?: true;
}

const modelFailures: ReadonlyArray<{ pattern: RegExp; text: string; settings?: true }> = [
  { pattern: /insufficient[_ ]quota|insufficient (?:balance|credit)|credit balance|billing|payment required|余额不足|欠费/iu, text: "模型账户额度不足，请充值或换一个模型。", settings: true },
  { pattern: /(?:incorrect|invalid|missing|expired).{0,24}(?:api[ _-]?key|x-api-key|credential|token provided)|unauthori[sz]ed|authentication[_ ](?:error|fail)|\b401\b/iu, text: "API Key 无效或已过期，请检查模型设置。", settings: true },
  { pattern: /model.{0,80}(?:not found|does not exist|not exist)|model_not_found/iu, text: "服务商没有找到这个模型，请检查模型设置。", settings: true },
  { pattern: /rate.?limit|too many requests|\b429\b/iu, text: "请求太频繁，被服务商限流了，请稍后重试。" },
  { pattern: /overloaded|internal server error|service unavailable|bad gateway|gateway time-?out|\b(?:500|502|503|504|529)\b/iu, text: "模型服务暂时不可用，请稍后重试。" },
  { pattern: /timed out|timeout/iu, text: "模型太久没有响应，请重试。" },
  { pattern: /^terminated$|fetch failed|cannot connect to api|other side closed|socket hang up|ECONN|ENOTFOUND|EAI_AGAIN|network error|without a finish event/imu, text: "和模型服务的连接断开了，请检查网络后重试。" }
];

/** 把服务商的常见报错说成用户能处理的话，原文留在下一行供排查。 */
export function describeModelFailure(error: string): ModelFailure {
  const original = generationErrorSummary(error);
  const known = modelFailures.find(({ pattern }) => pattern.test(original));
  return known ? { text: `${known.text}\n${original}`, settings: known.settings } : { text: original };
}

/** 失败、阻塞和没写完的回合在时间线内保留原因；重发新消息后仍能看出上一条为何没有回复。resume 是可以继续时的提示。 */
export function turnOutcome(turn: TimelineTurn, resume: string | undefined): ModelFailure | undefined {
  if (turn.status === "failed") {
    const unknown = unknownToolOutcome(turn);
    return unknown ? { text: unknown } : describeModelFailure(turn.error ?? "");
  }
  if (turn.status === "blocked") return { text: turn.error?.trim() || "本轮已阻塞，需要处理后再继续。" };
  if (turn.status === "incomplete" && (resume || !turn.assistant.trim())) return { text: turn.error || "本轮未完成，尚未生成回复正文。" };
  return resume ? { text: resume } : undefined;
}

/** 没有执行过工具的失败没有可保留的进度，继续等同重试，只给重试。 */
export function canContinueTurn(turn: TimelineTurn): boolean {
  return turn.status !== "failed" || turn.tools.length > 0;
}

export function canRetryOutcome(turn: TimelineTurn): boolean {
  return turn.status === "failed" || turn.status === "incomplete" && !turn.assistant.trim() && !turn.tools.length;
}

export function modelRetryLabel(turn: TimelineTurn): string {
  return turn.modelRetry ? `请求失败，正在重试（${String(turn.modelRetry.attempt)}/${String(turn.modelRetry.maxAttempts)}）` : "请求失败，正在重试";
}

export function generationErrorSummary(error: string): string {
  const lines = error.split("\n");
  const end = lines.findIndex((line) => /^(at\s|file:\/\/|node:|requestBody:|url:)/.test(line.trim()));
  return [...new Set((end < 0 ? lines : lines.slice(0, end)).map((line) => line.trim()).filter(Boolean))].join("\n") || "生成失败，请重试。";
}
