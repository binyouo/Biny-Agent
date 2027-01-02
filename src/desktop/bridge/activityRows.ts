import { createHash } from "node:crypto";
import { permissionScopeDescription } from "../../permission/permissionScope.js";
import type { PermissionAction } from "../../permission/PermissionManager.js";
import { permissionPresentation } from "../../permission/presentation.js";
import type { AgentPermissionEventRequest } from "../../runtime/agentEvents.js";
import { userInputQuestionsSchema, userInputResponseSchema, type UserInputQuestions, type UserInputResponse } from "../../runtime/userInput.js";
import {
  activityToolRow, formatDuration, phaseLabel, phaseThinkingSeconds, toolActivityVerb, type ActivityPhaseKind
} from "../../presentation/chatModel.js";
import { reasoningExpandable, reasoningSummaryLine } from "../../presentation/reasoningPresentation.js";
import type { TimelineTool, TimelineToolStatus } from "../../presentation/sessionTimeline.js";
import { toolIcon } from "../../presentation/toolIcon.js";
import { activityPhases, groupSummary, phaseText, waitsForPermission, type ActivityStep } from "../../presentation/activityGroup.js";
import { toolResultImages } from "../../presentation/toolImagePresentation.js";

export interface BridgePermission {
  requestId: string;
  title: string;
  /** 命令、路径、说明和改动预览，按显示顺序拼好。 */
  preview: string;
  critical: boolean;
  requireFullYes: boolean;
  canRemember: boolean;
  /** “本会话允许”实际记住的范围。 */
  rememberScope?: string;
  resolved: boolean;
  action?: PermissionAction;
  approved?: boolean;
  message?: string;
}

export interface BridgeQuestion {
  runId?: string;
  toolCallId: string;
  state: "pending" | "waiting_permission" | "answered" | "skipped" | "ended" | "invalid";
  questions: UserInputQuestions["questions"];
  answers?: Extract<UserInputResponse, { status: "answered" }>["answers"];
  error?: string;
}

export interface BridgeToolCall {
  id: string;
  tool: string;
  icon: ReturnType<typeof toolIcon>;
  verb: string;
  object: string;
  plus?: number;
  minus?: number;
  status: TimelineToolStatus;
  /** 开始时间，工具面板用来核对先后。 */
  time?: string;
  duration?: string;
  /** 内容指纹。界面展开时据此决定是否重新取详情，正文不随时间线推送。 */
  revision: string;
  /** 这次调用和它内部调用的授权请求。 */
  permissions?: BridgePermission[];
}

export interface BridgePhase {
  /** 阶段内第一步的编号；思考正文按它取。 */
  id: string;
  kind: ActivityPhaseKind;
  live: boolean;
  verb: string;
  rest: string;
  waiting?: true;
  summary?: string;
  preview?: string;
  truncated?: boolean;
  expandable?: boolean;
  revision?: string;
  tools?: BridgeToolCall[];
}

export interface BridgeActivity {
  running: boolean;
  toolCount: number;
  summaryAnchor?: string;
  summaryReady?: boolean;
  header: ReturnType<typeof groupSummary>;
  phases: BridgePhase[];
  /** 结果里带图片的调用，图片显示在活动块下方。 */
  images?: { id: string; count: number; caption?: string }[];
  widgets?: string[];
  // 脚本内的卡片没有独立的时间线行，也需要跟随自己的状态和内容刷新。
  widgetStates?: { id: string; status: TimelineToolStatus; revision: string }[];
}

const permissionPreviewCharacters = 24_000;

interface ActivityOptions {
  running: boolean;
  interactive: boolean;
  thinkingSeconds?: number;
  summaryReady?: boolean;
}

const builtActivities = new WeakMap<ActivityStep, { steps: readonly ActivityStep[]; options: ActivityOptions; activity: BridgeActivity }>();

