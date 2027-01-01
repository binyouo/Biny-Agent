import { toolOptimizationSchema } from "./toolOptimization.js";
import { constants, promises as fs, type Stats } from "node:fs";
import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { committedFileChangeSchema } from "../tools/file/fileChange.js";
import {
  assertSessionFileSize,
  maxSessionEventLineBytes,
  maxSessionEvents,
  maxSessionFileBytes,
  readEarlierSessionLines,
  readSessionEventLines
} from "./limits.js";
import { cachedSessionEvents, lookupSessionEvents, previousSessionParse, sameSessionFingerprint, sessionFileFingerprint, type SessionFileFingerprint } from "./parseCache.js";
import { isHeartbeatSessionId, listSessionFileSnapshots, readSessionFileOrCached, sessionIdFromFile, type SessionStorageLocation } from "./store.js";
import type { SessionEvent, SessionTurnStatusEvent } from "./recorder.js";
export type { SessionEvent } from "./recorder.js";
import { publicAssistantMessage, publicUserMessage } from "./publicMessage.js";
import { validateRuntimeEventRecord } from "./runtimeEvent.js";
import { contextCheckpointSchema, contextStateSchema } from "./contextSchema.js";

const sessionListReadConcurrency = 8;
const maxSummaryCacheBytes = 8 * 1024 * 1024;
const sessionUsageSchema = z.record(z.string(), z.unknown());
const reasoningBlockSchema = z.object({
  text: z.string(),
  providerOptions: z.record(z.string(), z.unknown()).optional()
});
const attachmentReferenceSchema = z.object({
  name: z.string(),
  mimeType: z.string(),
  path: z.string(),
  size: z.number().int().nonnegative().optional()
});
const modelRequestAttemptSchema = z.object({
  attempt: z.number().int().positive(),
  durationMs: z.number().finite().nonnegative(),
  status: z.number().int().optional(),
  error: z.string().optional(),
  willRetry: z.boolean(),
  retryDelayMs: z.number().finite().nonnegative().optional()
}).passthrough();
const modelRequestContextSchema = z.object({
  sessionId: z.string().optional(),
  runId: z.string().optional(),
  turnId: z.string().optional(),
  step: z.number().int().nonnegative().optional(),
  operation: z.enum(["agent", "plan", "compaction", "memory", "subagent", "vision"]).optional(),
  promptEpoch: z.number().int().nonnegative().optional(),
  promptEpochReason: z.enum(["initial", "compaction", "rewind", "fork", "provider_changed", "model_changed", "tool_schema_changed"]).optional(),
  promptEpochCreatedAt: z.string().optional(),
  relatedToolCallIds: z.array(z.string()).optional()
}).passthrough();
const modelRequestMetricsSchema = z.object({
  requestId: z.string(),
  provider: z.string(),
  modelId: z.string(),
  startedAt: z.string(),
  durationMs: z.number().finite().nonnegative(),
  timeToFirstEventMs: z.number().finite().nonnegative().optional(),
  timeToFirstOutputMs: z.number().finite().nonnegative().optional(),
  attempts: z.array(modelRequestAttemptSchema),
  status: z.number().int().optional(),
  finishReason: z.enum(["stop", "tool-calls", "length", "error", "aborted", "other"]).optional(),
  usage: sessionUsageSchema.optional(),
  error: z.string().optional(),
  errorCode: z.enum([
    "aborted",
    "timeout",
    "context_overflow",
    "http_error",
    "network_error",
    "protocol_error",
    "provider_error",
    "unknown"
  ]).optional(),
  errorPhase: z.enum(["request", "stream"]).optional(),
  eventCount: z.number().int().nonnegative(),
  requestContext: modelRequestContextSchema.optional(),
  promptShapeDurationMs: z.number().finite().nonnegative().optional(),
  promptShapeStatus: z.enum(["full", "skipped_due_to_budget"]).optional(),
  promptShapeBudgetExceeded: z.boolean().optional()
}).passthrough();
const agentTextContentSchema = z.object({ type: z.literal("text"), text: z.string() }).passthrough();
const agentImageContentSchema = z.object({ type: z.literal("image"), data: z.string(), mimeType: z.string() }).passthrough();
const agentReasoningContentSchema = z.object({
  type: z.literal("reasoning"),
  text: z.string(),
  providerMetadata: z.record(z.string(), z.unknown()).optional()
}).passthrough();
const agentToolCallContentSchema = z.object({
  type: z.literal("toolCall"),
  id: z.string(),
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()),
  invalid: z.boolean().optional(),
  viaToolCall: z.literal(true).optional(),
  geminiArgumentsJson: z.string().optional(),
  providerMetadata: z.record(z.string(), z.unknown()).optional()
}).passthrough();
const persistedAgentMessageSchema = z.discriminatedUnion("role", [
  z.object({
    role: z.literal("assistant"),
    content: z.array(z.discriminatedUnion("type", [agentTextContentSchema, agentReasoningContentSchema, agentToolCallContentSchema])),
    stopReason: z.enum(["stop", "tool-calls", "length", "error", "aborted", "other"]).optional(),
    usage: sessionUsageSchema.optional(),
    errorMessage: z.string().optional(),
    timestamp: z.number().finite().optional()
  }).passthrough(),
  z.object({
    role: z.literal("toolResult"),
    toolCallId: z.string(),
    toolName: z.string(),
    content: z.array(z.discriminatedUnion("type", [agentTextContentSchema, agentImageContentSchema])),
    details: z.unknown().optional(),
    isError: z.boolean().optional(),
    timestamp: z.number().finite().optional()
  }).passthrough()
]);
const sessionImportSourceSchema = z.object({
  format: z.enum(["claude", "chatgpt", "codex"]),
  conversationId: z.string().min(1).optional(),
  toolCallId: z.string().min(1).optional(),
  record: z.number().int().positive(),
  messageId: z.string().min(1).optional(),
  parentMessageId: z.string().min(1).optional()
});
/** 导出只为核对契约清单，见 tests/fixtures/go-contract/session-summary/README.txt。校验事件用 parseSessionEvents。 */
export const sessionEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("user_message"),
    metadata: z.record(z.string(), z.unknown()).optional(),
    content: z.string(),
    attachments: z.array(attachmentReferenceSchema).optional(),
    skills: z.array(z.string()).optional(),
    contextState: contextStateSchema.optional(),
    preparationUsage: z.array(sessionUsageSchema).optional(),
    messageId: z.string().optional(),
    parentMessageId: z.string().optional(),
    slotId: z.string().optional(),
    auditOnly: z.boolean().optional(),
    time: z.string().optional()
  }).passthrough(),
  z.object({
    type: z.literal("assistant_message"),
    metadata: z.record(z.string(), z.unknown()).optional(),
    content: z.string(),
    reasoningContent: z.string().optional(),
    reasoningBlocks: z.array(reasoningBlockSchema).optional(),
    usage: sessionUsageSchema.optional(),
    relatedUsage: z.array(sessionUsageSchema).optional(),
    contextState: contextStateSchema.optional(),
    messageId: z.string().optional(),
    parentMessageId: z.string().optional(),
    slotId: z.string().optional(),
    replyToMessageId: z.string().optional(),
    retryOfMessageId: z.string().optional(),
    auditOnly: z.boolean().optional(),
    time: z.string().optional()
  }).passthrough(),
  z.object({
    type: z.literal("tool_call"),
    parentToolCallId: z.string().optional(),
    tool: z.string(),
    args: z.unknown().optional(),
    toolCallId: z.string().optional(),
    sequence: z.number().finite().optional(),
    assistantContent: z.string().optional(),
    reasoningContent: z.string().optional(),
    reasoningBlocks: z.array(reasoningBlockSchema).optional(),
    auditOnly: z.boolean().optional(),
    time: z.string().optional()
  }).passthrough(),
  z.object({
    type: z.literal("tool_execution"),
    tool: z.string(),
    toolCallId: z.string(),
    sequence: z.number().finite(),
    operationId: z.string(),
    state: z.enum(["not_started", "running", "admitted", "side_effect_committed", "cancel_requested", "cancelled", "succeeded", "failed", "unknown"]),
    change: committedFileChangeSchema.optional(),
    fileChangeIsResult: z.boolean().optional(),
    evidence: z.string().optional(),
    outcomeUnknownReason: z.enum(["host_restarted", "host_shutdown", "timeout", "interrupted", "replaced", "cancelled", "paused", "result_persistence_failed", "unsettled_previous_invocation", "operation_identity_ambiguous", "transport_error"]).optional(),
    retrySafety: z.enum(["safe", "idempotent", "unsafe", "unknown"]).optional(),
    time: z.string().optional()
  }).passthrough(),
  z.object({
    type: z.literal("tool_result"),
    optimization: toolOptimizationSchema.optional(),
    modelResult: z.unknown().optional(),
    tool: z.string(),
    result: z.unknown().optional(),
    toolCallId: z.string().optional(),
    sequence: z.number().finite().optional(),
    relatedUsage: z.array(sessionUsageSchema).optional(),
    executionStatus: z.enum(["cancelled", "succeeded", "failed", "unknown"]).optional(),
    outcomeUnknownReason: z.enum(["host_restarted", "host_shutdown", "timeout", "interrupted", "replaced", "cancelled", "paused", "result_persistence_failed", "unsettled_previous_invocation", "operation_identity_ambiguous", "transport_error"]).optional(),
    recovered: z.boolean().optional(),
    operationId: z.string().optional(),
    evidence: z.string().optional(),
    auditOnly: z.boolean().optional(),
    time: z.string().optional()
  }).passthrough(),
  z.object({
    type: z.literal("agent_message"),
    metadata: z.record(z.string(), z.unknown()).optional(),
    message: persistedAgentMessageSchema,
    messageId: z.string().optional(),
    parentMessageId: z.string().optional(),
    slotId: z.string().optional(),
    replyToMessageId: z.string().optional(),
    retryOfMessageId: z.string().optional(),
    time: z.string().optional()
  }).passthrough(),
  contextCheckpointSchema.extend({
    type: z.literal("context_checkpoint"),
    reason: z.enum(["threshold", "overflow", "manual"]),
    time: z.string().optional()
  }),
  z.object({
    type: z.literal("model_request"),
    metrics: modelRequestMetricsSchema,
    time: z.string().optional()
  }).passthrough(),
  z.object({
    type: z.literal("message_version_selected"),
    messageId: z.string(),
    slotId: z.string(),
    time: z.string().optional()
  }).passthrough(),
  z.object({
    type: z.literal("message_metadata"),
    messageId: z.string().min(1),
    metadata: z.record(z.string(), z.unknown()),
    time: z.string().optional()
  }).passthrough(),
  z.object({
    type: z.literal("turn_interrupted"),
    reason: z.enum(["interrupted", "paused"]),
    content: z.string(),
    time: z.string().optional()
  }).passthrough(),
  z.object({
    type: z.literal("turn_status"),
    status: z.enum(["completed", "incomplete", "blocked", "cancelled", "failed", "aborted"]),
    stopReason: z.string(),
    finishReason: z.string().optional(),
    steps: z.number().int().nonnegative(),
    summary: z.string().optional(),
    resumable: z.boolean().optional(),
    blockedReason: z.string().optional(),
    requiredAction: z.string().optional(),
    affectedTodoIds: z.array(z.string()).optional(),
    time: z.string().optional()
  }).passthrough(),
  z.object({
    type: z.literal("error"),
    message: z.string(),
    detail: z.unknown().optional(),
    relatedUsage: z.array(sessionUsageSchema).optional(),
    time: z.string().optional()
  }).passthrough()
]).and(z.object({ importSource: sessionImportSourceSchema.optional() }).passthrough());

