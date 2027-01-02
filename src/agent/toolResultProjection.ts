import { createHash } from "node:crypto";
import { isRuntimeContext } from "./context/runtimeContext.js";
import { commandStreamFields } from "./commandStreamFields.js";
import type {
  AgentAssistantMessage,
  AgentMessage,
  AgentToolCallContent,
  AgentToolResultMessage
} from "./core/types.js";
import { isToolResultArchiveReference, serializeToolResult } from "../session/toolResultArchive.js";
import { redactSecrets } from "../utils/secrets.js";
import { classifyDiffLines } from "../utils/diffLines.js";
import { summarizeEdit } from "./editSummary.js";
import { collapseRedraws, projectShellStreams, shellOutputExcerpt } from "./shellOutputProjection.js";

const defaultProjectionThresholdBytes = 8 * 1024;
const defaultKeepRecentResults = 2;
const budgetTrimRatio = 0.5;
const maxReadContentCharacters = 10_000;
const maxSearchMatchCharacters = 600;
const maxSearchOutputBytes = 12 * 1024;
const projectionMarker = "[biny model projection]";
const archivePathPattern = /.biny\/tool-results\/tool-result-[0-9a-f]{64}\.json/u;

type ReplacementReason = "duplicate" | "read_covered" | "snapshot_replaced" | "failure_resolved" | "budget";

interface ToolCallInfo {
  tool: string;
  args: unknown;
  step: number;
}

interface ToolResultEntry {
  index: number;
  message: AgentToolResultMessage;
  value: unknown;
  serialized: string;
  call?: ToolCallInfo;
  step: number;
  currentTurn: boolean;
}

interface Replacement {
  reason: ReplacementReason;
  archive: boolean;
}

interface ReadRange {
  path: string;
  kind: "full" | "line" | "offset";
  start: number;
  end: number;
}

export interface ToolResultProjectionArchiveRequest {
  message: AgentToolResultMessage;
  result: unknown;
  output: string;
  sequence: number;
}

export interface ToolResultProjectionArchiveReference {
  archivePath: string;
  resultBytes: number;
}

export interface ToolResultProjectionOptions {
  thresholdBytes?: number;
  keepRecentResults?: number;
  maxRetainedBytes?: number;
  archiveResult?: (
    request: ToolResultProjectionArchiveRequest
  ) => Promise<ToolResultProjectionArchiveReference>;
  toolCallId?: string;
  sequence?: number;
}

export async function projectSingleToolResultForModel(
  toolName: string,
  args: unknown,
  value: unknown,
  options: ToolResultProjectionOptions = {}
): Promise<unknown> {
  value = shellResultForProjection(toolName, value);
  const serialized = serializeToolResult(value);
  const message: AgentToolResultMessage = {
    role: "toolResult",
    toolCallId: options.toolCallId ?? "projection",
    toolName,
    content: [{ type: "text", text: serialized }],
    details: value
  };
  const entry: ToolResultEntry = {
    index: 0,
    message,
    value,
    serialized,
    call: { tool: toolName, args, step: 0 },
    step: 0,
    currentTurn: true
  };
  const projected = projectValue(entry, true, options.thresholdBytes ?? defaultProjectionThresholdBytes);
  if (projected === undefined) return value;
  const before = serialized;
  const after = serializeToolResult(projected.value);
  if (before === after && projected.archive === false) return value;
  if (!projected.archive) return projected.value;

  const archived = await archiveEntry(entry, options);
  return attachProjectionMetadata(projected.value, {
    originalBytes: Buffer.byteLength(before, "utf8"),
    retainedBytes: Buffer.byteLength(after, "utf8"),
    archivePath: archived.archivePath,
    archiveError: archived.error,
    originalValue: value,
    tool: toolName
  });
}

/**
 * 首次发送前固定精简结果；已发送的投影是缓存前缀，平时不再改写。
 *
 * `maxRetainedBytes` 只约束当前回合的工具结果，更早回合由上下文窗口剪枝与压缩管理。
 * 超过预算时一次裁到预算的一半再冻结，避免每步只淘汰一条、在同一回合里反复击穿缓存。
 */
