import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { attachmentFilePath, attachmentRoot, readAttachmentBytes, createAttachmentImportBatch, type AttachmentImportBatch, AttachmentImportCleanupError, AttachmentReadLimitError } from "../attachments/store.js";
import { rewriteAttachmentReferences, splitAttachmentReferences } from "../attachments/references.js";
import { parseSessionEvents, readStoredSessionEvents } from "./events.js";
import type { SessionEvent } from "./recorder.js";
import { createSessionId } from "./recorder.js";
import { rebaseForkedSessionEvents } from "./fork.js";
import { appendSessionFile, createSessionFile, sessionIdFromFile } from "./store.js";
import { readSessionCatalogRecord, refreshSessionIndex, SESSION_CATALOG_MISSING_REVISION, writeSessionCatalogRecord } from "./catalog.js";
import { chatPersonalizationOverrideSchema, type ChatPersonalizationOverride } from "../personalization/index.js";
import { publicAssistantMessage } from "./publicMessage.js";
import { activeSessionEventsForPath } from "./messageTree.js";
import { codexLinesToBinyEvents } from "./import/codex.js";
import { importChatGptConversation, type ChatGptSkippedContentIssue, type PreparedChatGptSource } from "./import/chatgpt.js";
export { listChatGptConversations, type ChatGptConversationSummary } from "./import/chatgpt.js";
import { claudeLinesToBinyEvents, type ClaudeContentBlock, type ClaudeLine } from "./import/claude.js";

export const BINY_BUNDLE_FORMAT = "biny-session-bundle" as const;
export const BINY_BUNDLE_VERSION = 2 as const;
export const BINY_POLICY_BUNDLE_VERSION = 4 as const;
export type SessionTransferFormat = "biny" | "claude" | "codex" | "chatgpt";

export const BINY_BUNDLE_ATTACHMENT_LIMIT = 50 * 1024 * 1024;

export interface BinySessionBundleManifest {
  sessionId: string;
  exportedAt: string;
  eventCount: number;
  attachmentCount: number;
  skippedAttachments: string[];
}

export interface BinySessionBundleAttachment {
  name: string;
  mimeType: string;
  sourcePath: string;
  size: number;
  data: string;
  sha256: string;
}

export interface BinySessionBundle {
  format: typeof BINY_BUNDLE_FORMAT;
  version: typeof BINY_BUNDLE_VERSION | typeof BINY_POLICY_BUNDLE_VERSION;
  personalization?: ChatPersonalizationOverride;
  manifest: BinySessionBundleManifest;
  events: SessionEvent[];
  attachments: BinySessionBundleAttachment[];
}

export interface ExportedSessionFile {
  baseName: string;
  extension: "json" | "jsonl";
  content: string;
}

export interface ImportedSessionAttachmentIssue {
  name: string;
  reason: "too-large" | "invalid" | "missing";
}

export interface ImportedSession {
  sessionId: string;
  filePath: string;
  eventCount: number;
  format: SessionTransferFormat;
  sourceConversationId?: string;
  sourceTitle?: string;
  skippedContentCount: number;
  skippedContentIssues: ChatGptSkippedContentIssue[];
  attachmentsRestored: number;
  attachmentsSkipped: number;
  attachmentsRenamed: number;
  skippedAttachmentIssues: ImportedSessionAttachmentIssue[];
}

export class SessionImportCleanupError extends AttachmentImportCleanupError {
  constructor(cause: unknown, retainedAttachmentPaths: readonly string[]) {
    super(cause, retainedAttachmentPaths);
    this.name = "SessionImportCleanupError";
  }
}