export interface SessionSummary {
  fileName: string;
  firstUserMessage: string;
  lastAssistantMessage: string;
  lastTurnStatus?: SessionTurnStatusEvent;
  eventCount: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * 只读原始字节，但完成与完整解析相同的绑定校验；返回读取后的指纹，供派生缓存按同一身份失效。
 *
 * 读取期间文件被替换、被追加到超过上限或与路径不再同一 inode 时重试，重试仍不稳定就报错，
 * 不能把两次不同内容拼成一份“完整”快照。
 */
export async function readBoundSessionBytes(filePath: string): Promise<{ bytes: Buffer; fingerprint: SessionFileFingerprint }> {
  const handle = await fs.open(filePath, constants.O_RDONLY | noFollowFlag());
  try {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const before = sessionFileFingerprint(await assertStandaloneSessionBinding(filePath, handle));
      assertSessionFileSize(before.size, filePath);
      const bytes = await readWholeSessionFile(handle, before.size);
      const after = sessionFileFingerprint(await assertStandaloneSessionBinding(filePath, handle));
      assertSessionFileSize(after.size, filePath);
      if (sameSessionFingerprint(before, after) && bytes.length === after.size) return { bytes, fingerprint: after };
    }
    throw new Error(`Session changed while being read: ${path.basename(filePath)}`);
  } finally {
    await handle.close();
  }
}

