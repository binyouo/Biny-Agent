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
  readEarlierSessionLines
} from "./limits.js";
import { cachedSessionEvents, lookupSessionEvents, previousSessionParse, sameSessionFingerprint, sessionFileFingerprint, type SessionFileFingerprint } from "./parseCache.js";
import { isHeartbeatSessionId, listSessionFileSnapshots, readSessionFileOrCached, sessionIdFromFile } from "./store.js";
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
const sessionEventSchema = z.discriminatedUnion("type", [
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
      await forEachHistoryEvent(handle, stat.size, (event) => {
        if (event.type === "user_message" && !event.auditOnly) {
          first = event;
          return false;
        }
        return undefined;
      });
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

const historyReadChunkBytes = 256 * 1024;

function parseValidatedHistoryLine(line: string, lineNumber: number, terminated: boolean): SessionEvent | undefined {
  if (!line) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch (error) {
    if (!terminated) return undefined;
    throw new Error(`Invalid JSONL event at line ${String(lineNumber)}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const event = validateSessionEvent(parsed, lineNumber);
  if (!validateRuntimeEventRecord(event.runtime)) {
    throw new Error(`Invalid runtime event metadata at line ${String(lineNumber)}.`);
  }
  return event;
}

/** 直接按块扫描并解析已落盘 JSONL，避免逐行 async generator 微任务与二次切片开销。返回 false 可提前终止。 */
async function forEachHistoryEvent(
  handle: FileHandle,
  size: number,
  onEvent: (event: SessionEvent) => boolean | void
): Promise<void> {
  if (!Number.isSafeInteger(size) || size < 0) throw new Error("Session has an unreadable size.");
  let offset = 0;
  let parts: Buffer[] = [];
  let lineBytes = 0;
  let lineNumber = 1;
  while (offset < size) {
    const buffer = Buffer.allocUnsafe(Math.min(historyReadChunkBytes, size - offset));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
    if (bytesRead === 0) throw new Error("Session changed while reading history.");
    offset += bytesRead;
    let start = 0;
    if (parts.length) {
      const firstNewline = buffer.indexOf(0x0a, 0);
      if (firstNewline < 0 || firstNewline >= bytesRead) {
        lineBytes += bytesRead;
        if (lineBytes > maxSessionEventLineBytes) {
          throw new Error(`Session event line ${String(lineNumber)} exceeds the maximum size of ${String(maxSessionEventLineBytes)} bytes.`);
        }
        parts.push(buffer.subarray(0, bytesRead));
        continue;
      }
      lineBytes += firstNewline;
      if (lineBytes > maxSessionEventLineBytes) {
        throw new Error(`Session event line ${String(lineNumber)} exceeds the maximum size of ${String(maxSessionEventLineBytes)} bytes.`);
      }
      parts.push(buffer.subarray(0, firstNewline));
      const line = Buffer.concat(parts, lineBytes).toString("utf8");
      parts = [];
      lineBytes = 0;
      const event = parseValidatedHistoryLine(line, lineNumber, true);
      lineNumber++;
      start = firstNewline + 1;
      if (event !== undefined && onEvent(event) === false) return;
    }
    // 块内完整行一次性解码为 UTF-8 字符串，避免数千次跨 C++/JS 边界的逐行 buffer.toString 调用。
    const lastNewline = start < bytesRead ? buffer.lastIndexOf(0x0a, bytesRead - 1) : -1;
    if (lastNewline >= start) {
      const text = buffer.toString("utf8", start, lastNewline);
      let pos = 0;
      while (pos <= text.length) {
        const nl = text.indexOf("\n", pos);
        const line = nl === -1 ? text.slice(pos) : text.slice(pos, nl);
        const event = parseValidatedHistoryLine(line, lineNumber, true);
        lineNumber++;
        if (event !== undefined && onEvent(event) === false) return;
        if (nl === -1) break;
        pos = nl + 1;
      }
      start = lastNewline + 1;
    }
    if (start < bytesRead) {
      lineBytes = bytesRead - start;
      parts.push(buffer.subarray(start, bytesRead));
    }
  }
  if (lineBytes) {
    const line = Buffer.concat(parts, lineBytes).toString("utf8");
    const event = parseValidatedHistoryLine(line, lineNumber, false);
    if (event !== undefined) onEvent(event);
  }
}

async function readCompleteSessionEvents(handle: FileHandle, size: number): Promise<SessionEvent[]> {
  const events: SessionEvent[] = [];
  await forEachHistoryEvent(handle, size, (event) => {
    if (events.length >= maxSessionEvents) throw new Error(`Session cannot contain more than ${String(maxSessionEvents)} events.`);
    events.push(event);
  });
  return events;
}

export async function readSessionSummary(
  workspaceRoot: string,
  session: string | undefined
): Promise<SessionSummary | undefined> {
  return (await readSessionSummarySnapshot(workspaceRoot, session)).summary;
}

async function readSessionSummarySnapshot(
  workspaceRoot: string,
  session: string | undefined
): Promise<{ summary: SessionSummary | undefined; fingerprint: SessionFileFingerprint }> {
  const result = await readSessionFileOrCached(workspaceRoot, session, (filePath, stat) => {
    const entry = summaryCache.get(filePath);
    const fingerprint = sessionFileFingerprint(stat);
    if (entry && sameSessionFingerprint(entry.fingerprint, fingerprint)) {
      return { summary: entry.summary === undefined ? undefined : structuredClone(entry.summary) };
    }
    const previous = previousSessionParse(filePath);
    if (!previous || !sameSessionFingerprint(previous.fingerprint, fingerprint)) return undefined;
    const events = lookupSessionEvents(filePath, fingerprint);
    return events === undefined ? undefined : { summary: structuredClone(summarizeSessionEvents(path.basename(filePath), events, stat)) };
  }, async (handle, filePath, stat) => {
    let firstUser: SessionEvent | undefined;
    let lastAssistant: SessionEvent | undefined;
    let lastTurnStatus: SessionTurnStatusEvent | undefined;
    let firstTime: string | undefined;
    let lastTime: string | undefined;
    let eventCount = 0;
    await forEachHistoryEvent(handle, stat.size, (event) => {
      eventCount++;
      firstTime ??= event.time;
      lastTime = event.time ?? lastTime;
      if (!firstUser && event.type === "user_message"
        && !(event.auditOnly && (event.metadata?.queuedDelivery === "steer" || event.metadata?.queuedDelivery === "queue"))) firstUser = event;
      if (event.type === "assistant_message" && event.content) lastAssistant = event;
      if (event.type === "turn_status") lastTurnStatus = event;
    });
    const summaryEvents = [firstUser, lastAssistant, lastTurnStatus].filter((event): event is SessionEvent => event !== undefined);
    const summary = summarizeSessionEvents(path.basename(filePath), summaryEvents, stat);
    return { summary: summary ? { ...summary, eventCount, createdAt: firstTime ?? stat.birthtime.toISOString(), updatedAt: lastTime ?? stat.mtime.toISOString() } : undefined };
  });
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
  if (overflow === "reject" && raw.length * 3 > maxSessionFileBytes && Buffer.byteLength(raw, "utf8") > maxSessionFileBytes) {
    throw new Error(`Session exceeds the maximum size of ${String(maxSessionFileBytes)} bytes.`);
  }
  const events: SessionEvent[] = prefix.length ? [...prefix] : [];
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
    if (line.length * 3 > maxSessionEventLineBytes && Buffer.byteLength(line, "utf8") > maxSessionEventLineBytes) {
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
  projection?: SessionSummaryProjection): Promise<SessionSummary[]> {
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
        const current = await readSessionSummarySnapshot(workspaceRoot, fileName);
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
const validToolExecutionStates = new Set([
  "not_started", "running", "admitted", "side_effect_committed", "cancel_requested", "cancelled", "succeeded", "failed", "unknown"
]);
const validRetrySafeties = new Set(["safe", "idempotent", "unsafe", "unknown"]);
const validOutcomeUnknownReasons = new Set([
  "host_restarted", "host_shutdown", "timeout", "interrupted", "replaced", "cancelled", "paused",
  "result_persistence_failed", "unsettled_previous_invocation", "operation_identity_ambiguous", "transport_error"
]);
const validTurnStatuses = new Set(["completed", "incomplete", "blocked", "cancelled", "failed", "aborted"]);
const validStopReasons = new Set(["stop", "tool-calls", "length", "error", "aborted", "other"]);
const validRequestOperations = new Set(["agent", "plan", "compaction", "memory", "subagent", "vision"]);
const validPromptEpochReasons = new Set(["initial", "compaction", "rewind", "fork", "provider_changed", "model_changed", "tool_schema_changed"]);
const validErrorCodes = new Set(["aborted", "timeout", "context_overflow", "http_error", "network_error", "protocol_error", "provider_error", "unknown"]);
const validContextComponentDispositions = new Set(["included", "trimmed", "omitted"]);
const contextUsageNumericFields = [
  "contextWindow", "effectiveContextWindow", "effectiveContextWindowPercent", "contextReserveTokens",
  "autoCompactTokenLimit", "maxOutputTokens", "requestedTokens", "estimatedTokens", "providerInputTokens",
  "reserveTokens", "outputReserveTokens", "reasoningReserveTokens", "toolSchemaReserveTokens",
  "systemPromptReserveTokens", "protocolSafetyMarginTokens"
] as const;
const sha256HexPattern = /^[a-f0-9]{64}$/u;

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

function isNonNegativeFinite(value: unknown): boolean {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isOptionalNonNegativeFinite(value: unknown): boolean {
  return value === undefined || isNonNegativeFinite(value);
}

function isNonNegativeInt(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isNonNegativeSafeCount(value: unknown): boolean {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isOptionalNonNegativeInt(value: unknown): boolean {
  return value === undefined || isNonNegativeInt(value);
}

function isOptionalInt(value: unknown): boolean {
  return value === undefined || (typeof value === "number" && Number.isInteger(value));
}

function isOptionalRecord(value: unknown): boolean {
  return value === undefined || isPlainRecord(value);
}

function isOptionalStringArray(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.every((item) => typeof item === "string"));
}

function isOptionalRecordArray(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.every(isPlainRecord));
}

function isValidTimestamp(value: unknown): boolean {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function isOptionalTimestamp(value: unknown): boolean {
  return value === undefined || isValidTimestamp(value);
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  for (const key in record) {
    if (!allowed.has(key)) return false;
  }
  return true;
}

const reasoningBlockKeys = new Set(["text", "providerOptions"]);
const attachmentKeys = new Set(["name", "mimeType", "path", "size"]);
const toolOptimizationKeys = new Set(["id", "kind", "estimator", "beforeTokens", "afterTokens", "savedTokens", "toolCalls", "command", "originalCommand", "durationMs"]);
const breakdownKeys = new Set(["messages", "mcpTools", "systemTools", "skills", "systemPrompt", "other"]);
const componentKeys = new Set(["id", "requestedTokens", "usedTokens", "disposition"]);
const usageAnchorKeys = new Set(["fixedFingerprint", "messageFingerprints", "inputTokens", "measuredAt"]);

function isOptionalReasoningBlocks(value: unknown): boolean {
  if (value === undefined) return true;
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (!isPlainRecord(item) || typeof item.text !== "string" || !isOptionalRecord(item.providerOptions) || !hasOnlyKeys(item, reasoningBlockKeys)) {
      return false;
    }
  }
  return true;
}

function isOptionalAttachments(value: unknown): boolean {
  if (value === undefined) return true;
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) {
    const item = value[i];
    if (
      !isPlainRecord(item)
      || typeof item.name !== "string"
      || typeof item.mimeType !== "string"
      || typeof item.path !== "string"
      || !isOptionalNonNegativeInt(item.size)
      || !hasOnlyKeys(item, attachmentKeys)
    ) return false;
  }
  return true;
}

function isOptionalToolOptimization(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isPlainRecord(value) || !hasOnlyKeys(value, toolOptimizationKeys)) return false;
  return (
    typeof value.id === "string" && value.id.length >= 1
    && (value.kind === "ptc" || value.kind === "rtk")
    && (value.estimator === "utf8/3" || value.estimator === "rtk")
    && isNonNegativeInt(value.beforeTokens)
    && isNonNegativeInt(value.afterTokens)
    && typeof value.savedTokens === "number" && Number.isInteger(value.savedTokens)
    && value.savedTokens === (value.beforeTokens as number) - (value.afterTokens as number)
    && isNonNegativeInt(value.toolCalls)
    && isOptionalString(value.command)
    && isOptionalString(value.originalCommand)
    && isOptionalNonNegativeInt(value.durationMs)
  );
}

function isValidContextUsage(value: unknown): boolean {
  if (!isPlainRecord(value)) return false;
  if (
    !isNonNegativeFinite(value.maxTokens)
    || !isNonNegativeFinite(value.usedTokens)
    || !Array.isArray(value.omitted) || !value.omitted.every((item) => typeof item === "string")
    || typeof value.autoCompacted !== "boolean"
    || (value.source !== undefined && value.source !== "estimated" && value.source !== "provider")
    || !isOptionalTimestamp(value.measuredAt)
    || !isOptionalString(value.modelAlias)
    || !isOptionalBoolean(value.contextWindowIsFallback)
    || (value.cacheHitRate !== undefined && (typeof value.cacheHitRate !== "number" || !Number.isFinite(value.cacheHitRate) || value.cacheHitRate < 0 || value.cacheHitRate > 1))
  ) return false;
  if (value.breakdown !== undefined) {
    const breakdown = value.breakdown;
    if (
      !isPlainRecord(breakdown)
      || !hasOnlyKeys(breakdown, breakdownKeys)
      || !isNonNegativeFinite(breakdown.messages)
      || !isNonNegativeFinite(breakdown.mcpTools)
      || !isNonNegativeFinite(breakdown.systemTools)
      || !isNonNegativeFinite(breakdown.skills)
      || !isNonNegativeFinite(breakdown.systemPrompt)
      || !isNonNegativeFinite(breakdown.other)
    ) return false;
  }
  if (value.components !== undefined) {
    if (!Array.isArray(value.components)) return false;
    for (let i = 0; i < value.components.length; i++) {
      const comp = value.components[i];
      if (
        !isPlainRecord(comp)
        || !hasOnlyKeys(comp, componentKeys)
        || typeof comp.id !== "string"
        || !isNonNegativeFinite(comp.requestedTokens)
        || !isNonNegativeFinite(comp.usedTokens)
        || typeof comp.disposition !== "string" || !validContextComponentDispositions.has(comp.disposition)
      ) return false;
    }
  }
  for (let i = 0; i < contextUsageNumericFields.length; i++) {
    if (!isOptionalNonNegativeFinite(value[contextUsageNumericFields[i]!])) return false;
  }
  return true;
}

function isOptionalContextState(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isPlainRecord(value)) return false;
  // 罕见的 checkpoint / compactionFailure 走完整 Zod 校验，保持复杂嵌套契约唯一权威。
  if (value.checkpoint !== undefined || value.compactionFailure !== undefined) return false;
  if (
    !isValidContextUsage(value.budget)
    || !isNonNegativeSafeCount(value.compactedMessages)
    || !isOptionalString(value.summary)
    || !isOptionalTimestamp(value.lastCompactedAt)
    || (value.promptEpoch !== undefined && !isNonNegativeSafeCount(value.promptEpoch))
    || (value.promptEpochReason !== undefined && (typeof value.promptEpochReason !== "string" || !validPromptEpochReasons.has(value.promptEpochReason)))
    || !isOptionalTimestamp(value.promptEpochCreatedAt)
    || !isOptionalString(value.promptProvider)
    || !isOptionalString(value.promptModel)
    || !isOptionalString(value.toolSchemaHash)
  ) return false;
  if (value.usageAnchor !== undefined) {
    const anchor = value.usageAnchor;
    if (
      !isPlainRecord(anchor)
      || !hasOnlyKeys(anchor, usageAnchorKeys)
      || typeof anchor.fixedFingerprint !== "string" || !sha256HexPattern.test(anchor.fixedFingerprint)
      || !Array.isArray(anchor.messageFingerprints) || !anchor.messageFingerprints.every((fp) => typeof fp === "string" && sha256HexPattern.test(fp))
      || !isNonNegativeFinite(anchor.inputTokens)
      || !isValidTimestamp(anchor.measuredAt)
    ) return false;
  }
  if (value.personalization !== undefined) {
    const p = value.personalization;
    if (
      !isPlainRecord(p)
      || !isOptionalString(p.personality)
      || (p.configVersion !== undefined && !isNonNegativeSafeCount(p.configVersion))
      || !isOptionalString(p.instructionsHash)
    ) return false;
  }
  return true;
}

function isValidPersistedAgentMessage(value: unknown): boolean {
  if (!isPlainRecord(value)) return false;
  if (value.role === "assistant") {
    if (
      !Array.isArray(value.content)
      || (value.stopReason !== undefined && (typeof value.stopReason !== "string" || !validStopReasons.has(value.stopReason)))
      || !isOptionalRecord(value.usage)
      || !isOptionalString(value.errorMessage)
      || !isOptionalFiniteNumber(value.timestamp)
    ) return false;
    for (let i = 0; i < value.content.length; i++) {
      const part = value.content[i];
      if (!isPlainRecord(part)) return false;
      if (part.type === "text") {
        if (typeof part.text !== "string") return false;
      } else if (part.type === "reasoning") {
        if (typeof part.text !== "string" || !isOptionalRecord(part.providerMetadata)) return false;
      } else if (part.type === "toolCall") {
        if (
          typeof part.id !== "string"
          || typeof part.name !== "string"
          || !isPlainRecord(part.arguments)
          || !isOptionalBoolean(part.invalid)
          || (part.viaToolCall !== undefined && part.viaToolCall !== true)
          || !isOptionalString(part.geminiArgumentsJson)
          || !isOptionalRecord(part.providerMetadata)
        ) return false;
      } else {
        return false;
      }
    }
    return true;
  }
  if (value.role === "toolResult") {
    if (
      typeof value.toolCallId !== "string"
      || typeof value.toolName !== "string"
      || !Array.isArray(value.content)
      || !isOptionalBoolean(value.isError)
      || !isOptionalFiniteNumber(value.timestamp)
    ) return false;
    for (let i = 0; i < value.content.length; i++) {
      const part = value.content[i];
      if (!isPlainRecord(part)) return false;
      if (part.type === "text") {
        if (typeof part.text !== "string") return false;
      } else if (part.type === "image") {
        if (typeof part.data !== "string" || typeof part.mimeType !== "string") return false;
      } else {
        return false;
      }
    }
    return true;
  }
  return false;
}

function isValidModelRequestMetrics(value: unknown): boolean {
  if (!isPlainRecord(value)) return false;
  if (
    typeof value.requestId !== "string"
    || typeof value.provider !== "string"
    || typeof value.modelId !== "string"
    || typeof value.startedAt !== "string"
    || !isNonNegativeFinite(value.durationMs)
    || !isOptionalNonNegativeFinite(value.timeToFirstEventMs)
    || !isOptionalNonNegativeFinite(value.timeToFirstOutputMs)
    || !Array.isArray(value.attempts)
    || !isOptionalInt(value.status)
    || (value.finishReason !== undefined && (typeof value.finishReason !== "string" || !validStopReasons.has(value.finishReason)))
    || !isOptionalRecord(value.usage)
    || !isOptionalString(value.error)
    || (value.errorCode !== undefined && (typeof value.errorCode !== "string" || !validErrorCodes.has(value.errorCode)))
    || (value.errorPhase !== undefined && value.errorPhase !== "request" && value.errorPhase !== "stream")
    || !isNonNegativeInt(value.eventCount)
    || !isOptionalNonNegativeFinite(value.promptShapeDurationMs)
    || (value.promptShapeStatus !== undefined && value.promptShapeStatus !== "full" && value.promptShapeStatus !== "skipped_due_to_budget")
    || !isOptionalBoolean(value.promptShapeBudgetExceeded)
  ) return false;
  for (let i = 0; i < value.attempts.length; i++) {
    const attempt = value.attempts[i];
    if (
      !isPlainRecord(attempt)
      || typeof attempt.attempt !== "number" || !Number.isInteger(attempt.attempt) || attempt.attempt <= 0
      || !isNonNegativeFinite(attempt.durationMs)
      || !isOptionalInt(attempt.status)
      || !isOptionalString(attempt.error)
      || typeof attempt.willRetry !== "boolean"
      || !isOptionalNonNegativeFinite(attempt.retryDelayMs)
    ) return false;
  }
  if (value.requestContext !== undefined) {
    const ctx = value.requestContext;
    if (
      !isPlainRecord(ctx)
      || !isOptionalString(ctx.sessionId)
      || !isOptionalString(ctx.runId)
      || !isOptionalString(ctx.turnId)
      || !isOptionalNonNegativeInt(ctx.step)
      || (ctx.operation !== undefined && (typeof ctx.operation !== "string" || !validRequestOperations.has(ctx.operation)))
      || !isOptionalNonNegativeInt(ctx.promptEpoch)
      || (ctx.promptEpochReason !== undefined && (typeof ctx.promptEpochReason !== "string" || !validPromptEpochReasons.has(ctx.promptEpochReason)))
      || !isOptionalString(ctx.promptEpochCreatedAt)
      || !isOptionalStringArray(ctx.relatedToolCallIds)
    ) return false;
  }
  return true;
}

/**
 * 常见合法事件的快速路径校验：只放行与 sessionEventSchema 完全等价的事件，
 * 遇到罕见复杂结构（context_checkpoint、committedFileChange、importSource 等）或任何非法字段时
 * 一律回退 Zod，保留完整契约与精确报错信息。
 */
function fastValidateSessionEvent(value: unknown): SessionEvent | undefined {
  if (!isPlainRecord(value) || value.importSource !== undefined) return undefined;
  const type = value.type;
  if (type === "agent_message") {
    if (
      isValidPersistedAgentMessage(value.message)
      && isOptionalRecord(value.metadata)
      && isOptionalString(value.messageId)
      && isOptionalString(value.parentMessageId)
      && isOptionalString(value.slotId)
      && isOptionalString(value.replyToMessageId)
      && isOptionalString(value.retryOfMessageId)
      && isOptionalString(value.time)
    ) return value as unknown as SessionEvent;
    return undefined;
  }
  if (type === "tool_execution") {
    if (
      typeof value.tool === "string"
      && typeof value.toolCallId === "string"
      && typeof value.sequence === "number" && Number.isFinite(value.sequence)
      && typeof value.operationId === "string"
      && typeof value.state === "string" && validToolExecutionStates.has(value.state)
      && value.change === undefined
      && isOptionalBoolean(value.fileChangeIsResult)
      && isOptionalString(value.evidence)
      && (value.outcomeUnknownReason === undefined || (typeof value.outcomeUnknownReason === "string" && validOutcomeUnknownReasons.has(value.outcomeUnknownReason)))
      && (value.retrySafety === undefined || (typeof value.retrySafety === "string" && validRetrySafeties.has(value.retrySafety)))
      && isOptionalString(value.time)
    ) return value as unknown as SessionEvent;
    return undefined;
  }
  if (type === "tool_result") {
    if (
      typeof value.tool === "string"
      && isOptionalToolOptimization(value.optimization)
      && isOptionalRecordArray(value.relatedUsage)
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
  if (type === "tool_call") {
    if (
      typeof value.tool === "string"
      && isOptionalReasoningBlocks(value.reasoningBlocks)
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
  if (type === "model_request") {
    if (isValidModelRequestMetrics(value.metrics) && isOptionalString(value.time)) return value as unknown as SessionEvent;
    return undefined;
  }
  if (type === "user_message") {
    if (
      typeof value.content === "string"
      && isOptionalAttachments(value.attachments)
      && isOptionalContextState(value.contextState)
      && isOptionalRecordArray(value.preparationUsage)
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
      && isOptionalReasoningBlocks(value.reasoningBlocks)
      && isOptionalRecordArray(value.relatedUsage)
      && isOptionalContextState(value.contextState)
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
  if (type === "message_metadata") {
    if (typeof value.messageId === "string" && value.messageId.length >= 1 && isPlainRecord(value.metadata) && isOptionalString(value.time)) {
      return value as unknown as SessionEvent;
    }
    return undefined;
  }
  if (type === "message_version_selected") {
    if (typeof value.messageId === "string" && typeof value.slotId === "string" && isOptionalString(value.time)) {
      return value as unknown as SessionEvent;
    }
    return undefined;
  }
  if (type === "turn_interrupted") {
    if ((value.reason === "interrupted" || value.reason === "paused") && typeof value.content === "string" && isOptionalString(value.time)) {
      return value as unknown as SessionEvent;
    }
    return undefined;
  }
  if (type === "error") {
    if (typeof value.message === "string" && isOptionalRecordArray(value.relatedUsage) && isOptionalString(value.time)) {
      return value as unknown as SessionEvent;
    }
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
