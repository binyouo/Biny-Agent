/**
 * SQLite 记忆的有界校验、规范化和确定性检索。
 *
 * 事实序列化由 memoryStorage 交给 SQLite；向量索引属于可重建派生数据，不进入本模块。
 */
import type {
  MemoryDurability,
  MemoryEntry,
  MemoryEntryInput,
  MemoryOriginAnchor,
  MemorySearchScope
} from "./memoryTypes.js";

export const maxMemoryContentChars = 2_000;

export interface StoredEntryFields {
  id: string;
  originalId?: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
  durability?: MemoryDurability;
  expiresAt?: string;
  archivedAt?: string;
  archivedReason?: MemoryEntry["archivedReason"];
  mergedInto?: string;
  archivedBy?: string;
}

export function sanitizeMemoryEntryInput(input: MemoryEntryInput): MemoryEntryInput {
  return sanitizeMemoryInput(input);
}

function sanitizeMemoryInput(input: MemoryEntryInput, validatedTimeZones?: Set<string>): MemoryEntryInput {
  if (input.tags !== undefined && (!Array.isArray(input.tags) || input.tags.some((tag) => typeof tag !== "string"))) {
    throw new Error("Memory tags must be strings.");
  }
  if (input.source !== undefined && typeof input.source !== "string" || input.rationale !== undefined && typeof input.rationale !== "string") {
    throw new Error("Memory source and rationale must be strings.");
  }
  if (input.accessCount !== undefined && (!Number.isSafeInteger(input.accessCount) || input.accessCount < 0)) {
    throw new Error("Memory accessCount must be a non-negative safe integer.");
  }
  const content = input.content.trim();
  const previous = content.charCodeAt(maxMemoryContentChars - 1);
  const next = content.charCodeAt(maxMemoryContentChars);
  // Keep the UTF-16 budget, but never cut between a valid surrogate pair.
  const end = previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff ? maxMemoryContentChars - 1 : maxMemoryContentChars;
  return {
    content: content.slice(0, end),
    source: input.source ?? "manual",
    tags: sanitizeStringArray(input.tags, 12, 120),
    rationale: input.rationale,
    importance: normalizeImportance(input.importance),
    durability: normalizeMemoryDurability(input.durability),
    expiresAt: sanitizeOptionalTime(input.expiresAt),
    threadId: sanitizeOptionalIdentifier(input.threadId),
    messageId: sanitizeOptionalIdentifier(input.messageId),
    userId: sanitizeOptionalIdentifier(input.userId),
    workspaceId: sanitizeOptionalIdentifier(input.workspaceId),
    activitySource: input.activitySource,
    activitySessionId: sanitizeOptionalIdentifier(input.activitySessionId),
    originAnchors: normalizeOriginAnchors(input.originAnchors, validatedTimeZones),
    metadataExtra: sanitizeMetadataExtra(input.metadataExtra),
    accessCount: input.accessCount,
    archivedAt: input.archivedAt,
    archivedReason: input.archivedReason,
    mergedInto: sanitizeOptionalIdentifier(input.mergedInto)
  };
}

/** 写入 SQLite 前再次做边界校验；模型输出也不能绕过格式和长度约束。 */
export function createStoredMemoryEntry(input: MemoryEntryInput, fields: StoredEntryFields): MemoryEntry {
  return storedMemoryEntry(input, fields);
}

/** 批量读取只复用本批已验证的来源时区；调用方不能预填校验结果。 */
export function createStoredMemoryEntryReader(): typeof createStoredMemoryEntry {
  const validatedTimeZones = new Set<string>();
  return (input, fields) => storedMemoryEntry(input, fields, validatedTimeZones);
}