export async function exportSessionBundle(workspaceRoot: string, session: string): Promise<ExportedSessionFile> {
  const { events, filePath } = await readStoredSessionEvents(workspaceRoot, session);
  const sessionId = sessionIdFromFile(filePath);
  const storedPersonalization = (await readSessionCatalogRecord(workspaceRoot, sessionId))?.personalization;
  const personalization = storedPersonalization === undefined ? undefined : chatPersonalizationOverrideSchema.parse(storedPersonalization);
  const { attachments, skipped } = await collectBundleAttachments(workspaceRoot, events);
  const manifest: BinySessionBundleManifest = {
    sessionId,
    exportedAt: new Date().toISOString(),
    eventCount: events.length,
    attachmentCount: attachments.length,
    skippedAttachments: skipped
  };
  const bundle: BinySessionBundle = {
    format: BINY_BUNDLE_FORMAT,
    version: personalization === undefined ? BINY_BUNDLE_VERSION : BINY_POLICY_BUNDLE_VERSION,
    ...(personalization === undefined ? {} : { personalization }),
    manifest,
    events,
    attachments
  };
  return {
    baseName: sessionExportBaseName(sessionId),
    extension: "json",
    content: `${JSON.stringify(bundle, null, 2)}\n`
  };
}

export async function exportSessionClaudeCode(workspaceRoot: string, session: string): Promise<ExportedSessionFile> {
  const { events, filePath } = await readStoredSessionEvents(workspaceRoot, session);
  const lines = binyEventsToClaudeLines(events);
  if (!lines.length) throw new Error("会话里没有可导出的对话内容。");
  return {
    baseName: sessionExportBaseName(sessionIdFromFile(filePath)),
    extension: "jsonl",
    content: `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`
  };
}

async function collectBundleAttachments(
  workspaceRoot: string,
  events: readonly SessionEvent[]
): Promise<{ attachments: BinySessionBundleAttachment[]; skipped: string[] }> {
  const attachments: BinySessionBundleAttachment[] = [];
  const skipped: string[] = [];
  const seen = new Set<string>();
  for (const event of events) {
    if (event.type !== "user_message" || !Array.isArray(event.attachments)) continue;
    for (const reference of event.attachments) {
      if (!isRecord(reference) || typeof reference.path !== "string" || seen.has(reference.path)) continue;
      seen.add(reference.path);
      const filePath = attachmentFilePath(attachmentRoot(workspaceRoot), reference.path);
      if (!filePath) continue;
      const name = typeof reference.name === "string" && reference.name ? reference.name : path.basename(reference.path);
      let bytes: Buffer;
      try {
        const storedBytes = await readAttachmentBytes(workspaceRoot, reference.path, BINY_BUNDLE_ATTACHMENT_LIMIT);
        if (storedBytes === undefined) { skipped.push(name); continue; }
        bytes = storedBytes;
      } catch (error) {
        if (error instanceof AttachmentReadLimitError || hasErrorCode(error, "ENOENT")) { skipped.push(name); continue; }
        throw error;
      }
      if (bytes.byteLength > BINY_BUNDLE_ATTACHMENT_LIMIT) {
        skipped.push(name);
        continue;
      }
      attachments.push({
        name,
        mimeType: typeof reference.mimeType === "string" ? reference.mimeType : "application/octet-stream",
        sourcePath: reference.path,
        size: bytes.byteLength,
        data: bytes.toString("base64"),
        sha256: createHash("sha256").update(bytes).digest("hex")
      });
    }
  }
  return { attachments, skipped };
}

export interface SessionImportOptions {
  format?: SessionTransferFormat;
  conversationId?: string;
}
export interface ParsedSessionImport {
  format: SessionTransferFormat;
  events: SessionEvent[];
  attachments: BinySessionBundleAttachment[];
  personalization?: ChatPersonalizationOverride;
  sourceConversationId?: string;
  sourceTitle?: string;
  skippedContentCount: number;
  skippedContentIssues: ChatGptSkippedContentIssue[];
}