/** 调用方已校验长度，读取后会再次核对文件长度和指纹。正常读满无需再做一次空读。 */
async function readWholeSessionFile(handle: FileHandle, size: number): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(size);
  let totalBytes = 0;
  while (totalBytes < buffer.length) {
    const { bytesRead } = await handle.read(buffer, totalBytes, buffer.length - totalBytes, totalBytes);
    if (bytesRead === 0) break;
    totalBytes += bytesRead;
  }
  return totalBytes === buffer.length ? buffer : buffer.subarray(0, totalBytes);
}

/** Complete validated snapshots are shared; consumers must not mutate their events. */
export async function readSessionEvents(filePath: string): Promise<SessionEvent[]> {
  const handle = await fs.open(filePath, constants.O_RDONLY | noFollowFlag());
  try {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const before = sessionFileFingerprint(await assertStandaloneSessionBinding(filePath, handle));
      assertSessionFileSize(before.size, filePath);
      const previous = previousSessionParse(filePath);
      const cached = lookupSessionEvents(filePath, before);
      if (cached !== undefined) {
        const after = sessionFileFingerprint(await assertStandaloneSessionBinding(filePath, handle));
        assertSessionFileSize(after.size, filePath);
        if (sameSessionFingerprint(before, after)) return cached;
        continue;
      }
      if (before.size > 16 * 1024 * 1024) {
        const events = await readCompleteSessionEvents(handle, before.size);
        const after = sessionFileFingerprint(await assertStandaloneSessionBinding(filePath, handle));
        assertSessionFileSize(after.size, filePath);
        if (!sameSessionFingerprint(before, after)) continue;
        return cachedSessionEvents(filePath, after, () => ({ events, complete: true }));
      }
      const bytes = await readWholeSessionFile(handle, before.size);
      const after = sessionFileFingerprint(await assertStandaloneSessionBinding(filePath, handle));
      assertSessionFileSize(after.size, filePath);
      if (!sameSessionFingerprint(before, after) || bytes.length !== after.size) continue;
      const source = previous?.source;
      const appended = previous !== undefined && source !== undefined
        && source.bytes.at(-1) === 0x0a
        && previous.fingerprint.dev === after.dev && previous.fingerprint.ino === after.ino
        && bytes.length >= source.bytes.length
        && bytes.subarray(0, source.bytes.length).equals(source.bytes);
      const offset = appended ? source.bytes.length : 0;
      const raw = bytes.subarray(offset).toString("utf8");
      return cachedSessionEvents(filePath, after, () => ({
        events: parseSessionEventsWithPrefix(raw, {}, appended ? previous.events : [], appended ? source.newlineCount : 0).events,
        complete: true,
        source: { bytes, newlineCount: (appended ? source.newlineCount : 0) + countNewlines(bytes, offset) }
      }));
    }
    throw new Error(`Session changed repeatedly while reading: ${filePath}`);
  } finally {
    await handle.close();
  }
}