export async function projectStableToolResultsForModel(messages: AgentMessage[], options: ToolResultProjectionOptions = {}): Promise<AgentMessage[]> {
  let projected: AgentMessage[] = messages.map(message => message.role === "toolResult"
    ? { ...message, ...message.requestSnapshot, requestSnapshot: undefined } : message);
  if (messages.some(message => message.role === "toolResult" && !message.requestSnapshot)) {
    const candidates = await projectToolResultsForModel(projected, { ...options, keepRecentResults: 0, maxRetainedBytes: undefined });
    projected = projected.map((message, index) => message.role === "toolResult" && messages[index]?.role === "toolResult" && !messages[index].requestSnapshot ? candidates[index]! : message);
  }
  const turnStart = latestUserMessageIndex(projected);
  const bytes = projected.reduce((sum, message, index) => sum + (index > turnStart && message.role === "toolResult" ? Buffer.byteLength(JSON.stringify(message.content), "utf8") : 0), 0);
  if (options.maxRetainedBytes !== undefined && bytes > options.maxRetainedBytes) {
    const trimmed = await projectToolResultsForModel(projected, { ...options, maxRetainedBytes: Math.floor(options.maxRetainedBytes * budgetTrimRatio) });
    projected = projected.map((message, index) => index > turnStart ? trimmed[index]! : message);
  }
  for (const [index, message] of messages.entries()) {
    const view = projected[index];
    if (message.role === "toolResult" && view?.role === "toolResult") {
      message.requestSnapshot = { content: view.content, details: view.details };
    }
  }
  return projected;
}

export async function projectToolResultsForModel(
  messages: AgentMessage[],
  options: ToolResultProjectionOptions = {}
): Promise<AgentMessage[]> {
  const entries = collectToolResults(messages);
  if (!entries.length) return messages;

  const thresholdBytes = options.thresholdBytes ?? defaultProjectionThresholdBytes;
  const keepRecentResults = Math.max(0, options.keepRecentResults ?? defaultKeepRecentResults);
  const recentEntries = keepRecentResults > 0
    ? entries.filter((entry) => entry.currentTurn).slice(-keepRecentResults)
    : [];
  const recentIndexes = new Set(
    recentEntries.map((entry) => entry.index)
  );
  if (!recentIndexes.size && keepRecentResults > 0) {
    for (const entry of entries.slice(-keepRecentResults)) recentIndexes.add(entry.index);
  }

  const replacements = findReplacements(entries);
  const projected = [...messages];
  let changed = false;
  for (const entry of entries) {
    if (entry.message.toolName === "ToolSearch") continue;
    if (entry.message.content.some((part) => part.type !== "text")) continue;
    const replacement = replacements.get(entry.index);
    if (replacement) {
      const marker = await replacementMessage(entry, replacement, options);
      projected[entry.index] = marker;
      changed = true;
      continue;
    }

    const projectedValue = projectValue(entry, !recentIndexes.has(entry.index), thresholdBytes);
    if (projectedValue === undefined) continue;
    const before = serializeToolResult(entry.value);
    const after = serializeToolResult(projectedValue.value);
    if (before === after && projectedValue.archive === false) continue;

    let value = projectedValue.value;
    if (projectedValue.archive) {
      const archived = await archiveEntry(entry, options);
      value = attachProjectionMetadata(value, {
        originalBytes: Buffer.byteLength(before, "utf8"),
        retainedBytes: Buffer.byteLength(after, "utf8"),
        archivePath: archived.archivePath,
        archiveError: archived.error,
        originalValue: entry.value,
        tool: entry.message.toolName
      });
    }
    projected[entry.index] = projectedToolResultMessage(entry.message, value);
    changed = true;
  }
  if (options.maxRetainedBytes !== undefined) {
    // 预算只计当前回合；更早回合的结果已在之前的请求里发送过。
    const limit = Math.max(0, options.maxRetainedBytes);
    const sizes = entries.map((entry) => entry.currentTurn ? Buffer.byteLength(JSON.stringify(projected[entry.index]!.content), "utf8") : 0);
    let retainedBytes = sizes.reduce((total, bytes) => total + bytes, 0);
    const recentSteps = new Set(entries.filter((entry) => recentIndexes.has(entry.index)).map((entry) => entry.step));
    for (const [position, entry] of entries.entries()) {
      if (retainedBytes <= limit) break;
      if (!entry.currentTurn || entry.message.toolName === "ToolSearch") continue;
      if (recentIndexes.has(entry.index) || recentSteps.has(entry.step)
        || entry.message.content.some((part) => part.type !== "text")) continue;
      const current = projected[entry.index];
      if (!current || current.role !== "toolResult" || asRecord(current.details).modelProjection === "replacement") continue;
      const replacement = await replacementMessage(entry, { reason: "budget", archive: true }, options);
      if (!asRecord(replacement.details).archivePath) continue;
      const bytes = Buffer.byteLength(JSON.stringify(replacement.content), "utf8");
      if (bytes >= sizes[position]!) continue;
      projected[entry.index] = replacement;
      retainedBytes -= sizes[position]! - bytes;
      changed = true;
    }
  }
  return changed ? projected : messages;
}

/** 与 `collectToolResults` 的回合划分一致：运行时上下文更新不是新的用户回合。 */
function latestUserMessageIndex(messages: readonly AgentMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (message.role === "user" && !isRuntimeContext(message)) return index;
  }
  return -1;
}