export function parseSessionImport(raw: string, sourcePath: string, options: SessionImportOptions = {}): ParsedSessionImport {
  const format = options.format ?? detectSessionImportFormat(raw, sourcePath);
  const source = format === "chatgpt" ? importChatGptConversation(raw, sourcePath, options.conversationId)
    : { events: importEventsFromSource(raw, format, sourcePath), sourceConversationId: undefined, sourceTitle: undefined,
      skippedContentCount: 0, skippedContentIssues: [] };
  const events = validateImportedEvents(source.events);
  const personalization = format === "biny" ? parseBinyBundlePersonalization(raw, sourcePath) : undefined;
  return { format, ...source, events, attachments: format === "biny" ? parseBinyBundleAttachments(raw) : [],
    ...(personalization === undefined ? {} : { personalization }) };
}

export function parsePreparedChatGptImport(source: PreparedChatGptSource, conversationId?: string): ParsedSessionImport {
  const imported = source.importConversation(conversationId);
  return { format: "chatgpt", ...imported, events: validateImportedEvents(imported.events), attachments: [] };
}

function validateImportedEvents(events: readonly SessionEvent[]): SessionEvent[] {
  if (!events.length) throw new Error("导入文件里没有可用的会话事件。");
  return parseSessionEvents(`${events.map((event) => JSON.stringify(event)).join("\n")}\n`);
}

export async function importSessionFile(
  workspaceRoot: string,
  sourcePath: string,
  options: SessionImportOptions = {}
): Promise<ImportedSession> {
  return await persistImportedSession(workspaceRoot, parseSessionImport(await fs.readFile(sourcePath, "utf8"), sourcePath, options));
}

export async function persistImportedSession(
  workspaceRoot: string,
  source: ParsedSessionImport
): Promise<ImportedSession> {
  const { events, format, attachments: bundleAttachments } = source;
  const personalization = format === "biny" && source.personalization !== undefined
    ? chatPersonalizationOverrideSchema.parse(source.personalization)
    : undefined;
  let batch: AttachmentImportBatch | undefined;
  try {
    const restored = await restoreBundleAttachments(bundleAttachments, async () => {
      batch ??= await createAttachmentImportBatch(workspaceRoot);
      return batch;
    });
    const suppliedPaths = new Set(bundleAttachments.map(attachment => attachment.sourcePath));
    if (format === "biny") {
      for (const event of events) {
        if (event.type !== "user_message") continue;
        const references = [...(event.attachments ?? []), ...splitAttachmentReferences(event.content).attachments];
        for (const reference of references) {
          if (restored.pathBySource.has(reference.path)) continue;
          batch ??= await createAttachmentImportBatch(workspaceRoot);
          restored.pathBySource.set(reference.path, await batch.reserveMissing(reference.name));
          if (!suppliedPaths.has(reference.path)) restored.skipped.push({ name: reference.name, reason: "missing" });
        }
      }
    }
    const remapped = restored.pathBySource.size > 0 ? rewriteAttachmentPaths(events, restored.pathBySource) : events;
    const rebased = rebaseForkedSessionEvents(remapped);
    const content = `${rebased.map((event) => JSON.stringify(event)).join("\n")}\n`;
    const validated = parseSessionEvents(content);
    const sessionId = createSessionId();
    const filePath = await createSessionFile(workspaceRoot, sessionId, Buffer.from(content, "utf8"), {
      beforeWrite: personalization === undefined ? undefined : async () => {
        const now = new Date().toISOString();
        await writeSessionCatalogRecord(workspaceRoot, {
          version: 1, sessionId, rootSessionId: sessionId, personalization, createdAt: now, updatedAt: now
        }, { expectedRevision: SESSION_CATALOG_MISSING_REVISION });
      }
    });
    batch?.commit();
    refreshSessionIndex(workspaceRoot);
    return {
      sessionId,
      filePath,
      eventCount: validated.length,
      format,
      sourceConversationId: source.sourceConversationId,
      sourceTitle: source.sourceTitle,
      skippedContentCount: source.skippedContentCount,
      skippedContentIssues: source.skippedContentIssues,
      attachmentsRestored: restored.restored,
      attachmentsSkipped: restored.skipped.length,
      attachmentsRenamed: restored.renamed,
      skippedAttachmentIssues: restored.skipped
    };
  } catch (error) {
    if (!batch) {
      if (error instanceof AttachmentImportCleanupError) throw new SessionImportCleanupError(error.cause, error.retainedAttachmentPaths);
      throw error;
    }
    const retainedAttachmentPaths = await batch.rollback();
    if (!retainedAttachmentPaths.length) throw error;
    throw new SessionImportCleanupError(error, retainedAttachmentPaths);
  }
}