function countNewlines(bytes: Buffer, offset: number): number {
  let count = 0;
  for (let index = bytes.indexOf(0x0a, offset); index !== -1; index = bytes.indexOf(0x0a, index + 1)) count += 1;
  return count;
}

export async function readSessionEventsForBackfill(
  filePath: string,
  previousBytes: number
): Promise<{ events: SessionEvent[]; byteLength: number; contentHash: string; prefixHash?: string; prefixEventCount?: number }> {
  const { bytes } = await readBoundSessionBytes(filePath);
  const events = parseSessionEvents(bytes.toString("utf8"));
  const validPrefix = Number.isSafeInteger(previousBytes) && previousBytes >= 0 && previousBytes <= bytes.length;
  const prefix = validPrefix ? bytes.subarray(0, previousBytes) : undefined;
  return {
    events,
    byteLength: bytes.length,
    contentHash: createHash("sha256").update(bytes).digest("hex"),
    prefixHash: prefix === undefined ? undefined : createHash("sha256").update(prefix).digest("hex"),
    prefixEventCount: prefix === undefined || previousBytes > 0 && prefix.at(-1) !== 0x0a ? undefined
      : previousBytes === bytes.length ? events.length : parseSessionEvents(prefix.toString("utf8")).length
  };
}

export async function readStoredSessionEvents(
  workspaceRoot: string,
  session: string | undefined
): Promise<{ filePath: string; events: SessionEvent[]; truncated: boolean; sizeBytes: number; summary?: SessionSummary }> {
  const result = await readSessionFileOrCached(workspaceRoot, session,
    (filePath, stat) => lookupSessionEvents(filePath, sessionFileFingerprint(stat)),
    async (handle, filePath, stat) => {
      assertSessionFileSize(stat.size, filePath);
      return readCompleteSessionEvents(handle, stat.size);
    });
  const events = cachedSessionEvents(result.filePath, sessionFileFingerprint(result.stat), () => ({ events: result.value, complete: true }));
  return {
    filePath: result.filePath,
    events,
    truncated: false,
    sizeBytes: result.stat.size,
    summary: summarizeSessionEvents(path.basename(result.filePath), events, result.stat)
  };
}

/** 仅用于浏览，不能放进完整回放缓存，也不能用来恢复运行中的任务。 */
export async function readSessionHistoryPage(workspaceRoot: string, session: string, before?: string) {
  const result = await readSessionFileOrCached(workspaceRoot, session, () => undefined, async (handle, filePath, stat) => {
    const identity = `${stat.dev}:${stat.ino}:${stat.birthtimeMs}:`;
    const end = before === undefined ? stat.size : Number(before.slice(identity.length));
    if (before !== undefined && (before !== identity + end || !Number.isSafeInteger(end) || end <= 0 || end >= stat.size)) {
      throw new Error("会话历史已变更，请重新打开。");
    }
    const events: SessionEvent[] = [];
    let earlierCursor: string | undefined;
    let turns = 0;
    let checkpoint = false;
    for await (const { offset, line } of readEarlierSessionLines(handle, end)) {
      assertSessionFileSize(end - offset, filePath);
      const event = parseSessionEvents(line)[0];
      if (!event) continue;
      if (events.length >= maxSessionEvents) throw new Error("Session page exceeds the maximum event count.");
      events.push(event);
      // 切换版本或重试可能引用页外的消息树，保留完整祖先链。
      if (event.type === "message_version_selected" || ((event.type === "agent_message" || event.type === "assistant_message") && event.retryOfMessageId)) {
        assertSessionFileSize(end, filePath);
        return { events: await readCompleteSessionEvents(handle, end), earlierCursor: undefined, first: undefined };
      }
      if (event.type === "context_checkpoint") checkpoint = true;
      if (event.type !== "user_message" || event.auditOnly || event.metadata?.source === "subagent") continue;
      turns++;
      if (before ? turns >= 30 : turns >= 80 || (checkpoint && turns >= 20)) {
        if (offset) earlierCursor = identity + offset;
        break;
      }
    }
    // 冷启动还没有侧栏摘要时，也不能把本页第一句话误当成会话标题。
    let first: SessionEvent | undefined;
    if (earlierCursor && !before) {
      for await (const event of validatedHistoryEvents(handle, stat.size)) {
        if (event.type === "user_message" && !event.auditOnly) {
          first = event;
          break;
        }
      }
    }
    return { events: events.reverse(), earlierCursor, first };
  });
  const { events, earlierCursor } = result.value;
  const { filePath, stat } = result;
  const cached = summaryCache.get(filePath);
  let summary = cached && sameSessionFingerprint(cached.fingerprint, sessionFileFingerprint(stat)) ? cached.summary : undefined;
  summary ??= summarizeSessionEvents(path.basename(filePath), events, stat);
  if (summary && earlierCursor && summary.eventCount === events.length) {
    const first = result.value.first;
    summary = {
      ...summary,
      firstUserMessage: first?.type === "user_message" ? publicUserMessage(first.content) : summary.firstUserMessage,
      eventCount: Math.max(events.length, events.at(-1)?.runtime?.eventSeq ?? 0),
      createdAt: first?.time ?? stat.birthtime.toISOString()
    };
  }
  return { events, earlierCursor, summary, sizeBytes: stat.size };
}