/**
 * 时间线发布的步骤不会原地改写。同一组步骤没有变化时返回上次的对象，
 * 长回合边写正文边刷新时不必重算、重新比较前面的几百次调用。
 */
export function activityOf(steps: readonly ActivityStep[], options: ActivityOptions): BridgeActivity {
  const previous = builtActivities.get(steps[0]!);
  if (previous && previous.steps.length === steps.length && previous.options.running === options.running
    && previous.options.interactive === options.interactive && previous.options.thinkingSeconds === options.thinkingSeconds
    && previous.options.summaryReady === options.summaryReady && steps.every((step, index) => step === previous.steps[index])) return previous.activity;
  const activity = buildActivity(steps, options);
  builtActivities.set(steps[0]!, { steps, options, activity });
  return activity;
}

function buildActivity(steps: readonly ActivityStep[], { running, interactive, thinkingSeconds, summaryReady }: ActivityOptions): BridgeActivity {
  const phases = activityPhases(steps);
  const header = groupSummary(phases, running, thinkingSeconds);
  const tools = steps.flatMap((step) => step.kind === "tool" ? [step.tool] : []);
  const images = tools.flatMap((tool) => {
    const result = toolImages(tool);
    return result ? [{ id: tool.id, count: result.images.length, caption: result.caption }] : [];
  });
  const widgets = tools.filter((tool) => tool.tool === "WidgetRenderer");
  const rootCalls = phases.flatMap(phase => phase.items.flatMap(({ step }) => step.kind === "tool" ? [step.tool] : []));
  return {
    summaryReady,
    summaryAnchor: rootCalls.length > 1 ? rootCalls[0]?.id : undefined,
    running, header, toolCount: tools.length, images: images.length ? images : undefined, widgets: widgets.length ? widgets.map(tool => tool.id) : undefined,
    widgetStates: widgets.length ? widgets.map(tool => ({ id: tool.id, status: tool.status, revision: toolRevision(tool) })) : undefined,
    phases: phases.map((phase) => {
      const live = running && phase.items.some(({ step }) => step.kind === "reasoning" ? !step.completed : step.tool.status === "running" || step.tool.status === "waiting");
      const waiting = running && phase.items.some(({ step }) => step.kind === "tool" && waitsForPermission(step.tool));
      const seconds = phaseThinkingSeconds(phase) ?? (header.thinking === 1 ? thinkingSeconds : undefined);
      const base = { id: phase.items[0]!.step.id, kind: phase.kind, live, ...(waiting ? { verb: "等待你批准", rest: "", waiting: true as const } : phaseLabel(phase, live, seconds)) };
      if (phase.kind !== "thinking") {
        return { ...base, tools: phase.items.flatMap(({ step }) => step.kind === "tool" ? [toolCall(step.tool, interactive)] : []) };
      }
      const text = phaseText(phase);
      return {
        ...base,
        // 限制时间线快照大小，组展开时自动读取长思考全文。
        preview: text.slice(0, 1024), truncated: text.length > 1024,
        summary: reasoningSummaryLine(text.slice(0, 1024), live ? "live" : "settled"), expandable: !live && reasoningExpandable(text),
        revision: `${fingerprint(text)}:${live ? "0" : "1"}`
      };
    })
  };
}

const toolCalls = { interactive: new WeakMap<TimelineTool, BridgeToolCall>(), readOnly: new WeakMap<TimelineTool, BridgeToolCall>() };

/** 一组里只有正在执行的那次调用在变，其余沿用算好的结果。 */
function toolCall(tool: TimelineTool, interactive: boolean): BridgeToolCall {
  const cache = interactive ? toolCalls.interactive : toolCalls.readOnly;
  let call = cache.get(tool);
  if (!call) cache.set(tool, call = describeToolCall(tool, interactive));
  return call;
}