/**
 * 来源在导入后又有新内容时，把新增的部分接到原来那份会话后面，已有内容和消息标识保持不变。
 * 已经在 Biny 里继续过，或者来源改动了导入过的部分，都接不上，返回 false。调用方要先占用会话。
 */
export async function extendImportedSession(workspaceRoot: string, sessionId: string, source: ParsedSessionImport): Promise<boolean> {
  const { events: saved, sizeBytes } = await readStoredSessionEvents(workspaceRoot, sessionId);
  if (saved.length > source.events.length || saved.some((event) => event.importSource === undefined)) return false;
  const savedIds = new Map<string, string>();
  const serialize = (event: SessionEvent): string => JSON.stringify(event, (_key, value: unknown) => typeof value === "string" ? savedIds.get(value) ?? value : value);
  for (const [index, event] of saved.entries()) {
    const next = source.events[index]!;
    if ("messageId" in event && event.messageId && "messageId" in next && next.messageId) savedIds.set(next.messageId, event.messageId);
    if (serialize(next) !== JSON.stringify(event)) return false;
  }
  if (saved.length < source.events.length) {
    await appendSessionFile(workspaceRoot, sessionId, sizeBytes, Buffer.from(`${source.events.slice(saved.length).map(serialize).join("\n")}\n`, "utf8"));
    refreshSessionIndex(workspaceRoot);
  }
  return true;
}

function importEventsFromSource(raw: string, format: Exclude<SessionTransferFormat, "chatgpt">, sourcePath: string): SessionEvent[] {
  if (format === "biny") return parseBinyBundle(raw, sourcePath);
  if (format === "claude") return claudeLinesToBinyEvents(parseJsonLines(raw, sourcePath));
  return codexLinesToBinyEvents(parseJsonLines(raw, sourcePath));
}

export function detectSessionImportFormat(raw: string, sourcePath: string): SessionTransferFormat {
  const trimmed = raw.trimStart();
  if (trimmed.startsWith("[")) return "chatgpt";
  if (trimmed.startsWith("{")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isRecord(parsed) && parsed.format === BINY_BUNDLE_FORMAT) return "biny";
      if (isRecord(parsed) && isRecord(parsed.mapping)) return "chatgpt";
    } catch {}
  }
  const probeLines = raw.split("\n").filter((line) => line.trim().length > 0).slice(0, 20);
  for (const probeLine of probeLines) {
    try {
      const parsed: unknown = JSON.parse(probeLine);
      if (isRecord(parsed)) {
        if (parsed.type === "response_item" || parsed.type === "turn_context" || parsed.type === "session_meta") return "codex";
        if (typeof parsed.message === "object" && parsed.message !== null) return "claude";
      }
    } catch {}
  }
  if (/\.json$/iu.test(sourcePath)) return "biny";
  throw new Error(`无法识别会话文件格式：${path.basename(sourcePath)}。请明确指定是 Biny、Claude Code、Codex 还是 ChatGPT。`);
}

function parseBinyBundle(raw: string, sourcePath: string): SessionEvent[] {
  const parsed = parseBinyBundleEnvelope(raw, sourcePath);
  if (!Array.isArray(parsed.events)) throw new Error("Biny 会话包缺少 events 数组。");
  const content = `${parsed.events.map((event) => JSON.stringify(event)).join("\n")}\n`;
  return parseSessionEvents(content);
}