async function readCompleteSessionEvents(handle: FileHandle, size: number): Promise<SessionEvent[]> {
  const events: SessionEvent[] = [];
  for await (const event of validatedHistoryEvents(handle, size)) {
    if (events.length >= maxSessionEvents) throw new Error(`Session cannot contain more than ${String(maxSessionEvents)} events.`);
    events.push(event);
  }
  return events;
}

async function* validatedHistoryEvents(handle: FileHandle, size: number): AsyncGenerator<SessionEvent> {
  let lineNumber = 0;
  for await (const line of readSessionEventLines(handle, size)) {
    lineNumber++;
    for (const event of parseSessionEventsWithPrefix(line, {}, [], lineNumber - 1).events) yield event;
  }
}

/** 摘要里取自文件内容的各项。没有 time 时的兜底取自文件的时间，由 readSessionSummarySnapshot 补。 */
export interface SessionFileSummary {
  hasUserMessage: boolean;
  firstUserMessage: string;
  lastAssistantMessage: string;
  lastTurnStatus?: SessionTurnStatusEvent;
  eventCount: number;
  firstTime?: string;
  lastTime?: string;
}

/**
 * 代替逐行解析算出摘要。handle 是已经核对过的句柄，调用方在前后各核对一次指纹，变了就丢掉结果。
 * 结果会写进持久缓存，必须与逐行解析完全相同；算不了时返回 undefined，由原有实现计算并报错。
 */
export type SessionFileSummarizer = (request: SessionFileRequest) => Promise<SessionFileSummary | undefined>;

/** 已经打开并核对过的一个会话文件。size 是核对时的大小。 */
export interface SessionFileRequest {
  handle: FileHandle;
  filePath: string;
  size: number;
  storage: SessionStorageLocation;
}

/** 一行在会话文件里的位置。line 从 1 数，length 不含换行。 */
export interface SessionLinePosition { line: number; offset: number; length: number }

/** 读出一条 turn_status，要求与 readSessionEventLine 相同，不是 turn_status 也抛出。 */
export async function readTurnStatusLine(handle: FileHandle, size: number, position: SessionLinePosition): Promise<SessionTurnStatusEvent> {
  const event = await readSessionEventLine(handle, size, position);
  if (event.type !== "turn_status") throw new Error("The turn status position holds another event.");
  return event;
}

/** 读出一行事件，解析和校验与逐行读取时相同。位置来自另一个进程：不是恰好一整行就抛出。 */
export async function readSessionEventLine(handle: Pick<FileHandle, "read">, size: number, { line, offset, length }: SessionLinePosition): Promise<SessionEvent> {
  // 连同前后的换行一起读，确认两端都在行的边界上。
  const start = Math.max(0, offset - 1);
  const end = offset + length + 1;
  if (length < 1 || length > maxSessionEventLineBytes || end > size) throw new Error("The event position is out of range.");
  const bytes = Buffer.alloc(end - start);
  for (let read = 0; read < bytes.length;) {
    const { bytesRead } = await handle.read(bytes, read, bytes.length - read, start + read);
    if (bytesRead === 0) throw new Error("Session changed while reading history.");
    read += bytesRead;
  }
  const content = bytes.subarray(offset - start);
  if (offset > 0 && bytes[0] !== 0x0a || content.indexOf(0x0a) !== length) throw new Error("The event position is not a whole line.");
  const event = parseSessionEventsWithPrefix(content.toString("utf8"), {}, [], line - 1).events[0];
  if (!event) throw new Error("The event position holds no event.");
  return event;
}

export async function readSessionSummary(
  workspaceRoot: string,
  session: string | undefined,
  summarizeFile?: SessionFileSummarizer
): Promise<SessionSummary | undefined> {
  return (await readSessionSummarySnapshot(workspaceRoot, session, summarizeFile)).summary;
}