function collectToolResults(messages: AgentMessage[]): ToolResultEntry[] {
  const calls = new Map<string, ToolCallInfo>();
  const entries: ToolResultEntry[] = [];
  let latestUserIndex = -1;
  for (const [index, message] of messages.entries()) {
    if (message.role === "user") {
      if (!isRuntimeContext(message)) latestUserIndex = index;
      continue;
    }
    if (message.role === "assistant") {
      const callsInMessage = message.content.filter(isToolCall);
      for (const call of callsInMessage) {
        calls.set(call.id, { tool: call.name, args: call.arguments, step: index });
      }
      continue;
    }
    const call = calls.get(message.toolCallId);
    const value = shellResultForProjection(message.toolName, toolResultValue(message));
    entries.push({
      index,
      message,
      value,
      serialized: serializeToolResult(value),
      call,
      step: call?.step ?? index,
      currentTurn: false
    });
  }
  for (const entry of entries) entry.currentTurn = entry.index > latestUserIndex;
  return entries;
}

function findReplacements(entries: readonly ToolResultEntry[]): Map<number, Replacement> {
  const replacements = new Map<number, Replacement>();
  const exact = new Map<string, ToolResultEntry>();
  const readBuckets = new Map<string, Array<{ entry: ToolResultEntry; range: ReadRange }>>();
  const snapshots = new Map<string, ToolResultEntry>();
  const failures = new Map<string, ToolResultEntry[]>();

  for (const entry of entries.filter((candidate) => candidate.currentTurn)) {
    if (entry.message.content.some((part) => part.type !== "text")) continue;
    const callKey = entry.call ? `${entry.call.tool}\0${stableJson(entry.call.args)}` : undefined;
    const exactKey = callKey === undefined ? undefined : `${callKey}\0${resultSignature(entry)}`;
    const previousExact = exactKey === undefined ? undefined : exact.get(exactKey);
    if (previousExact && previousExact.step !== entry.step) {
      markReplacement(replacements, previousExact.index, "duplicate", false);
    }
    if (exactKey !== undefined) exact.set(exactKey, entry);

    const read = readRange(entry);
    if (read && isSuccessfulToolResult(entry)) {
      const reads = readBuckets.get(read.path) ?? [];
      for (const previous of reads) {
        if (previous.entry.step === entry.step) continue;
        if (rangeCovers(read, previous.range)) {
          markReplacement(replacements, previous.entry.index, "read_covered", true);
        }
      }
      reads.push({ entry, range: read });
      readBuckets.set(read.path, reads);
    }

    const snapshot = snapshotKind(entry);
    if (snapshot && isSuccessfulToolResult(entry)) {
      const previous = snapshots.get(snapshot);
      if (previous && previous.step !== entry.step) {
        markReplacement(replacements, previous.index, "snapshot_replaced", true);
      }
      snapshots.set(snapshot, entry);
    }

    if (callKey !== undefined && isKnownSemanticTool(entry)) {
      const previousFailures = failures.get(callKey) ?? [];
      if (previousFailures.length && isSuccessfulToolResult(entry)) {
        for (const previousFailure of previousFailures) {
          if (previousFailure.step !== entry.step) markReplacement(replacements, previousFailure.index, "failure_resolved", false);
        }
      }
      if (isFailedToolResult(entry)) failures.set(callKey, [...previousFailures, entry]);
    }
  }
  return replacements;
}

function markReplacement(
  replacements: Map<number, Replacement>,
  index: number,
  reason: ReplacementReason,
  archive: boolean
): void {
  const current = replacements.get(index);
  replacements.set(index, {
    reason: current?.reason ?? reason,
    archive: Boolean(current?.archive || archive)
  });
}

async function replacementMessage(
  entry: ToolResultEntry,
  replacement: Replacement,
  options: ToolResultProjectionOptions
): Promise<AgentToolResultMessage> {
  const archived = replacement.archive ? await archiveEntry(entry, options, replacement.reason === "budget") : {};
  const lines = [
    projectionMarker,
    `Tool: ${entry.message.toolName}`,
    `Reason: ${replacementReason(replacement.reason)}`
  ];
  if (archived.archivePath) {
    lines.push(
      `Archived result: ${archived.archivePath}`,
      "Use Read with this archivePath as path if the earlier value is needed."
    );
  } else {
    lines.push("The complete earlier result remains in durable session history.");
  }
  if (archived.error) lines.push(`Archive error: ${archived.error}`);
  const message = replacement.reason === "failure_resolved"
    ? { ...entry.message, isError: false }
    : entry.message;
  return projectedToolResultMessage(message, {
    modelProjection: "replacement",
    reason: replacement.reason,
    archivePath: archived.archivePath,
    archiveError: archived.error,
    status: replacement.reason === "budget" ? stringField(asRecord(entry.value), "status").slice(0, 80) || undefined : undefined,
    exitCode: replacement.reason === "budget" ? numberField(asRecord(entry.value), "exitCode") : undefined,
    error: replacement.reason === "budget" ? safePrefix(stringField(asRecord(entry.value), "error"), 512) || undefined : undefined,
    summary: lines.join("\n")
  });
}