function describeToolCall(tool: TimelineTool, interactive: boolean): BridgeToolCall {
  const row = activityToolRow(tool);
  const permissions = interactive ? [tool, ...(tool.children ?? [])].flatMap((call) => call.permission ? [permissionView(call)] : []) : [];
  return {
    id: tool.id, tool: tool.tool,
    icon: toolIcon(tool.tool),
    verb: toolActivityVerb(tool, row.verb), object: row.object,
    plus: row.plus || undefined, minus: row.minus || undefined, status: tool.status, time: tool.timestamp, duration: toolDuration(tool),
    revision: [tool, ...(tool.children ?? [])].map(toolRevision).join("|"), permissions: permissions.length ? permissions : undefined
  };
}

export function toolDuration(tool: TimelineTool): string | undefined {
  if (tool.durationMs === undefined) return undefined;
  return tool.durationMs < 1_000 ? `${String(tool.durationMs)}ms` : formatDuration(tool.durationMs);
}

function fingerprint(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

const contentHashes = new WeakMap<object, string>();

/** 参数和结果取自事件，不会原地改写。回复流式输出时每次都要核对整轮工具，同一份内容只算一次。 */
function contentHash(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  let hash = contentHashes.get(value);
  if (hash === undefined) contentHashes.set(value, hash = fingerprint(JSON.stringify(value)));
  return hash;
}

function toolRevision(tool: TimelineTool): string {
  // 重连、切换版本和补发结果时，状态、长度或更新条数不变也可能替换正文。
  return fingerprint(JSON.stringify([
    tool.id, tool.tool, tool.status, contentHash(tool.args), contentHash(tool.result), contentHash(tool.modelResult), tool.error, tool.durationMs,
    tool.optimization, tool.updates, tool.command, tool.fileChange, tool.display, tool.path, tool.permission?.resolved
  ]));
}

const imageResults = new WeakMap<object, ReturnType<typeof toolResultImages>>();

/** 校验整段 base64 不便宜，同一份结果只做一次。 */
export function toolImages(tool: TimelineTool): ReturnType<typeof toolResultImages> {
  if (typeof tool.result !== "object" || tool.result === null) return undefined;
  if (!imageResults.has(tool.result)) imageResults.set(tool.result, toolResultImages(tool.result));
  return imageResults.get(tool.result);
}

export function permissionView(tool: TimelineTool): BridgePermission {
  const { requestId, request, resolved, approved, message, action } = tool.permission!;
  return { ...describePermission(requestId, request), resolved, approved, message, action };
}

export function describePermission(requestId: string, request: AgentPermissionEventRequest): BridgePermission {
  const canRemember = request.canRemember !== false;
  const { title, details, reason } = permissionPresentation(request);
  const preview = [
    request.command, request.secondaryTargetPath ? undefined : request.targetPath, details, request.command ? undefined : request.diff ?? request.preview, reason
  ].filter(Boolean).join("\n");
  return {
    requestId, title, preview: preview.slice(0, permissionPreviewCharacters), critical: request.riskLevel === "high" || request.riskLevel === "critical",
    requireFullYes: request.requireFullYes, canRemember, rememberScope: canRemember ? permissionScopeDescription(request) : undefined, resolved: false
  };
}

export function questionView(tool: TimelineTool, running: boolean, activeRunId?: string): BridgeQuestion {
  const input = userInputQuestionsSchema.safeParse(tool.args);
  const response = userInputResponseSchema.safeParse((tool.result as { response?: unknown } | undefined)?.response);
  const state = response.success ? response.data.status
    : !input.success ? "invalid"
    : tool.permission !== undefined && !tool.permission.resolved ? "waiting_permission"
    : running && (tool.status === "running" || tool.status === "waiting") ? "pending" : "ended";
  return {
    runId: tool.runId ?? activeRunId, toolCallId: tool.id, state, questions: input.success ? input.data.questions : [],
    answers: response.success && response.data.status === "answered" ? response.data.answers : undefined, error: tool.error
  };
}