function parseBinyBundleEnvelope(raw: string, sourcePath: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Biny 会话包不是合法 JSON：${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isRecord(parsed) || parsed.format !== BINY_BUNDLE_FORMAT) {
    throw new Error(`不是 Biny 会话包（缺少 format: "${BINY_BUNDLE_FORMAT}"）：${path.basename(sourcePath)}`);
  }
  if (parsed.version !== BINY_BUNDLE_VERSION && parsed.version !== BINY_POLICY_BUNDLE_VERSION) {
    throw new Error(`不支持的 Biny 会话包版本：${String(parsed.version)}`);
  }
  return parsed;
}

function parseBinyBundlePersonalization(raw: string, sourcePath: string): ChatPersonalizationOverride | undefined {
  const parsed = parseBinyBundleEnvelope(raw, sourcePath);
  if (parsed.version !== BINY_POLICY_BUNDLE_VERSION) return undefined;
  const policy = chatPersonalizationOverrideSchema.safeParse(parsed.personalization);
  if (!policy.success) throw new Error("Biny 会话包缺少有效的聊天记忆设置。", { cause: policy.error });
  return policy.data;
}

function parseBinyBundleAttachments(raw: string): BinySessionBundleAttachment[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!isRecord(parsed) || parsed.format !== BINY_BUNDLE_FORMAT || !Array.isArray(parsed.attachments)) return [];
  const result: BinySessionBundleAttachment[] = [];
  const sourcePaths = new Set<string>();
  for (const entry of parsed.attachments) {
    if (!isRecord(entry)) continue;
    if (typeof entry.sourcePath === "string") {
      if (sourcePaths.has(entry.sourcePath)) throw new Error("Biny 会话包包含重复的附件来源路径。");
      sourcePaths.add(entry.sourcePath);
    }
    if (typeof entry.name !== "string" || typeof entry.sourcePath !== "string" || typeof entry.data !== "string") continue;
    result.push({
      name: entry.name,
      mimeType: typeof entry.mimeType === "string" ? entry.mimeType : "application/octet-stream",
      sourcePath: entry.sourcePath,
      size: typeof entry.size === "number" ? entry.size : -1,
      data: entry.data,
      sha256: typeof entry.sha256 === "string" ? entry.sha256 : ""
    });
  }
  return result;
}

interface RestoredAttachments {
  restored: number;
  renamed: number;
  skipped: ImportedSessionAttachmentIssue[];
  pathBySource: Map<string, string>;
}

async function restoreBundleAttachments(
  attachments: readonly BinySessionBundleAttachment[],
  batchForWrite: () => Promise<AttachmentImportBatch>
): Promise<RestoredAttachments> {
  const result: RestoredAttachments = { restored: 0, renamed: 0, skipped: [], pathBySource: new Map() };
  for (const attachment of attachments) {
    if (!Number.isSafeInteger(attachment.size) || attachment.size < 0) {
      result.skipped.push({ name: attachment.name, reason: "invalid" });
      continue;
    }
    if (attachment.size > BINY_BUNDLE_ATTACHMENT_LIMIT || attachment.data.length > Math.ceil(BINY_BUNDLE_ATTACHMENT_LIMIT / 3) * 4) {
      result.skipped.push({ name: attachment.name, reason: "too-large" });
      continue;
    }
    if (!isStrictBase64(attachment.data) || !/^[0-9a-f]{64}$/u.test(attachment.sha256)) {
      result.skipped.push({ name: attachment.name, reason: "invalid" });
      continue;
    }
    const bytes = Buffer.from(attachment.data, "base64");
    const checksum = createHash("sha256").update(bytes).digest("hex");
    if (bytes.byteLength !== attachment.size || checksum !== attachment.sha256) {
      result.skipped.push({ name: attachment.name, reason: "invalid" });
      continue;
    }
    const saved = await (await batchForWrite()).save(attachment.name, attachment.mimeType, bytes);
    result.restored += 1;
    if (saved.path !== attachment.sourcePath) result.renamed += 1;
    result.pathBySource.set(attachment.sourcePath, saved.path);
  }
  return result;
}