async function readSessionSummarySnapshot(
  workspaceRoot: string,
  session: string | undefined,
  summarizeFile?: SessionFileSummarizer
): Promise<{ summary: SessionSummary | undefined; fingerprint: SessionFileFingerprint }> {
  const lookup = (filePath: string, stat: Stats): { summary: SessionSummary | undefined } | undefined => {
    const entry = summaryCache.get(filePath);
    const fingerprint = sessionFileFingerprint(stat);
    if (entry && sameSessionFingerprint(entry.fingerprint, fingerprint)) {
      return { summary: entry.summary === undefined ? undefined : structuredClone(entry.summary) };
    }
    const previous = previousSessionParse(filePath);
    if (!previous || !sameSessionFingerprint(previous.fingerprint, fingerprint)) return undefined;
    const events = lookupSessionEvents(filePath, fingerprint);
    return events === undefined ? undefined : { summary: structuredClone(summarizeSessionEvents(path.basename(filePath), events, stat)) };
  };
  // 一次读取最多问一次 summarizeFile，不占逐行解析的重试次数。没有结果、出错或者期间文件变了，都重新打开文件从头逐行解析：
  // 文件正在被追加时，成功的机会和报错都与没有 summarizeFile 时相同。
  const computed = summarizeFile && await readSessionFileOrCached(workspaceRoot, session, lookup, async (handle, filePath, stat, storage) => {
    const facts = await summarizeFile({ handle, filePath, size: stat.size, storage });
    return facts && { summary: summaryFromFile(filePath, facts, stat) };
  }, 1).catch(() => undefined);
  const result = computed?.value ? { ...computed, value: computed.value }
    : await readSessionFileOrCached(workspaceRoot, session, lookup, async (handle, filePath, stat) => ({ summary: await summarizeSessionLines(handle, filePath, stat) }));
  const summary = result.value.summary;
  const fingerprint = sessionFileFingerprint(result.stat);
  const weight = Buffer.byteLength(JSON.stringify(summary) ?? "") + 256;
  const previous = summaryCache.get(result.filePath);
  if (previous) summaryCacheBytes -= previous.weight;
  summaryCache.delete(result.filePath);
  if (weight > maxSummaryCacheBytes) return { summary, fingerprint };
  summaryCache.set(result.filePath, { fingerprint, summary: structuredClone(summary), weight });
  summaryCacheBytes += weight;
  while (summaryCache.size > 4096 || summaryCacheBytes > maxSummaryCacheBytes) {
    const oldest = summaryCache.keys().next();
    if (oldest.done) break;
    summaryCacheBytes -= summaryCache.get(oldest.value)!.weight;
    summaryCache.delete(oldest.value);
  }
  return { summary, fingerprint };
}

function summaryFromFile(filePath: string, facts: SessionFileSummary, stat: Stats): SessionSummary | undefined {
  const { hasUserMessage, firstUserMessage, lastAssistantMessage, lastTurnStatus, eventCount, firstTime, lastTime } = facts;
  return hasUserMessage ? {
    fileName: path.basename(filePath), firstUserMessage, lastAssistantMessage, lastTurnStatus, eventCount,
    createdAt: firstTime ?? stat.birthtime.toISOString(), updatedAt: lastTime ?? stat.mtime.toISOString()
  } : undefined;
}

/** 逐行解析整个文件得到摘要，只留下摘要要用的事件。 */
async function summarizeSessionLines(handle: FileHandle, filePath: string, stat: Stats): Promise<SessionSummary | undefined> {
  let firstUser: SessionEvent | undefined;
  let lastAssistant: SessionEvent | undefined;
  let lastTurnStatus: SessionTurnStatusEvent | undefined;
  let firstTime: string | undefined;
  let lastTime: string | undefined;
  let eventCount = 0;
  for await (const event of validatedHistoryEvents(handle, stat.size)) {
    eventCount++;
    firstTime ??= event.time;
    lastTime = event.time ?? lastTime;
    if (!firstUser && event.type === "user_message"
      && !(event.auditOnly && (event.metadata?.queuedDelivery === "steer" || event.metadata?.queuedDelivery === "queue"))) firstUser = event;
    if (event.type === "assistant_message" && event.content) lastAssistant = event;
    if (event.type === "turn_status") lastTurnStatus = event;
  }
  const summaryEvents = [firstUser, lastAssistant, lastTurnStatus].filter((event): event is SessionEvent => event !== undefined);
  const summary = summarizeSessionEvents(path.basename(filePath), summaryEvents, stat);
  return summary ? { ...summary, eventCount, createdAt: firstTime ?? stat.birthtime.toISOString(), updatedAt: lastTime ?? stat.mtime.toISOString() } : undefined;
}

const summaryCache = new Map<string, { fingerprint: SessionFileFingerprint; summary: SessionSummary | undefined; weight: number }>();
let summaryCacheBytes = 0;

export function summarizeSessionEvents(
  fileName: string,
  events: readonly SessionEvent[],
  stat: Pick<Stats, "birthtime" | "mtime">
): SessionSummary | undefined {
  const firstUser = events.find((event): event is Extract<SessionEvent, { type: "user_message" }> => event.type === "user_message"
    && !(event.auditOnly && (event.metadata?.queuedDelivery === "steer" || event.metadata?.queuedDelivery === "queue")));
  if (!firstUser) return undefined;
  const firstUserMessage = publicUserMessage(firstUser.content);
  let lastAssistant: Extract<SessionEvent, { type: "assistant_message" }> | undefined;
  let lastTurnStatus: SessionTurnStatusEvent | undefined;
  let lastTime: string | undefined;
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]!;
    if (!lastAssistant && event.type === "assistant_message" && event.content) lastAssistant = event;
    if (!lastTurnStatus && event.type === "turn_status") lastTurnStatus = event;
    if (lastTime === undefined && typeof event.time === "string") lastTime = event.time;
    if (lastAssistant && lastTurnStatus && lastTime !== undefined) break;
  }
  const lastAssistantMessage = publicAssistantMessage(lastAssistant?.content ?? "");
  const firstTime = events.find((event) => typeof event.time === "string")?.time;
  return {
    fileName,
    firstUserMessage,
    lastAssistantMessage,
    lastTurnStatus,
    eventCount: events.length,
    createdAt: firstTime ?? stat.birthtime.toISOString(),
    updatedAt: lastTime ?? stat.mtime.toISOString()
  };
}

