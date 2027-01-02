import { createHash, randomUUID } from "node:crypto";
import { constants, promises as fs, type Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";
import { projectSessionsDir } from "../config/paths.js";
import {
  chatPersonalizationOverrideSchema,
  cloneChatPersonalizationOverride,
  type ChatPersonalizationOverride
} from "../personalization/index.js";
import { sessionToolSelectionSchema, type SessionToolSelection } from "../agent/capabilitySelection.js";
import { moveIntoPlace } from "../utils/fs.js";
import { listSessionSummaries, readSessionSummary, type SessionFileSummarizer, type SessionSummary } from "./events.js";
import { sameSessionFingerprint, sessionFileFingerprint, type SessionFileFingerprint } from "./parseCache.js";
import { ensureAgentDirs } from "./store.js";
import { openSessionSummaryProjection } from "./summaryProjection.js";

const catalogVersion = 1 as const;
const defaultPageSize = 32;
const maxPageSize = 50;
const catalogDirectoryName = ".catalog";
const catalogLockDirectoryName = ".locks";
const catalogLockTimeoutMs = 5_000;
const catalogLockQueues = new Map<string, Promise<void>>();
const sessionIndexFileName = "index.json";
export const SESSION_CATALOG_MISSING_REVISION = "missing" as const;

export type SessionBranchPoint =
  | { kind: "event"; index: number }
  | { kind: "user_message"; index: number; messageId?: string };

export type SessionIsolation = "shared" | "worktree";

/**
 * 后台会话：个人助手的例行检查、例行任务和后台运行建的隐藏会话。侧栏和手机列表不显示，
 * 置顶（收藏）后照常显示；在个人助手的「例行任务」里查看。
 */
export interface SessionBackground {
  /** triage：外部消息分诊用的会话（Telegram 桥接）；work：项目对话派出的一件事（runtime/projectWork.ts）。 */
  kind: "check-in" | "routine" | "run" | "triage" | "work";
  /** 例行任务、后台运行或项目里那件事的 ID。 */
  sourceId?: string;
  /** 例行任务这一次触发的 ID；「例行任务」页据此找到每次运行的会话和费用。 */
  fireId?: string;
}

export interface SessionCatalogRecord {
  version: typeof catalogVersion;
  sessionId: string;
  rootSessionId: string;
  parentSessionId?: string;
  branchPoint?: SessionBranchPoint;
  title?: string;
  pinned?: boolean;
  archived?: boolean;
  unread?: boolean;
  labels?: string[];
  personalization?: ChatPersonalizationOverride;
  isolation?: SessionIsolation;
  fastMode?: boolean;
  toolSelection?: SessionToolSelection;
  background?: SessionBackground;
  createdAt: string;
  updatedAt: string;
}

export interface SessionCatalogItem {
  id: string;
  fileName: string;
  summary: SessionSummary;
  rootSessionId: string;
  parentSessionId?: string;
  branchPoint?: SessionBranchPoint;
  title?: string;
  pinned?: boolean;
  archived?: boolean;
  unread?: boolean;
  labels?: string[];
  personalization?: ChatPersonalizationOverride;
  isolation?: SessionIsolation;
  fastMode?: boolean;
  toolSelection?: SessionToolSelection;
  background?: SessionBackground;
  metadataRevision?: string;
  hasChildren: boolean;
}

export interface RegisterSessionBranchOptions {
  sessionId: string;
  parentSessionId: string;
  branchPoint: SessionBranchPoint;
}

export interface SessionCatalogQuery {
  limit?: number;
  cursor?: string;
  parentSessionId?: string;
  includeArchived?: boolean;
}

export interface SessionCatalogPage {
  revision: string;
  items: SessionCatalogItem[];
  nextCursor?: string;
  revisionChanged?: boolean;
}

export interface SessionTreeNode {
  session: SessionCatalogItem;
  children: SessionTreeNode[];
}

export interface SessionCatalogMetadataPatch {
  title?: string;
  pinned?: boolean;
  archived?: boolean;
  unread?: boolean;
  labels?: string[];
  personalization?: ChatPersonalizationOverride;
  isolation?: SessionIsolation;
  fastMode?: boolean;
  toolSelection?: SessionToolSelection;
  background?: SessionBackground;
}

export class SessionCatalogConflictError extends Error {
  constructor(
    readonly sessionId: string,
    readonly expectedRevision: string,
    readonly actualRevision: string | undefined
  ) {
    super(`Session catalog revision conflict for ${sessionId}.`);
    this.name = "SessionCatalogConflictError";
  }
}

interface SessionCatalogCursor {
  version: typeof catalogVersion;
  revision: string;
  updatedAt: string;
  sessionId: string;
  parentSessionId?: string;
}

interface FileIdentity {
  dev: number;
  ino: number;
}

export function sessionCatalogDirectory(workspaceRoot: string): string {
  return path.join(projectSessionsDir(workspaceRoot), catalogDirectoryName);
}

export async function registerSessionBranch(
  workspaceRoot: string,
  options: RegisterSessionBranchOptions
): Promise<SessionCatalogRecord> {
  assertSessionId(options.sessionId);
  assertSessionId(options.parentSessionId);
  assertBranchPoint(options.branchPoint);
  const parent = await readSessionCatalogRecord(workspaceRoot, options.parentSessionId);
  const now = new Date().toISOString();
  return await writeSessionCatalogRecord(workspaceRoot, {
    version: catalogVersion,
    sessionId: options.sessionId,
    rootSessionId: parent?.rootSessionId ?? options.parentSessionId,
    parentSessionId: options.parentSessionId,
    branchPoint: options.branchPoint,
    personalization: parent?.personalization === undefined
      ? undefined
      : cloneChatPersonalizationOverride(parent.personalization),
    isolation: parent?.isolation,
    fastMode: parent?.fastMode,
    toolSelection: parent?.toolSelection,
    createdAt: now,
    updatedAt: now
  });
}

export async function writeSessionCatalogRecord(
  workspaceRoot: string,
  record: SessionCatalogRecord,
  options: { expectedRevision?: string } = {}
): Promise<SessionCatalogRecord> {
  assertCatalogRecord(record);
  const directory = await ensureCatalogDirectory(workspaceRoot);
  const target = catalogFilePath(directory, record.sessionId);
  return await withCatalogRecordLock(directory, record.sessionId, async () => {
    const existing = await readCatalogFile(target);
    assertExpectedRevision(record.sessionId, existing, options.expectedRevision);
    const next: SessionCatalogRecord = {
      ...existing,
      ...record,
      version: catalogVersion
    };
    await writeAtomically(target, `${JSON.stringify(next)}\n`);
    return next;
  });
}

export async function updateSessionCatalogMetadata(
  workspaceRoot: string,
  sessionId: string,
  patch: SessionCatalogMetadataPatch,
  expectedRevision?: string,
  /** draft 表示会话还没有内容，先写下创建时选好的设置。summarizeFile 只用于写完之后的索引刷新。 */
  options: { indexRefresh?: "background" | "wait"; onIndexRefresh?: (completion: Promise<void>) => void; draft?: boolean; summarizeFile?: SessionFileSummarizer } = {}
): Promise<SessionCatalogRecord> {
  assertSessionId(sessionId);
  const directory = await ensureCatalogDirectory(workspaceRoot);
  const target = catalogFilePath(directory, sessionId);
  const indexRefresh: { completion?: Promise<void> } = {};
  try {
    return await withCatalogRecordLock(directory, sessionId, async () => {
      const existing = await readCatalogFile(target);
      assertExpectedRevision(sessionId, existing, expectedRevision);
      // 持锁期间只有这里读摘要，最多一份。不交给 summarizeFile：它可能要启动进程、等握手和请求超时，
      // 而别的写入最多等这把锁 catalogLockTimeoutMs。索引刷新不在锁里等，照常使用。
      const summary = existing === undefined
        ? await readSessionSummary(workspaceRoot, sessionId).catch((error: unknown) => {
            if (isNotFound(error)) return undefined;
            throw error;
          })
        : undefined;
      if (!summary && !existing && !options.draft) throw new Error(`Session not found: ${sessionId}`);
      const now = new Date().toISOString();
      const base = existing ?? {
        version: catalogVersion,
        sessionId,
        rootSessionId: sessionId,
        createdAt: summary?.createdAt ?? now,
        updatedAt: summary?.updatedAt ?? now
      } satisfies SessionCatalogRecord;
      const next: SessionCatalogRecord = {
        ...base,
        title: patch.title === undefined ? base.title : patch.title,
        pinned: patch.pinned === undefined ? base.pinned : patch.pinned,
        archived: patch.archived === undefined ? base.archived : patch.archived,
        unread: patch.unread === undefined || patch.unread === false && base.unread === undefined
          ? base.unread
          : patch.unread,
        labels: patch.labels === undefined ? base.labels : [...patch.labels],
        personalization: patch.personalization === undefined
          ? base.personalization
          : cloneChatPersonalizationOverride(patch.personalization),
        isolation: patch.isolation === undefined ? base.isolation : patch.isolation,
        fastMode: patch.fastMode === undefined ? base.fastMode : patch.fastMode,
        toolSelection: patch.toolSelection === undefined ? base.toolSelection : patch.toolSelection,
        background: patch.background === undefined ? base.background : { ...patch.background },
        updatedAt: now
      };
      assertCatalogRecord(next);
      if (existing && catalogMetadataEquals(existing, next)) return existing;
      await writeAtomically(target, `${JSON.stringify(next)}\n`);
      // 个性化与工具选择只影响会话的执行策略，从未出现在外部 index.json 中。
      const executionOnly = (patch.personalization !== undefined || patch.toolSelection !== undefined)
        && Object.entries(patch).every(([key, value]) => value === undefined || key === "personalization" || key === "toolSelection");
      if (!executionOnly) {
        indexRefresh.completion = refreshSessionIndex(workspaceRoot, options.summarizeFile);
        options.onIndexRefresh?.(indexRefresh.completion);
      }
      return next;
    });
  } finally {
    if (options.indexRefresh === "wait") await indexRefresh.completion?.catch(() => undefined);
  }
}

export async function readSessionCatalogRecord(
  workspaceRoot: string,
  sessionId: string
): Promise<SessionCatalogRecord | undefined> {
  assertSessionId(sessionId);
  const directory = await readCatalogDirectory(workspaceRoot);
  if (!directory) return undefined;
  return await readCatalogFile(catalogFilePath(directory, sessionId));
}

export async function deleteSessionCatalogRecord(workspaceRoot: string, sessionId: string): Promise<void> {
  assertSessionId(sessionId);
  const directory = await ensureCatalogDirectory(workspaceRoot);
  const target = catalogFilePath(directory, sessionId);
  await withCatalogRecordLock(directory, sessionId, async () => {
    try {
      await assertCatalogFile(target);
      await fs.unlink(target);
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  });
}

export async function listSessionCatalog(workspaceRoot: string, persistSummaries = false, summarizeFile?: SessionFileSummarizer): Promise<SessionCatalogItem[]> {
  const projection = persistSummaries ? await openSessionSummaryProjection(workspaceRoot) : undefined;
  let summaries: SessionSummary[];
  try { summaries = await listSessionSummaries(workspaceRoot, false, projection, summarizeFile); }
  finally { projection?.close(); }
  if (!summaries.length) return [];
  const directory = await readCatalogDirectory(workspaceRoot);
  const items = new Array<SessionCatalogItem>(summaries.length);
  let nextIndex = 0;
  await Promise.all(Array.from({ length: Math.min(8, summaries.length) }, async () => {
    while (nextIndex < summaries.length) {
      const index = nextIndex++;
      const summary = summaries[index]!;
      const id = summary.fileName.replace(/\.jsonl$/u, "");
      const record = directory === undefined
        ? undefined
        : await readCatalogFile(catalogFilePath(directory, id), true).catch(() => undefined);
      items[index] = toCatalogItem(summary, record);
    }
  }));
  const parentCounts = new Map<string, number>();
  for (const item of items) {
    if (item.parentSessionId !== undefined) parentCounts.set(item.parentSessionId, (parentCounts.get(item.parentSessionId) ?? 0) + 1);
  }
  return items
    .map((item) => ({ ...item, hasChildren: (parentCounts.get(item.id) ?? 0) > 0 }))
    .sort(compareCatalogItems);
}

export async function querySessionCatalog(
  workspaceRoot: string,
  options: SessionCatalogQuery = {}
): Promise<SessionCatalogPage> {
  const all = await listSessionCatalog(workspaceRoot);
  const page = querySessionCatalogItems(all, options);
  return page;
}

export function querySessionCatalogItems(
  all: readonly SessionCatalogItem[],
  options: SessionCatalogQuery = {}
): SessionCatalogPage {
  const limit = normalizePageSize(options.limit);
  const filtered = options.parentSessionId === undefined
    ? all
    : all.filter((item) => item.parentSessionId === options.parentSessionId);
  const visible = options.includeArchived === false ? filtered.filter((item) => !item.archived) : filtered;
  const revision = catalogRevision(visible);
  const cursor = options.cursor === undefined ? undefined : decodeCursor(options.cursor);
  if (cursor && (cursor.revision !== revision || cursor.parentSessionId !== options.parentSessionId)) {
    return { revision, items: [], revisionChanged: true };
  }

  const start = cursor === undefined
    ? 0
    : visible.findIndex((item) => isAfterCursor(item, cursor));
  const pageStart = start < 0 ? visible.length : start;
  const items = visible.slice(pageStart, pageStart + limit);
  const last = items.at(-1);
  const lastIndex = last === undefined ? -1 : pageStart + items.length - 1;
  const nextCursor = last !== undefined && lastIndex < visible.length - 1
    ? encodeCursor({
      version: catalogVersion,
      revision,
      updatedAt: last.summary.updatedAt,
      sessionId: last.id,
      parentSessionId: options.parentSessionId
    })
    : undefined;
  return {
    revision,
    items,
    nextCursor,
    revisionChanged: false
  };
}

export function buildSessionTree(items: readonly SessionCatalogItem[]): SessionTreeNode[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const children = new Map<string, SessionCatalogItem[]>();
  for (const item of items) {
    if (!item.parentSessionId || item.parentSessionId === item.id || !byId.has(item.parentSessionId)) continue;
    const siblings = children.get(item.parentSessionId) ?? [];
    siblings.push(item);
    children.set(item.parentSessionId, siblings);
  }
  for (const siblings of children.values()) siblings.sort(compareCatalogItems);

  const roots = items.filter((item) => !item.parentSessionId || item.parentSessionId === item.id || !byId.has(item.parentSessionId));
  const visited = new Set<string>();
  const build = (item: SessionCatalogItem): SessionTreeNode => {
    const root: SessionTreeNode = { session: item, children: [] };
    visited.add(item.id);
    const stack = [root];
    while (stack.length) {
      const node = stack.pop()!;
      for (const child of children.get(node.session.id) ?? []) {
        if (visited.has(child.id)) continue;
        visited.add(child.id);
        const childNode: SessionTreeNode = { session: child, children: [] };
        node.children.push(childNode);
        stack.push(childNode);
      }
    }
    return root;
  };
  const tree = roots.sort(compareCatalogItems).map(build);
  for (const item of [...items].sort(compareCatalogItems)) {
    if (!visited.has(item.id)) tree.push(build(item));
  }
  return tree;
}

function toCatalogItem(summary: SessionSummary, record: SessionCatalogRecord | undefined): SessionCatalogItem {
  const id = summary.fileName.replace(/\.jsonl$/u, "");
  return {
    id,
    fileName: summary.fileName,
    summary,
    rootSessionId: record?.rootSessionId ?? id,
    parentSessionId: record?.parentSessionId,
    branchPoint: record?.branchPoint ? { ...record.branchPoint } : undefined,
    title: record?.title,
    pinned: record?.pinned,
    archived: record?.archived,
    unread: record?.unread,
    labels: record?.labels ? [...record.labels] : undefined,
    personalization: record?.personalization === undefined
      ? undefined
      : cloneChatPersonalizationOverride(record.personalization),
    isolation: record?.isolation,
    fastMode: record?.fastMode,
    toolSelection: record?.toolSelection,
    background: record?.background ? { ...record.background } : undefined,
    metadataRevision: record === undefined ? undefined : sessionCatalogRecordRevision(record),
    hasChildren: false
  };
}

function compareCatalogItems(left: SessionCatalogItem, right: SessionCatalogItem): number {
  return sessionTime(right.summary.updatedAt) - sessionTime(left.summary.updatedAt)
    || compareSessionIds(right.id, left.id);
}

function compareSessionIds(left: string, right: string): number {
  return left.localeCompare(right) || (left < right ? -1 : left > right ? 1 : 0);
}

function isAfterCursor(item: SessionCatalogItem, cursor: SessionCatalogCursor): boolean {
  const itemTime = sessionTime(item.summary.updatedAt);
  const cursorTime = sessionTime(cursor.updatedAt);
  return itemTime < cursorTime || itemTime === cursorTime && compareSessionIds(item.id, cursor.sessionId) < 0;
}

function catalogRevision(items: readonly SessionCatalogItem[]): string {
  const payload = items.map((item) => ({
    id: item.id,
    updatedAt: item.summary.updatedAt,
    eventCount: item.summary.eventCount,
    rootSessionId: item.rootSessionId,
    parentSessionId: item.parentSessionId,
    branchPoint: item.branchPoint,
    hasChildren: item.hasChildren,
    title: item.title,
    pinned: item.pinned,
    archived: item.archived,
    unread: item.unread,
    labels: item.labels,
    personalization: item.personalization,
    isolation: item.isolation,
    background: item.background,
    metadataRevision: item.metadataRevision
  }));
  return `sha256:${createHash("sha256").update(JSON.stringify(payload)).digest("hex")}`;
}

export function sessionCatalogRecordRevision(record: SessionCatalogRecord): string {
  return `sha256:${createHash("sha256").update(JSON.stringify(record)).digest("hex")}`;
}

function normalizePageSize(limit: number | undefined): number {
  const value = limit ?? defaultPageSize;
  if (!Number.isSafeInteger(value) || value < 1 || value > maxPageSize) {
    throw new RangeError(`Session catalog page size must be between 1 and ${String(maxPageSize)}.`);
  }
  return value;
}

function encodeCursor(cursor: SessionCatalogCursor): string {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

function decodeCursor(value: string): SessionCatalogCursor {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (!isCursor(parsed)) throw new Error("invalid cursor");
    return parsed;
  } catch {
    throw new Error("Invalid session catalog cursor.");
  }
}

function isCursor(value: unknown): value is SessionCatalogCursor {
  if (!isRecord(value)) return false;
  return value.version === catalogVersion
    && typeof value.revision === "string"
    && typeof value.updatedAt === "string"
    && typeof value.sessionId === "string"
    && (value.parentSessionId === undefined || typeof value.parentSessionId === "string");
}

async function ensureCatalogDirectory(workspaceRoot: string): Promise<string> {
  const existing = await readCatalogDirectory(workspaceRoot);
  if (existing) {
    await fs.chmod(existing, 0o700);
    return existing;
  }
  await ensureAgentDirs(workspaceRoot);
  const canonicalWorkspace = await fs.realpath(path.resolve(workspaceRoot));
  const sessionsDirectory = path.resolve(projectSessionsDir(canonicalWorkspace));
  if (await fs.realpath(sessionsDirectory) !== sessionsDirectory) {
    throw new Error("Project session storage resolves outside the global session directory.");
  }
  const directory = path.join(sessionsDirectory, catalogDirectoryName);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory() || await fs.realpath(directory) !== directory) {
    throw new Error("Session catalog directory must be a real directory.");
  }
  await fs.chmod(directory, 0o700);
  return directory;
}

async function readCatalogDirectory(workspaceRoot: string): Promise<string | undefined> {
  const canonicalWorkspace = await fs.realpath(path.resolve(workspaceRoot));
  const sessionsDirectory = path.resolve(projectSessionsDir(canonicalWorkspace));
  const canonicalSessions = await readRealDirectory(sessionsDirectory, "Project session storage");
  if (!canonicalSessions) return undefined;
  return await readRealDirectory(path.join(canonicalSessions, catalogDirectoryName), "Session catalog directory");
}

async function readRealDirectory(directory: string, label: string): Promise<string | undefined> {
  try {
    const stat = await fs.lstat(directory);
    if (stat.isSymbolicLink() || !stat.isDirectory() || await fs.realpath(directory) !== directory) {
      throw new Error(`${label} must be a real directory.`);
    }
    return directory;
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

async function writeSessionIndexFile(workspaceRoot: string, items: readonly SessionCatalogItem[]): Promise<void> {
  try {
    const directory = await ensureCatalogDirectory(workspaceRoot);
    const sessionsDirectory = path.dirname(directory);
    const payload = {
      version: 1,
      workspaceRoot: path.resolve(workspaceRoot),
      generatedAt: new Date().toISOString(),
      sessions: items.map((item) => ({
        sessionId: item.id,
        file: item.fileName,
        title: item.title,
        rootSessionId: item.rootSessionId,
        parentSessionId: item.parentSessionId,
        createdAt: item.summary.createdAt,
        updatedAt: item.summary.updatedAt,
        eventCount: item.summary.eventCount,
        isolation: item.isolation,
        fastMode: item.fastMode,
      }))
    };
    await writeAtomically(path.join(sessionsDirectory, sessionIndexFileName), `${JSON.stringify(payload, null, 2)}\n`);
  } catch {}
}

const indexRefreshes = new Map<string, { dirty: boolean; completion: Promise<void> }>();

/** 同一个目录的刷新合并成一次，用的是发起那一次的 summarizeFile；两种实现的结果相同。 */
export async function refreshSessionIndex(workspaceRoot: string, summarizeFile?: SessionFileSummarizer): Promise<void> {
  try {
    const root = await fs.realpath(path.resolve(workspaceRoot));
    const active = indexRefreshes.get(root);
    if (active) {
      active.dirty = true;
      return await active.completion;
    }
    const state = { dirty: true, completion: Promise.resolve() };
    indexRefreshes.set(root, state);
    state.completion = (async () => {
      try {
        while (state.dirty) {
          state.dirty = false;
          await writeSessionIndexFile(root, await listSessionCatalog(root, false, summarizeFile));
        }
      } finally {
        indexRefreshes.delete(root);
      }
    })();
    await state.completion;
  } catch {}
}

function catalogFilePath(directory: string, sessionId: string): string {
  assertSessionId(sessionId);
  return path.join(directory, `${sessionId}.json`);
}

function assertExpectedRevision(
  sessionId: string,
  record: SessionCatalogRecord | undefined,
  expectedRevision: string | undefined
): void {
  const actualRevision = record === undefined ? undefined : sessionCatalogRecordRevision(record);
  if (expectedRevision === SESSION_CATALOG_MISSING_REVISION) {
    if (record === undefined) return;
    throw new SessionCatalogConflictError(sessionId, expectedRevision, actualRevision);
  }
  if (expectedRevision !== undefined && expectedRevision !== actualRevision) {
    throw new SessionCatalogConflictError(sessionId, expectedRevision, actualRevision);
  }
}

function catalogMetadataEquals(left: SessionCatalogRecord, right: SessionCatalogRecord): boolean {
  return left.title === right.title
    && left.pinned === right.pinned
    && left.archived === right.archived
    && left.unread === right.unread
    && optionalStringArraysEqual(left.labels, right.labels)
    && JSON.stringify(left.personalization) === JSON.stringify(right.personalization)
    && left.isolation === right.isolation
    && left.fastMode === right.fastMode
    && JSON.stringify(left.toolSelection) === JSON.stringify(right.toolSelection)
    && JSON.stringify(left.background) === JSON.stringify(right.background);
}

function optionalStringArraysEqual(left: readonly string[] | undefined, right: readonly string[] | undefined): boolean {
  return left === right || left !== undefined
    && right !== undefined
    && left.length === right.length
    && left.every((value, index) => value === right[index]);
}

async function withCatalogRecordLock<T>(
  directory: string,
  sessionId: string,
  operation: () => Promise<T>
): Promise<T> {
  const lockDirectory = await ensureCatalogLockDirectory(directory);
  const databasePath = path.join(lockDirectory, `${sessionId}.sqlite`);
  const predecessor = catalogLockQueues.get(databasePath) ?? Promise.resolve();
  let releaseTurn: () => void = () => undefined;
  const turn = new Promise<void>((resolve) => {
    releaseTurn = resolve;
  });
  const queued = predecessor.then(() => turn);
  catalogLockQueues.set(databasePath, queued);
  await predecessor;
  try {
    return await withCatalogDatabaseLock(databasePath, operation);
  } finally {
    releaseTurn();
    if (catalogLockQueues.get(databasePath) === queued) catalogLockQueues.delete(databasePath);
  }
}

async function withCatalogDatabaseLock<T>(databasePath: string, operation: () => Promise<T>): Promise<T> {
  const identity = await ensureCatalogLockDatabase(databasePath);
  const database = new DatabaseSync(databasePath, { timeout: 0 });
  let transactionOpen = false;
  const execute = async (statement: "BEGIN IMMEDIATE" | "COMMIT"): Promise<void> => {
    const deadline = performance.now() + catalogLockTimeoutMs;
    for (;;) {
      try {
        database.exec(statement);
        return;
      } catch (error) {
        if (!(error instanceof Error) || !("errcode" in error)
          || typeof error.errcode !== "number" || (error.errcode & 0xff) !== 5) throw error;
        const remaining = deadline - performance.now();
        if (remaining <= 0) throw error;
        await delay(Math.min(20, remaining));
        await assertCatalogLockDatabase(databasePath, identity);
      }
    }
  };
  try {
    await assertCatalogLockDatabase(databasePath, identity);
    await execute("BEGIN IMMEDIATE");
    transactionOpen = true;
    await assertCatalogLockDatabase(databasePath, identity);
    const result = await operation();
    await execute("COMMIT");
    transactionOpen = false;
    return result;
  } catch (error) {
    if (transactionOpen) {
      try {
        database.exec("ROLLBACK");
      } catch {}
    }
    throw error;
  } finally {
    database.close();
  }
}

async function ensureCatalogLockDirectory(directory: string): Promise<string> {
  const lockDirectory = path.join(directory, catalogLockDirectoryName);
  await fs.mkdir(lockDirectory, { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(lockDirectory);
  if (stat.isSymbolicLink() || !stat.isDirectory() || await fs.realpath(lockDirectory) !== lockDirectory) {
    throw new Error("Session catalog lock directory must be a real directory.");
  }
  await fs.chmod(lockDirectory, 0o700);
  return lockDirectory;
}

async function ensureCatalogLockDatabase(databasePath: string): Promise<FileIdentity> {
  let handle: FileHandle | undefined;
  try {
    handle = await fs.open(
      databasePath,
      constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
      0o600
    );
    await handle.chmod(0o600);
    await handle.sync();
  } catch (error) {
    if (!isAlreadyExists(error)) throw error;
  } finally {
    await handle?.close();
  }
  const stat = await assertCatalogLockDatabase(databasePath);
  await fs.chmod(databasePath, 0o600);
  return fileIdentity(stat);
}

async function assertCatalogLockDatabase(
  databasePath: string,
  expectedIdentity?: FileIdentity
): Promise<Stats> {
  const stat = await fs.lstat(databasePath);
  if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1 || await fs.realpath(databasePath) !== databasePath) {
    throw new Error(`Unsafe session catalog lock database: ${path.basename(databasePath)}`);
  }
  if (expectedIdentity !== undefined && !sameFileIdentity(expectedIdentity, fileIdentity(stat))) {
    throw new Error("Session catalog lock database changed during access.");
  }
  return stat;
}

function fileIdentity(stat: Stats): FileIdentity {
  return { dev: stat.dev, ino: stat.ino };
}

function sameFileIdentity(left: FileIdentity, right: FileIdentity): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

const catalogReadCache = new Map<string, { fingerprint: SessionFileFingerprint; record: SessionCatalogRecord }>();

async function readCatalogFile(filePath: string, useCache = false): Promise<SessionCatalogRecord | undefined> {
  try {
    const fingerprint = sessionFileFingerprint(await assertCatalogFile(filePath));
    const cached = useCache ? catalogReadCache.get(filePath) : undefined;
    if (cached && sameSessionFingerprint(fingerprint, cached.fingerprint)) return cached.record;
    const parsed: unknown = JSON.parse(await fs.readFile(filePath, "utf8"));
    if (!isCatalogRecord(parsed) || parsed.sessionId !== path.basename(filePath, ".json")) {
      throw new Error(`Invalid session catalog record: ${path.basename(filePath)}`);
    }
    const { planning: _removedPlanning, ...record } = parsed as SessionCatalogRecord & { planning?: unknown };
    if (useCache && sameSessionFingerprint(fingerprint, sessionFileFingerprint(await assertCatalogFile(filePath)))) {
      catalogReadCache.delete(filePath);
      catalogReadCache.set(filePath, { fingerprint, record });
      if (catalogReadCache.size > 4096) catalogReadCache.delete(catalogReadCache.keys().next().value!);
    }
    return record;
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw error;
  }
}

async function assertCatalogFile(filePath: string): Promise<Stats> {
  const stat = await fs.lstat(filePath);
  if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1) {
    throw new Error(`Session catalog record must be a single-link regular file: ${path.basename(filePath)}`);
  }
  if (await fs.realpath(path.dirname(filePath)) !== path.dirname(filePath)) {
    throw new Error("Session catalog directory changed during access.");
  }
  return stat;
}

async function writeAtomically(target: string, content: string): Promise<void> {
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
    await fs.chmod(temporary, 0o600);
    await moveIntoPlace(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => undefined);
  }
}

function assertCatalogRecord(record: SessionCatalogRecord): void {
  if (record.version !== catalogVersion) throw new Error("Unsupported session catalog version.");
  assertSessionId(record.sessionId);
  assertSessionId(record.rootSessionId);
  if (record.parentSessionId !== undefined) assertSessionId(record.parentSessionId);
  if (record.branchPoint !== undefined) assertBranchPoint(record.branchPoint);
  assertCatalogMetadata(record);
  if (!record.createdAt || !record.updatedAt) throw new Error("Session catalog timestamps are required.");
}

function isCatalogRecord(value: unknown): value is SessionCatalogRecord {
  if (!isRecord(value) || value.version !== catalogVersion) return false;
  if (typeof value.sessionId !== "string" || typeof value.rootSessionId !== "string") return false;
  if (value.parentSessionId !== undefined && typeof value.parentSessionId !== "string") return false;
  if (value.branchPoint !== undefined && !isBranchPoint(value.branchPoint)) return false;
  if (value.title !== undefined && typeof value.title !== "string") return false;
  if (value.pinned !== undefined && typeof value.pinned !== "boolean") return false;
  if (value.archived !== undefined && typeof value.archived !== "boolean") return false;
  if (value.unread !== undefined && typeof value.unread !== "boolean") return false;
  if (value.labels !== undefined && (!Array.isArray(value.labels) || !value.labels.every((label) => typeof label === "string"))) return false;
  if (value.personalization !== undefined && !chatPersonalizationOverrideSchema.safeParse(value.personalization).success) return false;
  if (value.isolation !== undefined && value.isolation !== "shared" && value.isolation !== "worktree") return false;
  if (value.fastMode !== undefined && typeof value.fastMode !== "boolean") return false;
  if (value.toolSelection !== undefined && !sessionToolSelectionSchema.safeParse(value.toolSelection).success) return false;
  if (value.background !== undefined && !isSessionBackground(value.background)) return false;
  return typeof value.createdAt === "string" && typeof value.updatedAt === "string";
}

function assertCatalogMetadata(record: SessionCatalogRecord): void {
  if (record.title !== undefined && (!record.title.trim() || record.title.length > 120)) throw new Error("Invalid session catalog title.");
  if (record.labels !== undefined && record.labels.some((label) => !label.trim() || label.length > 64)) throw new Error("Invalid session catalog labels.");
  if (record.personalization !== undefined) chatPersonalizationOverrideSchema.parse(record.personalization);
  if (record.isolation !== undefined && record.isolation !== "shared" && record.isolation !== "worktree") {
    throw new Error("Invalid session isolation.");
  }
  if (record.fastMode !== undefined && typeof record.fastMode !== "boolean") throw new Error("Invalid session fast mode.");
  if (record.toolSelection !== undefined) sessionToolSelectionSchema.parse(record.toolSelection);
  if (record.background !== undefined && !isSessionBackground(record.background)) throw new Error("Invalid session background marker.");
}

function isSessionBackground(value: unknown): value is SessionBackground {
  return isRecord(value) && (value.kind === "check-in" || value.kind === "routine" || value.kind === "run" || value.kind === "triage" || value.kind === "work")
    && (value.sourceId === undefined || (typeof value.sourceId === "string" && value.sourceId.length <= 200))
    && (value.fireId === undefined || (typeof value.fireId === "string" && value.fireId.length <= 200))
    && Object.keys(value).every(key => key === "kind" || key === "sourceId" || key === "fireId");
}

function assertBranchPoint(value: SessionBranchPoint): void {
  if (!isBranchPoint(value)) throw new Error("Invalid session branch point.");
}

function isBranchPoint(value: unknown): value is SessionBranchPoint {
  if (!isRecord(value) || typeof value.index !== "number" || !Number.isSafeInteger(value.index) || value.index < 0) return false;
  if (value.kind === "event") return true;
  return value.kind === "user_message" && (value.messageId === undefined || typeof value.messageId === "string");
}

function assertSessionId(value: string): void {
  if (!value || value === "." || value === ".." || value.includes("\0") || value.includes("/") || value.includes("\\")) {
    throw new Error(`Invalid session id: ${value}`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sessionTime(value: string): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function isAlreadyExists(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST";
}