function storedMemoryEntry(input: MemoryEntryInput, fields: StoredEntryFields, validatedTimeZones?: Set<string>): MemoryEntry {
  const safe = sanitizeMemoryInput(input, validatedTimeZones);
  return {
    id: sanitizeIdentifier(fields.id),
    originalId: fields.originalId === undefined ? undefined : sanitizeIdentifier(fields.originalId),
    content: safe.content,
    source: safe.source ?? "manual",
    tags: safe.tags ?? [],
    rationale: safe.rationale,
    importance: safe.importance ?? 0.5,
    createdAt: assertIsoTime(fields.createdAt),
    updatedAt: assertIsoTime(fields.updatedAt),
    revision: Math.max(0, Math.trunc(fields.revision)),
    durability: safe.durability ?? fields.durability ?? "permanent",
    expiresAt: safe.expiresAt ?? sanitizeOptionalTime(fields.expiresAt),
    accessCount: safe.accessCount ?? 0,
    lastAccessedAt: undefined,
    archivedAt: typeof safe.archivedAt === "string" ? assertIsoTime(safe.archivedAt) : undefined,
    archivedReason: isArchiveReason(safe.archivedReason) ? safe.archivedReason : undefined,
    mergedInto: typeof safe.mergedInto === "string" ? sanitizeOptionalIdentifier(safe.mergedInto) : undefined,
    archivedBy: typeof fields.archivedBy === "string" ? fields.archivedBy.trim().slice(0, 200) || undefined : undefined,
    threadId: safe.threadId,
    messageId: safe.messageId,
    userId: safe.userId,
    workspaceId: safe.workspaceId,
    activitySource: safe.activitySource,
    activitySessionId: safe.activitySessionId,
    originAnchors: safe.originAnchors,
    metadataExtra: safe.metadataExtra
  };
}

/**
 * 全局事实对所有工作区可见，带工作区的事实只对同一工作区可见。
 * scope：undefined 不过滤；null 只匹配全局事实；字符串匹配全局事实和该工作区的事实。
 */
export function memoryVisibleInWorkspace(entry: Pick<MemoryEntry, "workspaceId">, scope: string | null | undefined): boolean {
  if (scope === undefined) return true;
  return entry.workspaceId === undefined || entry.workspaceId === scope;
}

function sanitizeMetadataExtra(value: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Memory metadataExtra must be an object.");
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new Error("Memory metadataExtra must contain JSON values.");
  const parsed: unknown = JSON.parse(serialized);
  return parsed as Record<string, unknown>;
}

export function normalizeMemoryOriginAnchors(value: MemoryOriginAnchor[] | undefined): MemoryOriginAnchor[] | undefined {
  return normalizeOriginAnchors(value);
}

function normalizeOriginAnchors(value: MemoryOriginAnchor[] | undefined, validatedTimeZones?: Set<string>): MemoryOriginAnchor[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error("Memory origin anchors must be an array.");
  const unique = new Map<string, MemoryOriginAnchor>();
  for (const anchor of value.slice(0, 32)) {
    if (!anchor || typeof anchor !== "object" || typeof anchor.messageId !== "string"
      || typeof anchor.sentAt !== "string" || typeof anchor.timeZone !== "string") continue;
    const messageId = sanitizeOptionalIdentifier(anchor.messageId);
    const parsedTime = Date.parse(anchor.sentAt);
    if (!messageId || !Number.isFinite(parsedTime)) continue;
    let timeZone = anchor.timeZone.trim() || "unknown";
    if (timeZone !== "unknown" && !validatedTimeZones?.has(timeZone)) {
      try {
        new Intl.DateTimeFormat("en", { timeZone });
        validatedTimeZones?.add(timeZone);
      } catch { timeZone = "unknown"; }
    }
    const safe = { messageId, sentAt: new Date(parsedTime).toISOString(), timeZone };
    unique.set(JSON.stringify(safe), safe);
  }
  return [...unique.values()];
}