export interface ParseSessionEventsOptions {
  overflow?: "reject" | "truncate";
}

export interface ParsedSessionEvents {
  events: SessionEvent[];
  truncated: boolean;
}

export function parseSessionEvents(raw: string, options: ParseSessionEventsOptions = {}): SessionEvent[] {
  return parseSessionEventsDetailed(raw, options).events;
}

export function parseSessionEventsDetailed(raw: string, options: ParseSessionEventsOptions = {}): ParsedSessionEvents {
  return parseSessionEventsWithPrefix(raw, options, [], 0);
}

function parseSessionEventsWithPrefix(
  raw: string,
  options: ParseSessionEventsOptions,
  prefix: readonly SessionEvent[],
  precedingLines: number
): ParsedSessionEvents {
  const overflow = options.overflow ?? "reject";
  const totalBytes = Buffer.byteLength(raw, "utf8");
  if (totalBytes > maxSessionFileBytes && overflow === "reject") {
    throw new Error(`Session exceeds the maximum size of ${String(maxSessionFileBytes)} bytes.`);
  }
  const events: SessionEvent[] = [...prefix];
  let truncated = false;
  let head = 0;
  let lineNumber = precedingLines;
  let lineStart = 0;
  while (lineStart <= raw.length) {
    const newlineIndex = raw.indexOf("\n", lineStart);
    const terminated = newlineIndex !== -1;
    const lineEnd = terminated ? newlineIndex : raw.length;
    const line = raw.slice(lineStart, lineEnd);
    lineNumber += 1;
    const lineBytes = Buffer.byteLength(line, "utf8");
    if (lineBytes > maxSessionEventLineBytes) {
      throw new Error(`Session event line ${String(lineNumber)} exceeds the maximum size of ${String(maxSessionEventLineBytes)} bytes.`);
    }
    if (!line) {
      if (!terminated) break;
      lineStart = lineEnd + 1;
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (error) {
      if (!terminated) break;
      throw new Error(`Invalid JSONL event at line ${String(lineNumber)}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (events.length >= maxSessionEvents) {
      if (overflow === "reject") {
        throw new Error(`Session cannot contain more than ${String(maxSessionEvents)} events.`);
      }
      truncated = true;
    }
    const event = validateSessionEvent(parsed, lineNumber);
    if (!validateRuntimeEventRecord(event.runtime)) {
      throw new Error(`Invalid runtime event metadata at line ${String(lineNumber)}.`);
    }
    if (events.length < maxSessionEvents) events.push(event);
    else {
      events[head] = event;
      head = (head + 1) % maxSessionEvents;
    }
    if (!terminated) break;
    lineStart = lineEnd + 1;
  }
  return { events: head === 0 ? events : [...events.slice(head), ...events.slice(0, head)], truncated };
}

export async function listSessionSummaries(workspaceRoot: string, includeHeartbeat = true,
  projection?: SessionSummaryProjection, summarizeFile?: SessionFileSummarizer): Promise<SessionSummary[]> {
  const files = (await listSessionFileSnapshots(workspaceRoot))
    .filter(({ fileName }) => includeHeartbeat || !isHeartbeatSessionId(sessionIdFromFile(fileName)));
  const summaries: Array<SessionSummary | undefined> = new Array(files.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(sessionListReadConcurrency, files.length) }, async () => {
    while (nextIndex < files.length) {
      const index = nextIndex;
      nextIndex += 1;
      const { fileName, filePath, stat } = files[index]!;
      try {
        const fingerprint = sessionFileFingerprint(stat);
        const stored = projection?.get(fileName, fingerprint);
        if (stored) { summaries[index] = stored.summary; continue; }
        const cached = summaryCache.get(filePath);
        if (cached && sameSessionFingerprint(cached.fingerprint, fingerprint)) {
          summaries[index] = structuredClone(cached.summary);
          projection?.put(fileName, cached);
          continue;
        }
        const current = await readSessionSummarySnapshot(workspaceRoot, fileName, summarizeFile);
        summaries[index] = current.summary;
        projection?.put(fileName, current);
      } catch {}
    }
  });
  await Promise.all(workers);
  return summaries
    .filter((summary): summary is SessionSummary => summary !== undefined)
    .sort((a, b) => sessionTime(b.updatedAt) - sessionTime(a.updatedAt) || b.fileName.localeCompare(a.fileName));
}

export interface SessionSummaryProjection {
  get(fileName: string, fingerprint: SessionFileFingerprint): { summary: SessionSummary | undefined } | undefined;
  put(fileName: string, state: { fingerprint: SessionFileFingerprint; summary: SessionSummary | undefined }): void;
}

function sessionTime(value: string): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

async function assertStandaloneSessionBinding(filePath: string, handle: FileHandle): Promise<Stats> {
  const descriptorStat = await handle.stat();
  const pathStat = await fs.lstat(filePath);
  if (
    !descriptorStat.isFile()
    || descriptorStat.nlink !== 1
    || pathStat.isSymbolicLink()
    || !pathStat.isFile()
    || pathStat.nlink !== 1
    || pathStat.dev !== descriptorStat.dev
    || pathStat.ino !== descriptorStat.ino
  ) {
    throw new Error(`Session must be a single-link regular .jsonl file: ${filePath}`);
  }
  return descriptorStat;
}

function noFollowFlag(): number {
  return typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
}

const validExecutionStatuses = new Set(["cancelled", "succeeded", "failed", "unknown"]);
const validOutcomeUnknownReasons = new Set([
  "host_restarted", "host_shutdown", "timeout", "interrupted", "replaced", "cancelled", "paused",
  "result_persistence_failed", "unsettled_previous_invocation", "operation_identity_ambiguous", "transport_error"
]);
const validTurnStatuses = new Set(["completed", "incomplete", "blocked", "cancelled", "failed", "aborted"]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === "string";
}

function isOptionalBoolean(value: unknown): boolean {
  return value === undefined || typeof value === "boolean";
}

function isOptionalFiniteNumber(value: unknown): boolean {
  return value === undefined || (typeof value === "number" && Number.isFinite(value));
}

function isOptionalRecord(value: unknown): boolean {
  return value === undefined || isPlainRecord(value);
}

function isOptionalStringArray(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.every((item) => typeof item === "string"));
}

/**
 * 常见合法事件的快速路径校验：只放行与 sessionEventSchema 完全等价的无嵌套子结构事件，
 * 遇到嵌套字段（attachments、contextState、optimization、importSource 等）或任何非法字段时
 * 一律回退 Zod，保留完整契约与精确报错信息。
 */
function fastValidateSessionEvent(value: unknown): SessionEvent | undefined {
  if (!isPlainRecord(value) || value.importSource !== undefined) return undefined;
  const type = value.type;
  if (type === "user_message") {
    if (
      typeof value.content === "string"
      && value.attachments === undefined
      && value.contextState === undefined
      && value.preparationUsage === undefined
      && isOptionalRecord(value.metadata)
      && isOptionalStringArray(value.skills)
      && isOptionalString(value.messageId)
      && isOptionalString(value.parentMessageId)
      && isOptionalString(value.slotId)
      && isOptionalBoolean(value.auditOnly)
      && isOptionalString(value.time)
    ) return value as unknown as SessionEvent;
    return undefined;
  }
  if (type === "assistant_message") {
    if (
      typeof value.content === "string"
      && value.reasoningBlocks === undefined
      && value.relatedUsage === undefined
      && value.contextState === undefined
      && isOptionalRecord(value.metadata)
      && isOptionalString(value.reasoningContent)
      && isOptionalRecord(value.usage)
      && isOptionalString(value.messageId)
      && isOptionalString(value.parentMessageId)
      && isOptionalString(value.slotId)
      && isOptionalString(value.replyToMessageId)
      && isOptionalString(value.retryOfMessageId)
      && isOptionalBoolean(value.auditOnly)
      && isOptionalString(value.time)
    ) return value as unknown as SessionEvent;
    return undefined;
  }
  if (type === "tool_call") {
    if (
      typeof value.tool === "string"
      && value.reasoningBlocks === undefined
      && isOptionalString(value.parentToolCallId)
      && isOptionalString(value.toolCallId)
      && isOptionalFiniteNumber(value.sequence)
      && isOptionalString(value.assistantContent)
      && isOptionalString(value.reasoningContent)
      && isOptionalBoolean(value.auditOnly)
      && isOptionalString(value.time)
    ) return value as unknown as SessionEvent;
    return undefined;
  }
  if (type === "tool_result") {
    if (
      typeof value.tool === "string"
      && value.optimization === undefined
      && value.relatedUsage === undefined
      && isOptionalString(value.toolCallId)
      && isOptionalFiniteNumber(value.sequence)
      && (value.executionStatus === undefined || (typeof value.executionStatus === "string" && validExecutionStatuses.has(value.executionStatus)))
      && (value.outcomeUnknownReason === undefined || (typeof value.outcomeUnknownReason === "string" && validOutcomeUnknownReasons.has(value.outcomeUnknownReason)))
      && isOptionalBoolean(value.recovered)
      && isOptionalString(value.operationId)
      && isOptionalString(value.evidence)
      && isOptionalBoolean(value.auditOnly)
      && isOptionalString(value.time)
    ) return value as unknown as SessionEvent;
    return undefined;
  }
  if (type === "turn_status") {
    if (
      typeof value.status === "string" && validTurnStatuses.has(value.status)
      && typeof value.stopReason === "string"
      && typeof value.steps === "number" && Number.isInteger(value.steps) && value.steps >= 0
      && isOptionalString(value.finishReason)
      && isOptionalString(value.summary)
      && isOptionalBoolean(value.resumable)
      && isOptionalString(value.blockedReason)
      && isOptionalString(value.requiredAction)
      && isOptionalStringArray(value.affectedTodoIds)
      && isOptionalString(value.time)
    ) return value as unknown as SessionEvent;
    return undefined;
  }
  return undefined;
}

function validateSessionEvent(value: unknown, lineNumber: number): SessionEvent {
  const fast = fastValidateSessionEvent(value);
  if (fast !== undefined) return fast;
  const parsed = sessionEventSchema.safeParse(value);
  if (parsed.success) return parsed.data as SessionEvent;
  const detail = parsed.error.issues
    .map((issue) => `${issue.path.length ? issue.path.join(".") : "event"}: ${issue.message}`)
    .join("; ");
  throw new Error(`Invalid session event at line ${String(lineNumber)}: ${detail}`);
}
