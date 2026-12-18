import { createHash } from "node:crypto";
import { permissionScopeDescription } from "../../permission/permissionScope.js";
import type { PermissionAction } from "../../permission/PermissionManager.js";
import { permissionPresentation } from "../../permission/presentation.js";
import type { AgentPermissionEventRequest } from "../../runtime/agentEvents.js";
import { userInputQuestionsSchema, userInputResponseSchema, type UserInputQuestions, type UserInputResponse } from "../../runtime/userInput.js";
import {
  activityToolRow, buildActivityPhases, formatDuration, phaseLabel, phaseThinkingSeconds, type ActivityPhase, type ActivityPhaseItem, type ActivityPhaseKind
} from "../renderer/src/chatModel.js";
import { reasoningDetailText, reasoningExpandable, reasoningSummaryLine } from "../renderer/src/reasoningPresentation.js";
import type { TimelineReasoningStep, TimelineTool, TimelineToolStatus, TimelineToolStep } from "../renderer/src/sessionTimeline.js";
import { toolCallTree } from "../renderer/src/toolCallTree.js";
import { toolResultImages } from "../renderer/src/toolImagePresentation.js";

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
  icon: "terminal" | "file" | "wrench";
  verb: string;
  object: string;
  /** 脚本行的 object 是说明文字，悬停显示原动作名。 */
  plus?: number;
  minus?: number;
  status: TimelineToolStatus;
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
  expandable?: boolean;
  revision?: string;
  tools?: BridgeToolCall[];
}

export interface BridgeActivity {
  running: boolean;
  toolCount: number;
  phases: BridgePhase[];
  /** 结果里带图片的调用，图片显示在活动块下方。 */
  images?: { id: string; count: number; caption?: string }[];
  widgets?: string[];
}

type ActivityStep = TimelineToolStep | TimelineReasoningStep;

const permissionPreviewCharacters = 24_000;

/** 内部调用收进所属脚本，再按相邻同类步骤分成阶段。 */
export function activityPhases(steps: readonly ActivityStep[]): ActivityPhase[] {
  const calls = new Map(toolCallTree(steps.flatMap((step) => step.kind === "tool" ? [step.tool] : [])).map((tool) => [tool.id, tool]));
  return buildActivityPhases(steps.flatMap<ActivityPhaseItem>((step, index) => {
    if (step.kind !== "tool") return [{ step, index }];
    const tool = calls.get(step.tool.id);
    return tool ? [{ step: { ...step, tool }, index }] : [];
  }));
}

export function phaseText(phase: ActivityPhase): string {
  return phase.items.flatMap(({ step }) => step.kind === "reasoning" ? [reasoningDetailText(step)] : []).filter(Boolean).join("\n\n");
}

export function buildActivity(steps: readonly ActivityStep[], running: boolean, interactive: boolean, thinkingSeconds?: number): BridgeActivity {
  const phases = activityPhases(steps);
  const thinkingPhases = phases.filter((phase) => phase.kind === "thinking").length;
  const tools = steps.flatMap((step) => step.kind === "tool" ? [step.tool] : []);
  const images = tools.flatMap((tool) => {
    const result = toolImages(tool);
    return result ? [{ id: tool.id, count: result.images.length, caption: result.caption }] : [];
  });
  const widgets = tools.filter((tool) => tool.tool === "WidgetRenderer").map((tool) => tool.id);
  return {
    running, toolCount: tools.length, images: images.length ? images : undefined, widgets: widgets.length ? widgets : undefined,
    phases: phases.map((phase) => {
      const live = running && phase.items.some(({ step }) => step.kind === "reasoning" ? !step.completed : step.tool.status === "running" || step.tool.status === "waiting");
      const waiting = running && phase.items.some(({ step }) => step.kind === "tool" && waitsForPermission(step.tool));
      const seconds = phaseThinkingSeconds(phase) ?? (thinkingPhases === 1 ? thinkingSeconds : undefined);
      const base = { id: phase.items[0]!.step.id, kind: phase.kind, live, ...(waiting ? { verb: "等待确认", rest: "", waiting: true as const } : phaseLabel(phase, live, seconds)) };
      if (phase.kind !== "thinking") {
        return { ...base, tools: phase.items.flatMap(({ step }) => step.kind === "tool" ? [toolCall(step.tool, interactive)] : []) };
      }
      const text = phaseText(phase);
      return {
        ...base, summary: reasoningSummaryLine(text, live ? "live" : "settled"), expandable: !live && reasoningExpandable(text),
        revision: `${fingerprint(text)}:${live ? "0" : "1"}`
      };
    })
  };
}

export function waitsForPermission(tool: TimelineTool): boolean {
  return [tool, ...(tool.children ?? [])].some(({ permission }) => permission !== undefined && !permission.resolved);
}

function toolCall(tool: TimelineTool, interactive: boolean): BridgeToolCall {
  const row = activityToolRow(tool);
  const script = tool.tool === "run_script" || tool.tool === "exec";
  const permissions = interactive ? [tool, ...(tool.children ?? [])].flatMap((call) => call.permission ? [permissionView(call)] : []) : [];
  return {
    id: tool.id, tool: tool.tool,
    icon: script || tool.tool === "Bash" ? "terminal" : ["Read", "Write", "Edit", "apply_patch"].includes(tool.tool) ? "file" : "wrench",
    verb: script ? "执行" : row.verb, object: script ? row.verb : row.object,
    plus: row.plus || undefined, minus: row.minus || undefined, status: tool.status, duration: toolDuration(tool),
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

function toolRevision(tool: TimelineTool): string {
  // 流式卡片会原位替换同样长度的 HTML。脚本子调用也可能只更新结果或错误。
  const content = tool.tool === "WidgetRenderer" || tool.tool === "run_script" || tool.tool === "exec" || tool.parentToolCallId || tool.id.includes(":nested:")
    ? fingerprint(JSON.stringify([tool.id, tool.args, tool.result, tool.modelResult, tool.error, tool.durationMs, tool.optimization, tool.updates]))
    : "";
  return [tool.status, content, tool.updates.length, tool.command?.stdout.length ?? 0, tool.command?.stderr.length ?? 0, tool.result === undefined ? 0 : 1, tool.permission?.resolved === false ? 1 : 0].join(":");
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