async function archiveEntry(
  entry: ToolResultEntry,
  options: ToolResultProjectionOptions,
  requireOwnArchive = false
): Promise<{ archivePath?: string; error?: string }> {
  const requiresEnvelope = ["bash", "processstatus", "read", "grep", "write", "edit"].includes(normalizedToolName(entry.message.toolName));
  const direct = stringField(asRecord(entry.value), "archivePath");
  const existing = requiresEnvelope
    ? isArchivedValue(entry.value) && /^\.biny\/tool-results\/tool-result-[0-9a-f]{64}\.json$/u.test(direct) ? direct : undefined
    : archivePath(entry.value);
  if (existing && !requireOwnArchive) return { archivePath: existing };
  if (!options.archiveResult) return {};
  try {
    const archived = await options.archiveResult({
      message: entry.message,
      result: entry.value,
      output: entry.serialized,
      sequence: options.sequence ?? entry.index + 1
    });
    return { archivePath: archived.archivePath };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function shellResultForProjection(tool: string, value: unknown): unknown {
  if (!["bash", "processstatus"].includes(normalizedToolName(tool))) return value;
  const seen = new Set<unknown>();
  while (!seen.has(value)) {
    seen.add(value);
    const record = asRecord(value);
    if (isArchivedValue(value) || typeof record.archiveError !== "string"
      || typeof record.result !== "object" || record.result === null) break;
    value = record.result;
  }
  return value;
}

interface ValueProjection {
  value: unknown;
  archive: boolean;
}

function projectValue(
  entry: ToolResultEntry,
  aggressive: boolean,
  thresholdBytes: number
): ValueProjection | undefined {
  const tool = normalizedToolName(entry.message.toolName);
  const large = Buffer.byteLength(entry.serialized, "utf8") > thresholdBytes;
  if (tool === "read" && isToolResultArchiveReference(asRecord(entry.call?.args).path)) return undefined;
  if (isArchivedValue(entry.value)) return { value: entry.value, archive: false };

  if ((tool === "bash" || tool === "processstatus") && asRecord(entry.value).modelProjection === "shell_excerpt") {
    return { value: entry.value, archive: false };
  }

  if (tool === "write" || tool === "edit" || Object.keys(asRecord(asRecord(entry.value).change)).length > 0) {
    const value = projectFileChange(entry);
    const edit = tool === "edit" && value.operation === "update"
      ? summarizeEdit(redactSecrets(stringField(asRecord(asRecord(entry.value).change), "diff"))) : undefined;
    return { value: edit ? { ...value, ...edit } : value, archive: large };
  }
  if (tool === "bash") {
    if (asRecord(entry.value).background === true) return undefined;
    const value = projectRunCommand(entry);
    return { value, archive: large || value.stdoutProjectionTruncated === true || value.stderrProjectionTruncated === true || value.progressRedrawsOmitted !== undefined };
  }
  if (tool === "processstatus") {
    const value = projectProcessStatus(entry);
    if (!large && asRecord(value.output).contentTruncated !== true && asRecord(value.output).progressRedrawsOmitted === undefined) return undefined;
    return { value, archive: true };
  }
  if (tool === "read") {
    if (!aggressive || !large) return undefined;
    return { value: projectReadFile(entry), archive: true };
  }
  if (tool === "grep") {
    if (!aggressive || !large) return undefined;
    return { value: projectSearchResult(entry), archive: true };
  }
  return undefined;
}

export function projectFileChange(entry: ToolResultEntry): Record<string, unknown> {
  const record = asRecord(entry.value);
  const change = asRecord(record.change);
  const path = stringField(change, "path");
  const diff = stringField(change, "diff");
  const diffCounts = diffLineCounts(diff);
  const projected: Record<string, unknown> = {
    path: path || undefined,
    changeSummary: stringField(record, "changeSummary") || fileChangeSummary(entry.message.toolName, path),
    addedLines: diffCounts.added,
    deletedLines: diffCounts.deleted,
    operation: stringField(change, "operation") || undefined,
    ...copyFields(change, ["destinationPath", "committed", "server", "bytes", "edits", "firstChangedLine"]),
    ...copyFields(record, [
      "status",
      "executionStatus",
      "error",
      "reason",
      "diagnostics",
      "stalePreview",
      "operationId",
      "recovered",
      "durationMs"
    ])
  };
  return removeUndefined(projected);
}

function projectRunCommand(entry: ToolResultEntry): Record<string, unknown> {
  const record = asRecord(entry.value);
  const args = asRecord(entry.call?.args);
  const command = stringField(args, "command");
  const rawStdout = stripCommandEcho(redactSecrets(stringField(record, "stdout")), command);
  const rawStderr = stripCommandEcho(redactSecrets(stringField(record, "stderr")), command);
  const stdout = collapseRedraws(rawStdout);
  const stderr = collapseRedraws(rawStderr);
  const streams = projectShellStreams(stdout.text, stderr.text);
  const redrawsOmitted = stdout.omitted + stderr.omitted;
  const captureTruncated = record.stdoutTruncated === true || record.stderrTruncated === true;
  const projected = streams.stdout.omittedBytes > 0 || streams.stderr.omittedBytes > 0;
  return removeUndefined({
    ...copyFields(record, [
      "status", "sandbox", "exitCode", "error", "durationMs", "outputLines",
      "executionStatus", "operationId", "outcomeUnknownReason", "evidence"
    ]),
    modelProjection: "shell_excerpt",
    ...commandStreamFields("stdout", record, streams.stdout),
    ...commandStreamFields("stderr", record, streams.stderr),
    progressRedrawsOmitted: redrawsOmitted || undefined,
    summary: projected || captureTruncated ? commandSummary(record, projected, captureTruncated) : undefined
  });
}

function projectReadFile(entry: ToolResultEntry): Record<string, unknown> {
  const record = asRecord(entry.value);
  const args = asRecord(entry.call?.args);
  const resultRange = asRecord(record.range);
  const argsRange = asRecord(args.range);
  const path = stringField(record, "path") || stringField(args, "path");
  const content = stringField(record, "content");
  const displayed = tailTextWithHead(content, maxReadContentCharacters);
  const truncated = content.length > maxReadContentCharacters;
  return removeUndefined({
    path: path || undefined,
    content: displayed,
    contentTruncated: truncated ? true : undefined,
    contentOriginalBytes: truncated ? Buffer.byteLength(content, "utf8") : undefined,
    contentRetainedBytes: truncated ? Buffer.byteLength(displayed, "utf8") : undefined,
    contentTruncationDirection: truncated ? "head_and_tail" : undefined,
    summary: truncated ? "Only the necessary head and tail of this file are shown; the full result is available via Read." : undefined,
    startLine: numberField(record, "startLine")
      ?? numberField(record, "lineStart")
      ?? numberField(resultRange, "startLine")
      ?? numberField(resultRange, "start")
      ?? numberField(args, "startLine")
      ?? numberField(args, "lineStart")
      ?? numberField(argsRange, "startLine")
      ?? numberField(argsRange, "start"),
    endLine: numberField(record, "endLine")
      ?? numberField(record, "lineEnd")
      ?? numberField(resultRange, "endLine")
      ?? numberField(resultRange, "end")
      ?? numberField(args, "endLine")
      ?? numberField(args, "lineEnd")
      ?? numberField(argsRange, "endLine")
      ?? numberField(argsRange, "end"),
    offset: numberField(record, "offset") ?? numberField(args, "offset"),
    limit: numberField(record, "limit") ?? numberField(args, "limit"),
    hasMore: typeof record.hasMore === "boolean" ? record.hasMore : undefined,
    nextStartLine: numberField(record, "nextStartLine")
  });
}

function projectProcessStatus(entry: ToolResultEntry): Record<string, unknown> {
  const record = asRecord(entry.value);
  const output = asRecord(record.output);
  const content = redactSecrets(stringField(output, "content"));
  const redraws = collapseRedraws(content);
  const excerpt = shellOutputExcerpt(redraws.text);
  const displayed = excerpt.text;
  const truncated = excerpt.omittedBytes > 0;
  return removeUndefined({
    modelProjection: "shell_excerpt",
    processes: Array.isArray(record.processes) ? record.processes : undefined,
    process: Object.keys(asRecord(record.process)).length > 0 ? record.process : undefined,
    output: Object.keys(output).length > 0
      ? removeUndefined({
          ...copyFields(output, ["processId", "logPath", "startOffset", "nextOffset", "totalBytes", "omittedBefore", "hasMore", "pendingUtf8Bytes", "gap", "droppedBytes", "logError"]),
          content: displayed,
          contentTruncated: truncated ? true : undefined,
          contentOriginalBytes: truncated ? Buffer.byteLength(content, "utf8") : undefined,
          contentRetainedBytes: truncated ? Buffer.byteLength(displayed, "utf8") : undefined,
          contentTruncationDirection: truncated ? "head_and_tail" : undefined,
          contentOmittedBytes: truncated ? excerpt.omittedBytes : undefined,
          progressRedrawsOmitted: redraws.omitted || undefined
        })
      : undefined,
    summary: truncated ? "Only the head and tail of this output page are shown; the complete captured page can be read when an archivePath is present." : undefined
  });
}

function projectSearchResult(entry: ToolResultEntry): Record<string, unknown> {
  const record = asRecord(entry.value);
  const rawMatches = Array.isArray(record.matches) ? record.matches : [];
  const matches: unknown[] = [];
  let retainedBytes = 0;
  let shortened = false;
  for (const match of rawMatches) {
    const item = asRecord(match);
    const text = stringField(item, "text");
    const bounded = text.length > maxSearchMatchCharacters ? `${safePrefix(text, maxSearchMatchCharacters)}…` : text;
    const next = removeUndefined({
      path: stringField(item, "path") || undefined,
      line: numberField(item, "line"),
      column: numberField(item, "column"),
      anchor: stringField(item, "anchor") || undefined,
      text: bounded,
      before: projectSearchContext(item.before),
      after: projectSearchContext(item.after)
    });
    const nextBytes = boundSearchMatchContext(next, Math.max(0, maxSearchOutputBytes - retainedBytes));
    if (retainedBytes + nextBytes > maxSearchOutputBytes && matches.length > 0) break;
    matches.push(next);
    retainedBytes += nextBytes;
    shortened ||= searchMatchSignature(next) !== searchMatchSignature(match);
  }
  const truncated = record.matchesTruncated === true || matches.length < rawMatches.length || shortened;
  return removeUndefined({
    matches,
    matchCount: numberField(record, "matchCount") ?? rawMatches.length,
    ...copyFields(record, [
      "offset",
      "limit",
      "hasMore",
      "nextOffset",
      "scannedFiles",
      "unreadableFiles",
      "unreadableDirectories",
      "fileLimitReached"
    ]),
    matchesTruncated: truncated ? true : undefined,
    matchesRetainedBytes: truncated ? retainedBytes : undefined,
    summary: truncated ? "Only bounded match locations and snippets are shown; the full search result is available via Read." : undefined
  });
}

function searchMatchSignature(value: unknown): string {
  const serialized = serializeToolResult(value);
  try {
    return stableJson(JSON.parse(serialized));
  } catch {
    return serialized;
  }
}

function boundSearchMatchContext(match: Record<string, unknown>, maxBytes: number): number {
  const before = Array.isArray(match.before) ? match.before : [];
  const after = Array.isArray(match.after) ? match.after : [];
  let bytes = Buffer.byteLength(serializeToolResult(match), "utf8");
  while (bytes > maxBytes && (before.length > 0 || after.length > 0)) {
    if (before.length >= after.length) before.shift();
    else after.pop();
    bytes = Buffer.byteLength(serializeToolResult(match), "utf8");
  }
  return bytes;
}

function projectSearchContext(value: unknown): unknown[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.map((line) => {
    const item = asRecord(line);
    const text = stringField(item, "text");
    return removeUndefined({
      line: numberField(item, "line"),
      text: text.length > maxSearchMatchCharacters ? `${safePrefix(text, maxSearchMatchCharacters)}…` : text
    });
  });
}

function attachProjectionMetadata(
  value: unknown,
  metadata: {
    originalBytes: number;
    retainedBytes: number;
    archivePath?: string;
    archiveError?: string;
    originalValue?: unknown;
    tool: string;
  }
): unknown {
  const record = asRecord(value);
  const base = Object.keys(record).length ? record : { result: value };
  const compactSummary = stringField(record, "summary");
  const shell = ["bash", "processstatus"].includes(normalizedToolName(metadata.tool));
  const availability = metadata.archivePath
    ? `${shell ? "Complete captured result" : "Full result"}: Read ${metadata.archivePath}.`
    : metadata.archiveError
      ? `Archiving failed (${metadata.archiveError}); archived output is unavailable through Read for this result. The complete result remains in session history.`
      : "The complete result remains in session history; no archive reference is available.";
  const summary = compactSummary ? `${compactSummary} ${availability}` : `Only a compact ${metadata.tool} result is shown. ${availability}`;
  return removeUndefined({
    ...base,
    archived: metadata.archivePath !== undefined,
    archivePath: metadata.archivePath,
    archiveError: metadata.archiveError,
    result: metadata.archiveError && !shell ? metadata.originalValue : undefined,
    archiveAvailable: shell ? metadata.archivePath !== undefined : undefined,
    resultBytes: metadata.originalBytes,
    retainedBytes: metadata.retainedBytes,
    resultFingerprint: createHash("sha256").update(serializeToolResult(metadata.originalValue ?? value)).digest("hex"),
    summary
  });
}

function projectedToolResultMessage(message: AgentToolResultMessage, value: unknown): AgentToolResultMessage {
  return {
    ...message,
    content: [{ type: "text", text: serializeToolResult(value) }],
    details: value
  };
}

function toolResultValue(message: AgentToolResultMessage): unknown {
  if (message.details !== undefined) return message.details;
  const text = message.content
    .filter((part): part is Extract<AgentToolResultMessage["content"][number], { type: "text" }> => part.type === "text")
    .map((part) => part.text)
    .join("\n");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function isToolCall(part: AgentAssistantMessage["content"][number]): part is AgentToolCallContent {
  return part.type === "toolCall";
}

export function readResultLineRange(value: unknown): { startLine: number; endLine: number } | undefined {
  const record = asRecord(value);
  const startLine = numberField(record, "startLine");
  const endLine = numberField(record, "endLine");
  if (startLine === undefined || endLine === undefined
    || !Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine)
    || startLine < 1 || endLine < startLine - 1) return undefined;
  return { startLine, endLine };
}

function readRange(entry: ToolResultEntry): ReadRange | undefined {
  if (normalizedToolName(entry.message.toolName) !== "read") return undefined;
  const args = asRecord(entry.call?.args);
  const result = asRecord(entry.value);
  const argsRange = asRecord(args.range);
  const resultRange = asRecord(result.range);
  const path = stringField(args, "path") || stringField(result, "path");
  if (!path) return undefined;
  if (result.archived === true) {
    const range = readResultLineRange(result);
    return range ? { path: normalizePath(path), kind: "line", start: range.startLine, end: range.endLine } : undefined;
  }
  const startLine = numberField(result, "startLine")
    ?? numberField(result, "lineStart")
    ?? numberField(result, "start")
    ?? numberField(resultRange, "startLine")
    ?? numberField(resultRange, "start")
    ?? numberField(args, "startLine")
    ?? numberField(args, "lineStart")
    ?? numberField(args, "start")
    ?? numberField(argsRange, "startLine")
    ?? numberField(argsRange, "start");
  const endLine = numberField(result, "endLine")
    ?? numberField(result, "lineEnd")
    ?? numberField(result, "end")
    ?? numberField(resultRange, "endLine")
    ?? numberField(resultRange, "end")
    ?? numberField(args, "endLine")
    ?? numberField(args, "lineEnd")
    ?? numberField(args, "end")
    ?? numberField(argsRange, "endLine")
    ?? numberField(argsRange, "end");
  if (startLine !== undefined || endLine !== undefined) {
    return { path: normalizePath(path), kind: "line", start: startLine ?? 1, end: endLine ?? Number.MAX_SAFE_INTEGER };
  }
  const offset = numberField(result, "offset") ?? numberField(args, "offset");
  const limit = numberField(result, "limit") ?? numberField(args, "limit");
  if (offset !== undefined || limit !== undefined) {
    return { path: normalizePath(path), kind: "offset", start: offset ?? 0, end: (offset ?? 0) + (limit ?? Number.MAX_SAFE_INTEGER) };
  }
  return { path: normalizePath(path), kind: "full", start: 0, end: Number.MAX_SAFE_INTEGER };
}

function rangeCovers(next: ReadRange, previous: ReadRange): boolean {
  return next.path === previous.path
    && (next.kind === "full" || next.kind === previous.kind && next.start <= previous.start && next.end >= previous.end);
}

function snapshotKind(entry: ToolResultEntry): string | undefined {
  const tool = normalizedToolName(entry.message.toolName);
  if (tool !== "bash") return undefined;
  const args = asRecord(entry.call?.args);
  if (args.background === true) return undefined;
  const command = stringField(args, "command").trim().replace(/^(?:sudo\s+)/u, "");
  const match = command.match(/^(?:git\s+)(status|diff|log|show)(?:\s|$)/iu);
  if (!match?.[1]) return undefined;
  return `${match[1].toLowerCase()}\0${stableJson(args)}`;
}

function isFailedToolResult(entry: ToolResultEntry): boolean {
  if (entry.message.isError === true) return true;
  const record = asRecord(entry.value);
  const output = stringField(record, "output").trim();
  return typeof record.error === "string"
    || record.status === "failed"
    || record.status === "timed_out"
    || record.status === "aborted"
    || record.approved === false
    || typeof record.exitCode === "number" && record.exitCode !== 0
    || /^(?:fatal|error|failed)(?:[:\s]|$)/iu.test(output);
}

function isSuccessfulToolResult(entry: ToolResultEntry): boolean {
  if (isFailedToolResult(entry)) return false;
  const record = asRecord(entry.value);
  return record.status === undefined
    || record.status === "completed"
    || record.status === "succeeded"
    || record.executionStatus === "succeeded"
    || record.exitCode === 0;
}

function isArchivedValue(value: unknown): boolean {
  const record = asRecord(value);
  return record.archived === true && typeof record.archivePath === "string";
}

function archivePath(value: unknown): string | undefined {
  const record = asRecord(value);
  const direct = stringField(record, "archivePath");
  if (direct && archivePathPattern.test(direct)) return direct;
  const text = serializeToolResult(value);
  return text.match(archivePathPattern)?.[0];
}

function resultSignature(entry: ToolResultEntry): string {
  const fingerprint = stringField(asRecord(entry.value), "resultFingerprint");
  return fingerprint || entry.serialized;
}

function replacementReason(reason: ReplacementReason): string {
  if (reason === "budget") return "older output was archived to keep the retained tool results within the request budget";
  if (reason === "duplicate") return "an identical tool call and result was already retained";
  if (reason === "read_covered") return "a later read covers this earlier file range";
  if (reason === "snapshot_replaced") return "a later Git snapshot supersedes this earlier snapshot";
  return "a later successful result resolved this earlier failure";
}

function fileChangeSummary(tool: string, filePath: string): string {
  const action = tool.toLowerCase().includes("write") ? "Write" : "Edit";
  return `${action}${filePath ? ` ${filePath}` : " file"}`;
}

function normalizedToolName(tool: string): string {
  return tool.toLowerCase().replace(/[\s-]+/gu, "_");
}

function isKnownSemanticTool(entry: ToolResultEntry): boolean {
  const tool = normalizedToolName(entry.message.toolName);
  return tool === "write"
    || tool === "edit"
    || tool === "bash"
    || tool === "processstatus"
    || tool === "killshell"
    || tool === "read"
    || tool === "grep";
}

function diffLineCounts(diff: string): { added?: number; deleted?: number } {
  if (!diff) return {};
  let added = 0;
  let deleted = 0;
  let found = false;
  for (const { kind } of classifyDiffLines(diff.replace(/\r\n/gu, "\n"))) {
    if (kind === "add") { added += 1; found = true; }
    if (kind === "delete") { deleted += 1; found = true; }
  }
  return found ? { added, deleted } : {};
}

function commandSummary(
  record: Record<string, unknown>,
  projected: boolean,
  captureTruncated: boolean
): string {
  const status = stringField(record, "status") || (numberField(record, "exitCode") === 0 ? "completed" : "failed");
  const exitCode = numberField(record, "exitCode");
  const exit = exitCode === undefined ? "unknown exit code" : `exit code ${String(exitCode)}`;
  return `Shell command ${status}, ${exit}.${projected ? " Oversized streams show their head and tail." : ""}${captureTruncated ? " Capture already discarded earlier output; the archive cannot recover bytes lost before projection." : ""}`;
}

function stripCommandEcho(value: string, command: string): string {
  if (!value || !command) return value;
  return value
    .split(/\r?\n/u)
    .filter((line) => {
      const normalized = line.trim().replace(/^\$\s*/u, "");
      return normalized !== command.trim()
        && normalized !== `Command: ${command.trim()}`
        && normalized !== `Started: ${command.trim()}`;
    })
    .join("\n");
}

function tailText(value: string, maxCharacters: number): string {
  if (value.length <= maxCharacters) return value;
  let start = Math.max(0, value.length - maxCharacters);
  if (isLowSurrogate(value.charCodeAt(start))) start += 1;
  return value.slice(start);
}

function tailTextWithHead(value: string, maxCharacters: number): string {
  if (value.length <= maxCharacters) return value;
  const head = Math.floor(maxCharacters / 2);
  const tail = maxCharacters - head;
  const headText = isHighSurrogate(value.charCodeAt(head - 1)) ? value.slice(0, head - 1) : value.slice(0, head);
  return `${headText}\n… [file content omitted] …\n${tailText(value, tail)}`;
}

function safePrefix(value: string, maxCharacters: number): string {
  let end = Math.min(value.length, Math.max(0, maxCharacters));
  if (end > 0 && isHighSurrogate(value.charCodeAt(end - 1))) end -= 1;
  return value.slice(0, end);
}

function isHighSurrogate(value: number): boolean {
  return value >= 0xd800 && value <= 0xdbff;
}

function isLowSurrogate(value: number): boolean {
  return value >= 0xdc00 && value <= 0xdfff;
}

function normalizePath(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\.\//u, "");
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function stringField(record: Record<string, unknown>, key: string): string {
  return typeof record[key] === "string" ? record[key] as string : "";
}

function numberField(record: Record<string, unknown>, key: string): number | undefined {
  return typeof record[key] === "number" && Number.isFinite(record[key]) ? record[key] as number : undefined;
}

function copyFields(record: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(keys.map((key) => [key, record[key]]));
}

function removeUndefined(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? String(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(",")}}`;
}