function isStrictBase64(value: string): boolean {
  if (value.length % 4 !== 0) return false;
  let end = value.length;
  if (value.endsWith("=")) end -= 1;
  if (value.endsWith("==")) end -= 1;
  for (let index = 0; index < end; index += 1) {
    const code = value.charCodeAt(index);
    if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)
      || (code >= 48 && code <= 57) || code === 43 || code === 47) continue;
    return false;
  }
  return true;
}

function rewriteAttachmentPaths(events: readonly SessionEvent[], pathBySource: ReadonlyMap<string, string>): SessionEvent[] {
  return events.map((event) => {
    if (event.type !== "user_message") return event;
    const next = event.attachments?.map((reference) => {
      if (!isRecord(reference) || typeof reference.path !== "string") return reference;
      const renamed = pathBySource.get(reference.path);
      return renamed === undefined ? reference : { ...reference, path: renamed };
    });
    return { ...event, content: rewriteAttachmentReferences(event.content, pathBySource), ...(next === undefined ? {} : { attachments: next }) };
  });
}

function binyEventsToClaudeLines(events: readonly SessionEvent[]): ClaudeLine[] {
  events = activeSessionEventsForPath(events);
  const lines: ClaudeLine[] = [];
  for (const event of events) {
    if (event.type === "user_message") {
      if (event.auditOnly
        && (event.metadata?.queuedDelivery === "steer" || event.metadata?.queuedDelivery === "queue")) continue;
      lines.push({
        type: "user",
        timestamp: event.time,
        message: { role: "user", content: event.content }
      });
      continue;
    }
    if (event.type === "assistant_message") {
      const content: ClaudeContentBlock[] = [];
      const reasoning = reasoningTextOf(event);
      if (reasoning) content.push({ type: "thinking", thinking: reasoning });
      const text = publicAssistantMessage(event.content);
      if (text) content.push({ type: "text", text });
      if (!content.length) continue;
      lines.push({ type: "assistant", timestamp: event.time, message: { role: "assistant", content } });
      continue;
    }
    if (event.type === "tool_call") {
      const toolCallId = event.toolCallId ?? "";
      lines.push({
        type: "assistant",
        timestamp: event.time,
        message: {
          role: "assistant",
          content: [{
            type: "tool_use",
            id: toolCallId,
            name: event.tool,
            input: isRecord(event.args) ? event.args : {}
          }]
        }
      });
      continue;
    }
    if (event.type === "tool_result") {
      const toolCallId = event.toolCallId ?? "";
      lines.push({
        type: "user",
        timestamp: event.time,
        message: {
          role: "user",
          content: [{
            type: "tool_result",
            tool_use_id: toolCallId,
            content: toolResultText(event.result),
            is_error: event.executionStatus === "failed" || event.executionStatus === "cancelled"
          }]
        }
      });
    }
  }
  return lines;
}

function parseJsonLines(raw: string, sourcePath: string): unknown[] {
  const lines: unknown[] = [];
  const rows = raw.split("\n");
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    if (row === undefined || !row.trim()) continue;
    try {
      lines.push(JSON.parse(row));
    } catch (error) {
      throw new Error(`第 ${String(index + 1)} 行不是合法 JSON（${path.basename(sourcePath)}）：${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return lines;
}

function reasoningTextOf(event: Extract<SessionEvent, { type: "assistant_message" }>): string {
  if (typeof event.reasoningContent === "string" && event.reasoningContent) return event.reasoningContent;
  const blocks = event.reasoningBlocks;
  if (!Array.isArray(blocks)) return "";
  return blocks
    .map((block) => (isRecord(block) && typeof block.text === "string" ? block.text : ""))
    .filter((text) => text.length > 0)
    .join("\n");
}

function toolResultText(result: unknown): string {
  if (typeof result === "string") return result;
  if (result === undefined || result === null) return "";
  try {
    return JSON.stringify(result);
  } catch {
    return String(result);
  }
}

export function sessionExportBaseName(name: string): string {
  const cleaned = name.replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^[.-]+/, "").slice(0, 80);
  return cleaned.length > 0 ? cleaned : "session";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasErrorCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}
