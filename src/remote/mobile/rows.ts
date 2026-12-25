/**
 * 把 Biny 的轮次换成手机应用的消息行：一轮是一条用户消息加一条回复，回复里的文字、思考和工具按步骤排成 parts。
 * 行 ID 在流式输出和落盘后保持不变，手机按它原位更新；纯函数，不读文件。
 */
import { createHash } from "node:crypto";
import type { MessageReaction } from "../../session/reactions.js";
import type { TimelineStep, TimelineTool } from "../../desktop/renderer/src/sessionTimeline.js";
import type { RemoteTimelineTurn } from "../timeline.js";

export type MobilePart = { type: string } & Record<string, unknown>;
export interface MobileRow {
  id: string;
  threadId: string;
  createdAt: string;
  message: { id: string; role: "user" | "assistant"; parts: MobilePart[] };
  metadata: Record<string, unknown>;
}
/** 行背后的 Biny 消息与轮次，翻页、表情、重新生成时用。 */
export interface MobileRowSource { row: MobileRow; turnId?: string; messageId?: string; text?: string; attachments?: MobileAttachment[]; transient?: boolean; queued?: boolean }
export interface MobileAttachment { path: string; name: string; mimeType: string; size?: number }

const activeStatuses = new Set(["running", "waiting_permission"]);
const epoch = "1970-01-01T00:00:00.000Z";

export function attachmentUrl(threadId: string, path: string): string {
  return `/api/biny/attachment?${new URLSearchParams({ thread: threadId, path }).toString()}`;
}

export function mobileReactions(reactions: readonly MessageReaction[] | undefined): Array<{ emoji: string }> | undefined {
  return reactions?.length ? reactions.map(({ emoji }) => ({ emoji })) : undefined;
}

export function userRow(threadId: string, id: string, text: string, createdAt: string, options: { attachments?: MobileAttachment[]; reactions?: readonly MessageReaction[]; turnId?: string; queued?: boolean } = {}): MobileRowSource {
  const parts: MobilePart[] = (options.attachments ?? []).map(item => ({ type: "file", mediaType: item.mimeType, filename: item.name,
    url: item.mimeType.startsWith("image/") ? attachmentUrl(threadId, item.path) : "" }));
  if (text || parts.length === 0) parts.push({ type: "text", text });
  return { row: { id, threadId, createdAt, message: { id, role: "user", parts }, metadata: clean({ reactions: mobileReactions(options.reactions) }) },
    turnId: options.turnId, messageId: id, text, attachments: options.attachments, queued: options.queued };
}

export function turnRows(threadId: string, turn: RemoteTimelineTurn): MobileRowSource[] {
  const rows: MobileRowSource[] = [];
  const startedAt = turn.startedAt ?? turn.timestamp ?? epoch;
  // 同一轮的行按毫秒错开，手机按时间排序时顺序不变。
  let offset = 0;
  const at = (): string => new Date((Date.parse(startedAt) || 0) + offset++).toISOString();
  const anchor = turn.userMessageId;
  const running = activeStatuses.has(turn.status);
  if (!turn.automated && !turn.notice && (turn.user || turn.userAttachments?.length)) {
    rows.push({ ...userRow(threadId, anchor ?? `u:${turn.id}`, turn.user, at(), { attachments: turn.userAttachments, reactions: turn.userReactions, turnId: turn.id }),
      messageId: anchor, transient: anchor === undefined || undefined });
  }
  const base = `a:${anchor ?? turn.assistantMessageId ?? turn.id}`;
  const transient = anchor === undefined && turn.assistantMessageId === undefined;
  let segment = 0;
  let parts: MobilePart[] = [];
  const flush = (last: boolean): void => {
    if (last && !parts.length && turn.assistant) parts.push({ type: "text", text: turn.assistant, state: running ? "streaming" : "done" });
    if (last && turn.error && !running) parts.push({ type: "text", text: turn.error, state: "done" });
    if (parts.length) {
      const id = segment === 0 ? base : `${base}:${String(segment)}`;
      rows.push({ row: { id, threadId, createdAt: at(), message: { id, role: "assistant", parts },
        metadata: clean({ reactions: last ? mobileReactions(turn.assistantReactions) : undefined, model: turn.model?.alias }) },
        turnId: turn.id, messageId: turn.assistantMessageId, transient: transient || undefined });
    }
    segment += 1;
    parts = [];
  };
  turn.steps.forEach((step, index) => {
    if (step.kind === "user") {
      flush(false);
      rows.push(userRow(threadId, step.messageId, step.content, at(), { attachments: step.attachments, turnId: turn.id }));
      return;
    }
    const part = stepPart(step, running && index === turn.steps.length - 1);
    if (part) parts.push(part);
  });
  flush(true);
  for (const pending of turn.pendingSteering ?? []) {
    if (!rows.some(item => item.row.id === pending.messageId)) rows.push(userRow(threadId, pending.messageId, pending.content, at(), { turnId: turn.id }));
  }
  return rows;
}