/** 向量 top-K 之前的事实范围过滤；命中返回前仍复核范围。 */
export function entryMatchesMemorySearchScope(entry: MemoryEntry, scope: MemorySearchScope): boolean {
  if (scope.threadId !== undefined && entry.threadId !== scope.threadId) return false;
  if (scope.userIds?.length && entry.userId !== undefined && !scope.userIds.includes(entry.userId)) return false;
  if (!scope.userIds?.length && scope.userId !== undefined && entry.userId !== undefined && entry.userId !== scope.userId) return false;
  return !scope.tags?.length || scope.tags.some((tag) => entry.tags.includes(tag));
}

export function normalizeImportance(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0.5;
  return value;
}

export function memoryEntryExactKey(entry: Pick<MemoryEntry, "content" | "userId" | "workspaceId"> | Pick<MemoryEntryInput, "content" | "userId" | "workspaceId">): string {
  return JSON.stringify([entry.userId ?? null, entry.workspaceId ?? null, normalizeMemoryContent(entry.content)]);
}

/** Explicit expiry wins; the age-based TTL applies only to never-recalled temporary facts. */
export function isExpiredTemporaryMemory(entry: MemoryEntry, now: Date, ttlDays: number): boolean {
  if (entry.durability !== "temporary") return false;
  const nowMs = now.getTime();
  const expiresAt = entry.expiresAt === undefined ? Number.NaN : Date.parse(entry.expiresAt);
  if (Number.isFinite(expiresAt) && expiresAt < nowMs) return true;
  if (entry.accessCount !== 0) return false;
  const createdAt = Date.parse(entry.createdAt);
  return Number.isFinite(createdAt)
    && createdAt + Math.max(1, Math.trunc(ttlDays)) * 86_400_000 < nowMs;
}

/** 记忆默认只保留 64 个词；有界的全文索引可显式提供更大的词数预算。 */
export function tokenizeMemoryText(value: string, maxTokens = 64): string[] {
  const lower = value.toLowerCase();
  const unique = new Set<string>();
  // 先保留全部 ASCII 词的首次出现顺序；逐词去重，避免长正文的重复词数组。
  for (const [term] of lower.matchAll(/[a-z0-9_$./-]+/g)) {
    if (term.length >= 2) unique.add(term);
  }
  for (const [run] of lower.matchAll(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]+/g)) {
    if (run.length === 1) unique.add(run);
    for (let index = 0; index + 1 < run.length; index += 1) unique.add(run.slice(index, index + 2));
  }
  return [...unique].slice(0, maxTokens);
}

function sanitizeStringArray(values: string[] | undefined, maxItems: number, maxChars: number): string[] {
  if (!values) return [];
  return [...new Set(values
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.trim().slice(0, maxChars))
    .filter(Boolean))].slice(0, maxItems);
}

function sanitizeIdentifier(value: string): string {
  // 标识是来源关联键，大小写、下划线和长度不能被内容清洗规则改写。
  if (!/^[A-Za-z0-9_-]{1,128}$/u.test(value)) throw new Error("Memory entry id contains invalid characters or length.");
  return value;
}

function assertIsoTime(value: string): string {
  if (!Number.isFinite(Date.parse(value))) throw new Error("Invalid memory timestamp: " + value);
  return new Date(value).toISOString();
}

export function normalizeMemoryContent(value: string): string {
  return value.normalize("NFC").replace(/\s+/g, " ").trim();
}

function isArchiveReason(value: unknown): value is NonNullable<MemoryEntry["archivedReason"]> {
  return value === "exact_dup" || value === "exact" || value === "expired"
    || value === "orphan" || value === "similarity_merge" || value === "llm_merge"
    || value === "similarity" || value === "llm" || value === "manual" || value === "updated";
}

function normalizeMemoryDurability(value: MemoryDurability | undefined): MemoryDurability {
  return value === "temporary" ? "temporary" : "permanent";
}

function sanitizeOptionalTime(value: string | undefined): string | undefined {
  if (value === undefined || !Number.isFinite(Date.parse(value))) return undefined;
  return assertIsoTime(value);
}

function sanitizeOptionalIdentifier(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return sanitizeIdentifier(trimmed);
}