/** 把等待授权的调用标出来，手机据此在它下面显示授权卡片；电脑还没记下这次调用时补在这一轮的回复末尾。 */
export function withPendingTool(threadId: string, rows: MobileRowSource[], turn: RemoteTimelineTurn, call: { id: string; tool: string; input: Record<string, unknown> }): MobileRowSource[] {
  const state = "approval-requested";
  if (rows.some(({ row }) => row.message.parts.some(part => part.toolCallId === call.id))) {
    return rows.map(source => ({ ...source, row: { ...source.row, message: { ...source.row.message,
      parts: source.row.message.parts.map(part => part.toolCallId === call.id && part.state === "input-available" ? { ...part, state } : part) } } }));
  }
  const part: MobilePart = { type: `tool-${call.tool}`, toolCallId: call.id, state, input: call.input };
  const last = rows.at(-1);
  if (last?.row.message.role === "assistant") {
    const { row } = last;
    return [...rows.slice(0, -1), { ...last, row: { ...row, message: { ...row.message, parts: [...row.message.parts, part] } } }];
  }
  const segments = rows.filter(({ row }) => row.message.role === "assistant").length;
  const base = `a:${turn.userMessageId ?? turn.assistantMessageId ?? turn.id}`;
  const id = segments === 0 ? base : `${base}:${String(segments)}`;
  const createdAt = new Date((last ? Date.parse(last.row.createdAt) : Date.now()) + 1).toISOString();
  return [...rows, { row: { id, threadId, createdAt, message: { id, role: "assistant", parts: [part] }, metadata: clean({ model: turn.model?.alias }) }, turnId: turn.id,
    transient: turn.userMessageId === undefined && turn.assistantMessageId === undefined || undefined }];
}

function stepPart(step: Exclude<TimelineStep, { kind: "user" }>, live: boolean): MobilePart | undefined {
  if (step.kind === "assistant") return step.content ? { type: "text", text: step.content, state: live && !step.completed ? "streaming" : "done" } : undefined;
  if (step.kind === "reasoning") {
    if (!step.content) return undefined;
    return clean({ type: "reasoning", text: step.content, state: live && !step.completed ? "streaming" : "done", reasoningDurationMs: step.durationMs }) as MobilePart;
  }
  return toolPart(step.tool);
}

const toolStates: Partial<Record<TimelineTool["status"], string>> = {
  waiting: "input-available", running: "input-available", success: "output-available", denied: "output-denied"
};

function toolPart(tool: TimelineTool): MobilePart {
  const state = toolStates[tool.status] ?? "output-error";
  return clean({
    type: `tool-${tool.tool}`, toolCallId: tool.id, state, input: tool.args ?? {},
    output: state === "input-available" ? undefined : toolOutput(tool),
    errorText: state === "output-error" ? tool.error ?? (tool.status === "failed" ? "The tool failed." : `The tool was ${tool.status}.`) : undefined
  }) as MobilePart;
}

function toolOutput(tool: TimelineTool): unknown {
  if (tool.command) return clean({ stdout: tool.command.stdout, stderr: tool.command.stderr, exitCode: tool.command.exitCode, durationMs: tool.durationMs });
  if (tool.tool === "AskUserQuestion") return answeredQuestions(tool.result);
  if (tool.result !== undefined) return tool.result;
  return tool.diff !== undefined ? { diff: tool.diff } : undefined;
}

/** 手机按问题原文取回答。 */
function answeredQuestions(result: unknown): unknown {
  const value = result as { questions?: Array<{ id: string; question: string }>; response?: { status?: string; answers?: Array<{ id: string; selected?: string[]; text?: string }> } } | undefined;
  if (!value || !Array.isArray(value.questions)) return result;
  if (value.response?.status !== "answered") return { skipped: true };
  const answers = Object.fromEntries((value.response.answers ?? []).flatMap(answer => {
    const question = value.questions!.find(item => item.id === answer.id);
    return question ? [[question.question, [...answer.selected ?? [], answer.text].filter(Boolean).join(", ")]] : [];
  }));
  return { answers };
}

/** 两次推送之间只是最后几段文字变长、或末尾多出新段落时，返回增量；其它变化返回 undefined，改发整行。 */
export function rowDeltas(previous: MobileRow, next: MobileRow): Array<Record<string, unknown>> | undefined {
  if (JSON.stringify(previous.metadata) !== JSON.stringify(next.metadata)) return undefined;
  const before = previous.message.parts;
  const after = next.message.parts;
  if (after.length < before.length) return undefined;
  const deltas: Array<Record<string, unknown>> = [];
  for (let index = 0; index < before.length; index++) {
    const left = before[index]!;
    const right = after[index]!;
    if (left.type !== right.type || left.toolCallId !== right.toolCallId) return undefined;
    if (left.type === "text" || left.type === "reasoning") {
      const old = left.text as string;
      const text = right.text as string;
      if (!text.startsWith(old)) return undefined;
      if (left.reasoningDurationMs !== right.reasoningDurationMs) return undefined;
      if (text.length > old.length) deltas.push({ type: "text_append", partIndex: index, text: text.slice(old.length) });
      if (left.state !== right.state) {
        if (right.state !== "done") return undefined;
        deltas.push({ type: "text_done", partIndex: index });
      }
      continue;
    }
    if (JSON.stringify(left) === JSON.stringify(right)) continue;
    if (JSON.stringify(left.input) !== JSON.stringify(right.input) || !String(right.state).startsWith("output-")) return undefined;
    deltas.push(clean({ type: "tool_output_set", partIndex: index, toolCallId: right.toolCallId, state: right.state, output: right.output, errorText: right.errorText }));
  }
  for (let index = before.length; index < after.length; index++) deltas.push({ type: "part_add", partIndex: index, part: after[index] });
  return deltas;
}

export function sameRow(left: MobileRow, right: MobileRow): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** 手机的乐观消息 ID 换成稳定的 UUID，作为 Biny 的请求、消息和运行 ID：同一条重发不会执行两次。 */
export function stableRequestId(device: string, sessionId: string, optimisticId: string): string {
  const hex = createHash("sha256").update(`${device}\0${sessionId}\0${optimisticId}`).digest("hex");
  const variant = (8 + (parseInt(hex[16]!, 16) & 3)).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function clean<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;
}
