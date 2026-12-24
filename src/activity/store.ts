import { randomUUID } from "node:crypto";
import { type Dirent, lstatSync, realpathSync, renameSync } from "node:fs";
import { chmod, lstat, mkdir, readdir, realpath, rename, rm, rmdir, stat, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  ActivityAnalysisSnapshot,
  ActivityEventType,
  ActivitySnapshotStorageTier,
  ActivitySource,
  ActivityStorageTier
} from "./types.js";
import type {
  ActivityAnySummaryRecord,
  ActivitySummaryKind,
  ActivitySummaryRecord,
  ActivitySummarySource,
  ActivitySummaryStats,
  ActivityWeeklySummaryRecord,
  ActivityWeeklySummaryStats
} from "./summary.js";
import { activityEventData, ensureActivityTables, activityEventProjection } from "./schema.js";
import { activitySummary, redactActivityOcrText, redactActivityText } from "./redaction.js";
import { withLocalFileWriteLock } from "../utils/localFileLock.js";
import { enableWal } from "../utils/sqlite.js";
import { AGENT_DATABASE_FILE } from "../config/paths.js";
import { defaultActivityDirectory } from "./settings.js";

export interface ActivitySummaryWriteSnapshot {
  kind: ActivitySummaryKind;
  dateKey: string;
  state: string | undefined;
}

export interface ActivityReportCache {
  report: string;
  reportGeneratedAt: number;
  reportStats: NonNullable<ActivitySummaryStats["reportStats"]>;
  reportState: NonNullable<ActivitySummaryStats["reportState"]> & { generation: string };
}

export interface ActivityEventInput {
  sessionId: string;
  occurredAt: string;
  eventType: ActivityEventType | string;
  source?: ActivitySource;
  application?: string;
  bundleId?: string;
  windowTitle?: string;
  rawText?: string;
  rawOcrText?: string;
  url?: string;
  captureId?: string;
  mouseEventType?: string;
  mouseButton?: string;
  keyCode?: number;
  keyModifiers?: number;
  mouseX?: number;
  mouseY?: number;
  inputEventFirstAt?: string;
  fallbackReason?: string;
  via?: string;
  /** 窗口标题来自浏览器标签，还是用辅助功能读取的窗口。 */
  titleSource?: "browser" | "window";
  inputEventCount?: number;
}

export interface ActivityFallbackCaptureInput extends ActivityEventInput {
  jpeg: Uint8Array;
  width?: number;
  height?: number;
  captureTrigger?: string;
  contentHash?: string;
  histogram?: number[];
  histogramChange?: number;
  pixelDiff?: number;
}

export interface ActivitySessionRecord {
  id: string;
  startedAt: string;
  endedAt?: string;
  snapshotCount: number;
  eventCount: number;
  applications: string[];
  analysisTitle?: string;
  analysisDescription?: string;
  analysisStatus?: string;
  analysisError?: string;
}

export interface ActivityStoreSnapshot {
  sessions: number;
  events: number;
  fallbackCaptures: number;
  storageBytes: number;
  recentSessions: ActivitySessionRecord[];
  analysis?: ActivityAnalysisSnapshot;
}

export type ActivityRecordId = string;

export interface ActivitySearchResult {
  id: ActivityRecordId;
  sessionId: string;
  snapshotId?: string;
  createdAt?: number;
  occurredAt: string;
  source: ActivitySource;
  eventType: string;
  application?: string;
  windowTitle?: string;
  summary: string;
  ocrText?: string;
  url?: string;
  fallbackReason?: string;
  snapshotPath?: string;
  mouseButton?: string;
  keyCode?: number;
  keyModifiers?: number;
  mouseX?: number;
  mouseY?: number;
  inputEventFirstAt?: string;
}

export interface ActivityStoredEvent extends ActivitySearchResult {
  inputEventCount: number;
  snapshotId?: ActivityRecordId;
  captureId?: string;
}

export interface ActivitySnapshotRecord {
  id: ActivityRecordId;
  sessionId: string;
  capturedAt: string;
  filePath?: string;
  bytes: number;
  width?: number;
  height?: number;
  trigger?: string;
  contentHash?: string;
  histogram?: number[];
  histogramChange?: number;
  pixelDiff?: number;
  storageTier: ActivitySnapshotStorageTier;
}

export type ActivitySessionEvent = ActivityStoredEvent;

export interface ActivityOcrFrame {
  id: ActivityRecordId;
  sessionId: string;
  snapshotId: ActivityRecordId;
  occurredAt: string;
  text: string;
  application?: string;
  windowTitle?: string;
}

export interface ActivityHttpSessionRecord {
  id: string;
  startedAt: number;
  endedAt: number | null;
  durationMs: number | null;
  triggerKind: string;
  appNames: string[];
  eventCount: number;
  snapshotCount: number;
  totalBytes: number;
  analysisStatus: string;
  analysisTitle: string | null;
  analysisDescription: string | null;
  analysisModel: string | null;
  analysisError: string | null;
  analyzedAt: number | null;
  worthMemory: boolean;
  worthKnowledge: boolean;
  isMeeting: boolean;
  storageTier: string;
  entities: Record<string, unknown> | string[];
  topics: string[];
  project: string | null;
  highlights: string[];
  createdAt: number;
  updatedAt: number;
}

export interface ActivityOcrEmbeddingSource {
  id: ActivityRecordId;
  sessionId: string;
  text: string;
}

export interface ActivityOcrEmbeddingRow extends ActivityOcrEmbeddingSource {
  createdAt: number;
  snapshotId: string;
  occurredAt: string;
  startedAt: string;
  application?: string;
  windowTitle?: string;
  embedding: Float32Array;
}

export interface ActivityAnalysisCommit {
  label?: string;
  ref?: string;
  repo?: string;
  hash?: string;
  message?: string;
  url?: string;
}

export type ActivityAnalysisPerson = string | { handle: string; name?: string };

export interface ActivityAnalysisEntityDetails {
  prs: ActivityAnalysisReference[];
  issues: ActivityAnalysisReference[];
  commits: ActivityAnalysisCommit[];
  people: ActivityAnalysisPerson[];
  identifiers: string[];
  repos: string[];
  versions: string[];
  events: string[];
  decisions: string[];
  urls: string[];
}

export interface ActivityAnalysisReference {
  label?: string;
  ref?: string;
  repo?: string;
  number?: number;
  url?: string;
  title?: string;
}

export interface ActivitySessionAnalysis {
  sessionId: string;
  analyzedAt: string;
  analyzerModel: string;
  analysisStatus?: "pending" | "skipped" | "failed" | "analyzed" | "not_worth";
  project?: string;
  title?: string;
  description?: string;
  summary: string;
  topics: string[];
  prs: ActivityAnalysisReference[];
  issues: ActivityAnalysisReference[];
  people: string[];
  versions: string[];
  decisions: string[];
  entities: string[];
  highlights: string[];
  commits?: ActivityAnalysisCommit[];
  identifiers?: string[];
  repos?: string[];
  events?: string[];
  urls?: string[];
  entityDetails?: ActivityAnalysisEntityDetails;
  worthMemory: boolean;
  worthKnowledge: boolean;
  isMeeting: boolean;
  storageTier: ActivityStorageTier;
  confidence: number;
  sourceEventCount: number;
  inputHash: string;
}

export interface ActivityAnalysisReportRow extends ActivitySessionAnalysis {
  sessionStartedAt: string;
}

export interface ActivityReportSourceSession {
  id: string;
  startedAt: string;
  endedAt?: string;
  durationMs: number;
  appNames: string[];
  focusEvents: Array<{ at: string; app?: string }>;
  browserUrls: string[];
  analysis?: ActivityAnalysisReportRow;
}

export interface ActivityPendingAnalysisSession {
  id: string;
  startedAt: string;
  endedAt: string;
  eventCount: number;
  durationMs: number;
  snapshotCount: number;
  appNames: string[];
}

export interface ActivityEventSummary {
  occurredAt: string;
  summary: string;
  application?: string;
  windowTitle?: string;
  eventType?: string;
  ocrText?: string;
  url?: string;
}

export interface ActivitySessionAnalysisSnapshot {
  session: ActivityPendingAnalysisSession;
  events: ActivityEventSummary[];
  ocrTexts: string[];
  revision: string;
  state: string;
  analysis?: ActivitySessionAnalysis;
}

export type ActivityAnalysisChange =
  | { analysis: ActivitySessionAnalysis }
  | { status: "skipped" | "failed"; details: {
    model?: string; error?: string; analyzedAt?: string; description?: string;
  } };

export interface ActivityRecentSessionRow {
  id: string;
  startedAt: string;
  endedAt?: string;
  eventCount: number;
  analysis?: ActivitySessionAnalysis;
}

export interface ActivitySessionDetail {
  id: string;
  startedAt: string;
  endedAt?: string;
  eventCount: number;
  events: ActivitySessionEvent[];
  snapshots: ActivitySnapshotRecord[];
  analysis?: ActivitySessionAnalysis;
}

/**
 * 截图索引在数据目录的数据库里。默认截图目录必须跟随同一数据目录，
 * 否则独立环境的空索引会把日常目录中的截图当成无主文件清理掉。
 */
export function resolveActivityDirectory(value: string, agentDir: string): string {
  const trimmed = value.trim();
  if (trimmed === defaultActivityDirectory) return path.join(path.resolve(agentDir), path.basename(defaultActivityDirectory));
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/")) return path.join(os.homedir(), trimmed.slice(2));
  return path.resolve(trimmed);
}

export type ActivitySnapshotCompressor = (file: string, target: { width: number; height: number; quality: number }) => Promise<{ data: Buffer; width: number; height: number }>;

export class ActivityStore {
  private database?: DatabaseSync;
  private root?: string;
  private defaultRoot?: string;

  async open(directory: string, agentDir: string): Promise<void> {
    await this.close();
    const root = resolveActivityDirectory(directory, agentDir);
    const defaultRoot = resolveActivityDirectory(defaultActivityDirectory, agentDir);
    const agentRoot = path.resolve(agentDir);
    const snapshots = path.join(root, "snapshots");
    await mkdir(agentRoot, { recursive: true, mode: 0o700 });
    const agentRootStat = await lstat(agentRoot);
    if (!agentRootStat.isDirectory() || agentRootStat.isSymbolicLink()) {
      throw new Error("Agent database directory must be a real directory.");
    }
    const canonicalAgentRoot = await realpath(agentRoot);
    await chmod(agentRoot, 0o700);
    await mkdir(snapshots, { recursive: true, mode: 0o700 });
    // 自定义目录可能是用户已有的文件夹，不改它的权限；截图和日期目录建立时已限制为仅本人可读。
    if (root === defaultRoot) {
      await chmod(root, 0o700);
      await chmod(snapshots, 0o700);
    }
    const databasePath = path.join(canonicalAgentRoot, AGENT_DATABASE_FILE);
    try {
      const databaseStat = await lstat(databasePath);
      if (!databaseStat.isFile() || databaseStat.isSymbolicLink() || databaseStat.nlink !== 1 || await realpath(databasePath) !== databasePath) {
        throw new Error("Agent database must be a regular, canonical file.");
      }
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
    }
    const database = new DatabaseSync(databasePath, { timeout: 5_000 });
    try {
      await chmod(databasePath, 0o600);
      enableWal(database);
      // 桌面和命令行可能同时打开。检查和补齐表结构放在同一个写事务里，不会重复添加字段。重建旧版的表要先关闭外键，事务里不能再改。
      database.exec("PRAGMA foreign_keys = OFF; BEGIN IMMEDIATE;");
      database.exec("CREATE TABLE IF NOT EXISTS activity_generation (id INTEGER PRIMARY KEY CHECK (id = 1), revision TEXT NOT NULL);");
      database.prepare("INSERT OR IGNORE INTO activity_generation (id, revision) VALUES (1, ?)").run(randomUUID());
      if (!(database.prepare("PRAGMA table_info(activity_generation)").all() as Array<{ name: string }>).some((column) => column.name === "data_revision")) {
        database.exec("ALTER TABLE activity_generation ADD COLUMN data_revision INTEGER NOT NULL DEFAULT 0");
      }
      database.exec(`
        CREATE TABLE IF NOT EXISTS activity_sessions (
          id TEXT PRIMARY KEY,
          started_at INTEGER NOT NULL,
          ended_at INTEGER,
          duration_ms INTEGER,
          updated_at INTEGER,
          event_count INTEGER NOT NULL DEFAULT 0
        );
      `);
      this.ensureSessionColumns(database);
      this.ensureSessionCompatibilityColumns(database);
      ensureActivityTables(database);
      // 旧版本写入的截图没有记录目录，它们属于当前设置里的目录。
      database.prepare("UPDATE activity_snapshots SET directory = ? WHERE directory IS NULL").run(root === defaultRoot ? "" : root);
      database.exec(`
        CREATE TABLE IF NOT EXISTS activity_summaries (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          date_key TEXT NOT NULL,
          summary TEXT NOT NULL,
          stats TEXT NOT NULL DEFAULT '{}',
          stats_json TEXT NOT NULL DEFAULT '{}',
          model TEXT,
          is_partial INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          generated_at TEXT,
          UNIQUE (kind, date_key)
        );
        CREATE INDEX IF NOT EXISTS activity_summaries_date_idx ON activity_summaries(date_key);
      `);
      this.ensureSummaryColumns(database);
      database.exec(`
        DROP TRIGGER IF EXISTS activity_ocr_chunks_text_changed;
        DROP TABLE IF EXISTS activity_ocr_chunks;
      `);
      database.exec(`
        CREATE INDEX IF NOT EXISTS activity_analysis_time_idx ON activity_sessions(analysis_generated_at);
        CREATE INDEX IF NOT EXISTS activity_analysis_project_idx ON activity_sessions(project);
      `);
      database.exec("DROP TABLE IF EXISTS activity_fts; DROP TABLE IF EXISTS activity_fts_metadata;");
      for (const table of ["activity_sessions", "activity_events"]) {
        for (const operation of ["INSERT", "UPDATE", "DELETE"]) {
          database.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_cache_${operation.toLowerCase()}
            AFTER ${operation} ON ${table} BEGIN
              UPDATE activity_generation SET data_revision = data_revision + 1 WHERE id = 1;
            END;`);
        }
      }
      database.exec("COMMIT; PRAGMA foreign_keys = ON;");
      this.database = database;
      this.root = root;
      this.defaultRoot = defaultRoot;
    } catch (error) {
      database.close();
      throw error;
    }
  }

  async close(): Promise<void> {
    this.database?.close();
    this.database = undefined;
    this.root = undefined;
  }

  /** 截图文件和记录要一起改。锁放在数据目录里：自定义目录可能是用户的文件夹，也可能在不支持文件权限的外接磁盘上。 */
  private async withFileLock<T>(operation: () => Promise<T>): Promise<T> {
    if (this.defaultRoot === undefined) throw new Error("Activity 存储目录尚未初始化。");
    return await withLocalFileWriteLock(this.defaultRoot, ".activity.files.lock", operation);
  }

  startSession(startedAt: string, triggerKind = "idle"): string {
    const database = this.requireDatabase();
    const id = randomUUID();
    const now = Date.now();
    const startedAtMs = activityEpochMilliseconds(startedAt);
    database.prepare(`
      INSERT INTO activity_sessions
        (id, started_at, updated_at, created_at, trigger_kind, analysis_status, app_names)
      VALUES (?, ?, ?, ?, ?, 'pending', '[]')
    `).run(id, startedAtMs, now, now, triggerKind);
    return id;
  }

  endSession(sessionId: string, endedAt: string): void {
    const database = this.requireDatabase();
    const row = database.prepare("SELECT started_at FROM activity_sessions WHERE id = ? AND ended_at IS NULL").get(sessionId) as { started_at: unknown } | undefined;
    if (!row) return;
    database.prepare("UPDATE activity_sessions SET ended_at = ?, duration_ms = ?, updated_at = ? WHERE id = ? AND ended_at IS NULL")
      .run(activityEpochMilliseconds(endedAt), durationBetween(row.started_at, endedAt), Date.now(), sessionId);
  }

  /** 关闭上次没有正常结束的会话（崩溃、断电）。结束时间取最后一条事件或截图，之后没有记录，不能算成活动。 */
  closeOpenSessions(): void {
    const lastSeen = `MAX(started_at,
      COALESCE((SELECT MAX(timestamp) FROM activity_events WHERE session_id = activity_sessions.id), 0),
      COALESCE((SELECT MAX(timestamp) FROM activity_snapshots WHERE session_id = activity_sessions.id), 0))`;
    this.requireDatabase().prepare(`
      UPDATE activity_sessions
      SET ended_at = ${lastSeen},
          duration_ms = ${lastSeen} - started_at,
          updated_at = ?
      WHERE ended_at IS NULL
    `).run(Date.now());
  }

  recordEvent(input: ActivityEventInput): ActivityStoredEvent {
    return this.insertEvent(input, undefined);
  }

  async recordFallbackCapture(input: ActivityFallbackCaptureInput): Promise<ActivityStoredEvent> {
    const root = this.requireRoot();
    return await this.withFileLock(async () => {
      const captureId = normalizeShortText(input.captureId);
      if (captureId) {
        const existing = this.findStoredEventByCaptureId(captureId);
        if (existing) return existing;
      }
      const timestamp = safeSnapshotTimestamp(input.occurredAt);
      const dateKey = snapshotDateKey(input.occurredAt);
      const relativeSnapshotPath = path.join("snapshots", dateKey, `${timestamp}-${randomUUID().slice(0, 8)}.jpg`);
      const snapshotPath = path.join(root, relativeSnapshotPath);
      await mkdir(path.dirname(snapshotPath), { recursive: true, mode: 0o700 });
      const temporaryDirectory = path.join(root, ".capture-tmp");
      await mkdir(temporaryDirectory, { recursive: true, mode: 0o700 });
      const temporaryPath = path.join(temporaryDirectory, `${randomUUID()}.tmp`);
      await writeFile(temporaryPath, input.jpeg, { mode: 0o600 });
      try {
        await rename(temporaryPath, snapshotPath);
        await chmod(snapshotPath, 0o600);
        const stored = this.insertEvent({
          ...input,
          source: "screenshot_fallback",
          eventType: input.eventType || "fallback_capture"
        }, {
          relativeSnapshotPath,
          bytes: input.jpeg.byteLength,
          width: input.width,
          height: input.height,
          trigger: input.captureTrigger ?? input.fallbackReason ?? input.eventType,
          contentHash: input.contentHash,
          histogram: input.histogram,
          histogramChange: input.histogramChange,
          pixelDiff: input.pixelDiff
        });
        if (stored.snapshotPath !== relativeSnapshotPath) {
          await unlink(snapshotPath).catch(() => undefined);
        }
        return stored;
      } catch (error) {
        await unlink(temporaryPath).catch(() => undefined);
        await unlink(snapshotPath).catch(() => undefined);
        throw error;
      }
    });
  }

  snapshot(limit = 10): ActivityStoreSnapshot {
    const database = this.requireDatabase();
    const counts = database.prepare(`
      SELECT
        (SELECT COUNT(*) FROM activity_sessions) AS sessions,
        (SELECT COUNT(*) FROM ${activityEventProjection} WHERE source <> 'screenshot_fallback') AS events,
        (SELECT COUNT(*) FROM activity_snapshots WHERE file_path IS NOT NULL) AS fallback_captures,
        COALESCE((SELECT SUM(bytes) FROM activity_snapshots), 0) AS storage_bytes
    `).get() as { sessions: number; events: number; fallback_captures: number; storage_bytes: number };
    const rows = database.prepare(`
      SELECT s.id, s.started_at, s.ended_at, s.event_count,
        s.analysis_title, s.analysis_description, s.analysis_status, s.analysis_error,
        COUNT(DISTINCT snap.id) AS snapshot_count,
        s.app_names AS applications
      FROM (
        SELECT id, started_at, ended_at, event_count, analysis_title, analysis_description, analysis_status, analysis_error, app_names
        FROM activity_sessions
        ORDER BY started_at DESC
        LIMIT ?
      ) s
      LEFT JOIN activity_snapshots snap ON snap.session_id = s.id
      GROUP BY s.id
      ORDER BY s.started_at DESC
    `).all(limit) as Array<Record<string, unknown>>;
    const analysisCounts = database.prepare(`
      SELECT SUM(analysis_status = 'pending') AS pending, SUM(analysis_status = 'failed') AS failed
      FROM activity_sessions WHERE ended_at IS NOT NULL
    `).get() as { pending: number | null; failed: number | null };
    const latestFailure = database.prepare(`
      SELECT analysis_model, analysis_error FROM activity_sessions
      WHERE ended_at IS NOT NULL AND analysis_status = 'failed'
      ORDER BY analyzed_at DESC, started_at DESC, id DESC LIMIT 1
    `).get() as { analysis_model: string | null; analysis_error: string | null } | undefined;
    return {
      sessions: Number(counts.sessions),
      events: Number(counts.events),
      fallbackCaptures: Number(counts.fallback_captures),
      storageBytes: Number(counts.storage_bytes),
      analysis: {
        pending: Number(analysisCounts.pending ?? 0),
        failed: Number(analysisCounts.failed ?? 0),
        latestFailure: latestFailure ? {
          model: redactActivityText(latestFailure.analysis_model ?? undefined),
          error: redactActivityText(latestFailure.analysis_error ?? undefined)?.slice(0, 500)
        } : undefined
      },
      recentSessions: rows.map((row) => ({
        id: String(row.id),
        startedAt: activityTimestampString(row.started_at),
        endedAt: row.ended_at === null ? undefined : activityTimestampString(row.ended_at),
        snapshotCount: Number(row.snapshot_count),
        eventCount: Number(row.event_count),
        applications: parseJsonArray<string>(row.applications),
        analysisTitle: row.analysis_title === null ? undefined : String(row.analysis_title),
        analysisDescription: row.analysis_description === null ? undefined : String(row.analysis_description),
        analysisStatus: nullableString(row.analysis_status),
        analysisError: redactActivityText(nullableString(row.analysis_error))?.slice(0, 500)
      }))
    };
  }

  search(query: string, limit = 20): ActivitySearchResult[] {
    const normalized = query.trim();
    if (!normalized) return [];
    const rows = this.requireDatabase().prepare(`
      SELECT * FROM activity_ocr_frames
      WHERE text LIKE ? ESCAPE '\\'
      ORDER BY created_at DESC, id DESC LIMIT ?
    `).all(`%${normalized.replace(/[\\%_]/gu, "\\$&")}%`, Math.max(1, Math.min(500, limit))) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id), sessionId: String(row.session_id), snapshotId: String(row.snapshot_id), createdAt: Number(row.created_at),
      occurredAt: String(row.occurred_at), source: "screenshot_fallback", eventType: "screenshot_ocr",
      application: nullableString(row.application), windowTitle: nullableString(row.window_title),
      summary: String(row.text), ocrText: String(row.text)
    }));
  }

  listSessionsPendingAnalysis(limit = 10): ActivityPendingAnalysisSession[] {
    const rows = this.requireDatabase().prepare(`
      SELECT s.id, s.started_at, s.ended_at, s.event_count,
        COALESCE(s.duration_ms, MAX(0, s.ended_at - s.started_at)) AS duration_ms,
        s.snapshot_count, s.app_names
      FROM activity_sessions s
      WHERE s.ended_at IS NOT NULL AND s.analysis_status = 'pending'
      ORDER BY s.started_at DESC, s.id DESC
      LIMIT ?
    `).all(limit) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      startedAt: activityTimestampString(row.started_at),
      endedAt: activityTimestampString(row.ended_at),
      eventCount: Number(row.event_count),
      durationMs: Number(row.duration_ms),
      snapshotCount: Number(row.snapshot_count),
      appNames: parseJsonArray<string>(row.app_names)
    }));
  }

  listSessionsPendingAnalysisForDateRange(
    startIso: string,
    endIso: string,
    limit = 200
  ): ActivityPendingAnalysisSession[] {
    const startAt = activityEpochMilliseconds(startIso);
    const endAt = activityEpochMilliseconds(endIso);
    const rows = this.requireDatabase().prepare(`
      SELECT s.id, s.started_at, s.ended_at, s.event_count,
        COALESCE(s.duration_ms, MAX(0, s.ended_at - s.started_at)) AS duration_ms,
        s.snapshot_count, s.app_names
      FROM activity_sessions s
      WHERE s.ended_at IS NOT NULL
        AND s.analysis_status = 'pending'
        AND s.started_at >= ?
        AND s.started_at < ?
      ORDER BY s.ended_at ASC, s.id ASC
      LIMIT ?
    `).all(startAt, endAt, limit) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      startedAt: activityTimestampString(row.started_at),
      endedAt: activityTimestampString(row.ended_at),
      eventCount: Number(row.event_count),
      durationMs: Number(row.duration_ms),
      snapshotCount: Number(row.snapshot_count),
      appNames: parseJsonArray<string>(row.app_names)
    }));
  }

  mergePendingAdjacent(mergeGapMs = 300_000): number {
    const database = this.requireDatabase();
    const rows = database.prepare(`
      SELECT id, started_at, ended_at, app_names
      FROM activity_sessions
      WHERE ended_at IS NOT NULL AND analysis_status = 'pending'
      ORDER BY started_at DESC, id DESC
      LIMIT 200
    `).all() as Array<Record<string, unknown>>;
    const sessions = rows.reverse().map((row) => ({
      id: String(row.id),
      startedAt: activityTimestampString(row.started_at),
      endedAt: activityTimestampString(row.ended_at),
      appNames: new Set(parseJsonArray<string>(row.app_names))
    }));
    let mergedCount = 0;

    database.exec("BEGIN IMMEDIATE;");
    try {
      for (let index = 0; index + 1 < sessions.length;) {
        const left = sessions[index]!;
        const right = sessions[index + 1]!;
        const leftEndedAt = Date.parse(left.endedAt);
        const rightStartedAt = Date.parse(right.startedAt);
        const gapMs = rightStartedAt - leftEndedAt;
        const appsOverlap = left.appNames.size === 0
          || right.appNames.size === 0
          || [...left.appNames].some((app) => right.appNames.has(app));
        if (!Number.isFinite(gapMs) || gapMs < 0 || gapMs > mergeGapMs || !appsOverlap) {
          index += 1;
          continue;
        }

        database.prepare("UPDATE activity_events SET session_id = ? WHERE session_id = ?")
          .run(left.id, right.id);
        database.prepare("UPDATE activity_snapshots SET session_id = ? WHERE session_id = ?")
          .run(left.id, right.id);
        database.prepare("UPDATE activity_ocr_frames SET session_id = ? WHERE session_id = ?")
          .run(left.id, right.id);
        const appNames = new Set([...left.appNames, ...right.appNames]);
        const aggregate = database.prepare(`
          SELECT
            COALESCE(SUM(CASE WHEN source <> 'screenshot_fallback' THEN 1 ELSE 0 END), 0) AS event_count,
            (SELECT COALESCE(SUM(snapshot_count), 0) FROM activity_sessions WHERE id IN (?, ?)) AS snapshot_count,
            COALESCE((SELECT SUM(bytes) FROM activity_snapshots WHERE session_id = ?), 0) AS total_bytes
          FROM ${activityEventProjection}
          WHERE session_id = ?
        `).get(left.id, right.id, left.id, left.id) as Record<string, unknown>;
        const updatedAt = Date.now();
        database.prepare(`
          UPDATE activity_sessions
          SET ended_at = ?,
              duration_ms = MAX(0, ? - started_at),
              event_count = ?,
              snapshot_count = ?,
              total_bytes = ?,
              app_names = ?,
              updated_at = ?
          WHERE id = ?
        `).run(
          activityEpochMilliseconds(right.endedAt),
          activityEpochMilliseconds(right.endedAt),
          Number(aggregate.event_count),
          Number(aggregate.snapshot_count),
          Number(aggregate.total_bytes),
          JSON.stringify([...appNames]),
          updatedAt,
          left.id
        );
        this.resetSessionAnalysis(database, left.id);
        database.prepare("DELETE FROM activity_sessions WHERE id = ?").run(right.id);
        left.endedAt = right.endedAt;
        for (const app of right.appNames) left.appNames.add(app);
        sessions.splice(index + 1, 1);
        mergedCount += 1;
      }
      database.exec("COMMIT;");
    } catch (error) {
      database.exec("ROLLBACK;");
      throw error;
    }
    return mergedCount;
  }

  clearRevision(): string {
    return (this.requireDatabase().prepare("SELECT revision FROM activity_generation WHERE id = 1").get() as { revision: string }).revision;
  }

  activityRevision(): string {
    const row = this.requireDatabase().prepare("SELECT revision, data_revision FROM activity_generation WHERE id = 1").get() as { revision: string; data_revision: number };
    return `${row.revision}:${row.data_revision}`;
  }

  getEndedSession(sessionId: string): ActivityPendingAnalysisSession | undefined {
    const row = this.requireDatabase().prepare(`
      SELECT s.id, s.started_at, s.ended_at, s.event_count,
        COALESCE(s.duration_ms, MAX(0, s.ended_at - s.started_at)) AS duration_ms,
        s.snapshot_count, s.app_names
      FROM activity_sessions s
      WHERE s.id = ? AND s.ended_at IS NOT NULL
    `).get(sessionId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      id: String(row.id),
      startedAt: activityTimestampString(row.started_at),
      endedAt: activityTimestampString(row.ended_at),
      eventCount: Number(row.event_count),
      durationMs: Number(row.duration_ms),
      snapshotCount: Number(row.snapshot_count),
      appNames: parseJsonArray<string>(row.app_names)
    };
  }

  listSessionEventSummaries(sessionId: string): ActivityEventSummary[] {
    const database = this.requireDatabase();
    const eventRows = database.prepare(`
      SELECT id, occurred_at, summary, application, window_title, event_type, ocr_text, url
      FROM ${activityEventProjection}
      WHERE session_id = ? AND source <> 'screenshot_fallback'
      ORDER BY occurred_at ASC, id ASC
    `).all(sessionId) as Array<Record<string, unknown>>;
    const ocrRows = database.prepare(`
      SELECT id, occurred_at, application, window_title, text
      FROM activity_ocr_frames
      WHERE session_id = ?
      ORDER BY occurred_at ASC, id ASC
    `).all(sessionId) as Array<Record<string, unknown>>;
    const events = eventRows.map((row) => ({
      id: String(row.id),
      occurredAt: String(row.occurred_at),
      summary: String(row.summary),
      application: nullableString(row.application),
      windowTitle: nullableString(row.window_title),
      eventType: nullableString(row.event_type),
      ocrText: nullableString(row.ocr_text),
      url: nullableString(row.url)
    }));
    const ocr = ocrRows.map((row) => ({
      id: String(row.id),
      occurredAt: String(row.occurred_at),
      summary: "屏幕文字识别",
      application: nullableString(row.application),
      windowTitle: nullableString(row.window_title),
      eventType: "screenshot_ocr",
      ocrText: String(row.text),
      url: undefined
    }));
    return [...events, ...ocr]
      .sort((left, right) => left.occurredAt.localeCompare(right.occurredAt) || left.id.localeCompare(right.id))
      .map(({ id: _id, ...event }) => event);
  }

  listSessionAnalysisOcrTexts(sessionId: string, limit = 400): string[] {
    const rows = this.requireDatabase().prepare(`
      SELECT text FROM activity_ocr_frames
      WHERE session_id = ?
      ORDER BY created_at ASC, id ASC
      LIMIT ?
    `).all(sessionId, limit) as Array<{ text: string }>;
    return rows.map((row) => row.text);
  }

  listSessionOcrExcerpts(sessionId: string, limit = 2): string[] {
    const rows = this.requireDatabase().prepare(`
      SELECT text FROM activity_ocr_frames
      WHERE session_id = ?
      ORDER BY created_at ASC, id ASC
      LIMIT ?
    `).all(sessionId, Math.max(0, Math.min(10, Math.trunc(limit)))) as Array<{ text: string }>;
    return rows.map((row) => row.text);
  }

  getSessionDetail(sessionId: string, limit = 200): ActivitySessionDetail | undefined {
    const record = this.getSessionRecord(sessionId);
    if (!record) return undefined;
    const database = this.requireDatabase();
    const eventRows = database.prepare(`
      SELECT e.id, e.session_id, e.occurred_at, e.source, e.event_type,
        e.application, e.window_title, e.summary,
        e.ocr_text, e.url, e.fallback_reason, e.mouse_button, e.key_code, e.key_modifiers,
        e.mouse_x, e.mouse_y, e.input_event_count, e.input_event_first_at
      FROM ${activityEventProjection} e
      WHERE e.session_id = ? AND e.source <> 'screenshot_fallback'
      ORDER BY e.occurred_at ASC, e.id ASC
      LIMIT ?
    `).all(sessionId, limit) as Array<Record<string, unknown>>;
    const snapshotRows = database.prepare(`
      SELECT id, session_id, captured_at, file_path, directory, bytes, width, height,
        trigger, content_hash, histogram_change, pixel_diff, storage_tier
      FROM activity_snapshots
      WHERE session_id = ?
      ORDER BY captured_at ASC, id ASC
      LIMIT ?
    `).all(sessionId, limit) as Array<Record<string, unknown>>;
    return {
      ...record,
      events: eventRows.map((row) => ({
        id: String(row.id),
        sessionId: String(row.session_id),
        occurredAt: String(row.occurred_at),
        source: row.source === "screenshot_fallback" ? "screenshot_fallback" : "event",
        eventType: String(row.event_type),
        application: nullableString(row.application),
        windowTitle: nullableString(row.window_title),
        summary: String(row.summary),
        ocrText: nullableString(row.ocr_text),
        url: nullableString(row.url),
        fallbackReason: nullableString(row.fallback_reason),
        mouseButton: nullableString(row.mouse_button),
        keyCode: nullableInteger(row.key_code),
        keyModifiers: nullableInteger(row.key_modifiers),
        mouseX: nullableNumber(row.mouse_x),
        mouseY: nullableNumber(row.mouse_y),
        inputEventCount: Number(row.input_event_count),
        inputEventFirstAt: nullableString(row.input_event_first_at),
        snapshotId: nullableString(row.snapshot_id)
      })),
      snapshots: snapshotRows.map((row) => ({
        id: String(row.id),
        sessionId: String(row.session_id),
        capturedAt: String(row.captured_at),
        filePath: this.snapshotFile(row),
        bytes: Number(row.bytes),
        width: nullableInteger(row.width),
        height: nullableInteger(row.height),
        trigger: nullableString(row.trigger),
        contentHash: nullableString(row.content_hash),
        histogram: row.histogram === null ? undefined : parseJsonArray<number>(row.histogram),
        histogramChange: nullableNumber(row.histogram_change),
        pixelDiff: nullableNumber(row.pixel_diff),
        storageTier: parseSnapshotStorageTier(row.storage_tier)
      })),
      analysis: this.getAnalysis(sessionId)
    };
  }

  getSummary(kind: "daily", dateKey: string): ActivitySummaryRecord | undefined;
  getSummary(kind: "weekly", dateKey: string): ActivityWeeklySummaryRecord | undefined;
  getSummary(kind: ActivitySummaryKind, dateKey: string): ActivityAnySummaryRecord | undefined;
  getSummary(kind: ActivitySummaryKind, dateKey: string): ActivityAnySummaryRecord | undefined {
    const row = this.requireDatabase().prepare(`
      SELECT kind, date_key, summary, stats, stats_json, model, is_partial, created_at, generated_at
      FROM activity_summaries
      WHERE kind = ? AND date_key = ?
    `).get(kind, dateKey) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return this.summaryFromRow(row, kind, dateKey);
  }

  private summaryFromRow(row: Record<string, unknown>, kind: ActivitySummaryKind, dateKey: string): ActivityAnySummaryRecord | undefined {
    if (kind === "weekly") {
      const stats = parseWeeklySummaryStats(row.stats ?? row.stats_json, dateKey);
      if (!stats) return undefined;
      return {
        kind: "weekly",
        dateKey: String(row.date_key),
        summary: String(row.summary) || null,
        model: nullableString(row.model),
        stats,
        isPartial: Number(row.is_partial) === 1,
        generatedAt: nullableString(row.generated_at) ?? new Date(Number(row.created_at)).toISOString()
      };
    }
    return {
      kind: "daily",
      dateKey: String(row.date_key),
      summary: String(row.summary),
      model: nullableString(row.model),
      stats: parseSummaryStats(row.stats ?? row.stats_json, String(row.date_key)),
      isPartial: Number(row.is_partial) === 1,
      generatedAt: nullableString(row.generated_at) ?? new Date(Number(row.created_at)).toISOString()
    };
  }

  getHttpSummary(kind: ActivitySummaryKind, dateKey: string): {
    id: string;
    kind: ActivitySummaryKind;
    dateKey: string;
    summary: string | null;
    stats: ActivitySummaryStats | ActivityWeeklySummaryStats;
    model: string | null;
    isPartial: boolean;
    createdAt: number;
    updatedAt: number;
  } | undefined {
    const row = this.requireDatabase().prepare(`
      SELECT id, kind, date_key, summary, stats, stats_json, model, is_partial, created_at, updated_at, generated_at
      FROM activity_summaries WHERE kind = ? AND date_key = ?
    `).get(kind, dateKey) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    const summary = this.summaryFromRow(row, kind, dateKey);
    if (!summary) return undefined;
    const stats = { ...summary.stats };
    if (summary.kind === "daily") {
      delete (stats as ActivitySummaryStats).report;
      delete (stats as ActivitySummaryStats).reportGeneratedAt;
      delete (stats as ActivitySummaryStats).reportStats;
      delete (stats as ActivitySummaryStats).reportState;
    }
    return {
      id: String(row.id), kind: summary.kind, dateKey: summary.dateKey,
      summary: summary.summary, stats, model: summary.model ?? null,
      isPartial: summary.isPartial,
      createdAt: Number(row.created_at), updatedAt: Number(row.updated_at)
    };
  }

  writeDailyReportCache(
    dateKey: string,
    report: ActivityReportCache,
    createSummary: () => ActivitySummaryRecord,
    expectedGeneration: string | undefined
  ): boolean {
    const database = this.requireDatabase();
    database.exec("BEGIN IMMEDIATE;");
    try {
      const previous = this.getSummary("daily", dateKey);
      if (expectedGeneration !== undefined && previous?.stats.reportState?.generation !== expectedGeneration) {
        database.exec("ROLLBACK;");
        return false;
      }
      const base = previous ?? createSummary();
      this.upsertSummary({ ...base, stats: { ...base.stats, ...report } });
      database.exec("COMMIT;");
      return true;
    } catch (error) {
      database.exec("ROLLBACK;");
      throw error;
    }
  }

  readSummaryWriteSnapshot(kind: ActivitySummaryKind, dateKey: string): ActivitySummaryWriteSnapshot {
    const row = this.requireDatabase().prepare(
      "SELECT * FROM activity_summaries WHERE kind = ? AND date_key = ?"
    ).get(kind, dateKey);
    return { kind, dateKey, state: row === undefined ? undefined : JSON.stringify(row) };
  }

  commitSummaryIfCurrent(snapshot: ActivitySummaryWriteSnapshot, summary: ActivityAnySummaryRecord): boolean {
    if (snapshot.kind !== summary.kind || snapshot.dateKey !== summary.dateKey) {
      throw new Error("Activity summary does not match its snapshot.");
    }
    const database = this.requireDatabase();
    database.exec("BEGIN IMMEDIATE;");
    try {
      const current = this.readSummaryWriteSnapshot(snapshot.kind, snapshot.dateKey);
      if (current.state !== snapshot.state) {
        database.exec("ROLLBACK;");
        return false;
      }
      this.upsertSummary(summary);
      database.exec("COMMIT;");
      return true;
    } catch (error) {
      database.exec("ROLLBACK;");
      throw error;
    }
  }

  upsertSummary(summary: ActivityAnySummaryRecord): void {
    const id = randomUUID();
    const now = Date.now();
    this.requireDatabase().prepare(`
      INSERT INTO activity_summaries (
        id, kind, date_key, summary, stats, stats_json, model, is_partial, created_at, updated_at, generated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(kind, date_key) DO UPDATE SET
        summary = excluded.summary,
        stats = excluded.stats,
        stats_json = excluded.stats_json,
        model = excluded.model,
        is_partial = excluded.is_partial,
        updated_at = excluded.updated_at,
        generated_at = excluded.generated_at
    `).run(
      id,
      summary.kind,
      summary.dateKey,
      summary.summary ?? "",
      JSON.stringify(summary.stats),
      JSON.stringify(summary.stats),
      summary.model ?? null,
      summary.isPartial ? 1 : 0,
      now,
      now,
      summary.generatedAt
    );
  }

  getActivitySummarySource(startIso: string, endIso: string, limit = 1000): ActivitySummarySource {
    const database = this.requireDatabase();
    const startAt = activityEpochMilliseconds(startIso);
    const endAt = activityEpochMilliseconds(endIso);
    const sessionRows = database.prepare(`
      SELECT id, started_at, ended_at, app_names, snapshot_count
      FROM activity_sessions
      WHERE started_at >= ? AND started_at < ?
      ORDER BY started_at DESC, id ASC
      LIMIT ?
    `).all(startAt, endAt, limit) as Array<Record<string, unknown>>;
    const sessions = sessionRows.map((row) => ({
      id: String(row.id),
      startedAt: activityTimestampString(row.started_at),
      endedAt: row.ended_at === null ? undefined : activityTimestampString(row.ended_at),
      snapshotCount: Number(row.snapshot_count ?? 0),
      ocrCharCount: 0,
      appNames: parseJsonArray<string>(row.app_names),
      initialClickApplication: undefined as string | undefined,
      applicationEvents: [] as Array<{ occurredAt: string; application?: string }>,
      analysis: undefined as ActivitySummarySource["sessions"][number]["analysis"]
    }));
    if (sessions.length === 0) return { sessions };
    const byId = new Map(sessions.map((session) => [session.id, session]));
    const sessionPlaceholders = sessions.map(() => "?").join(", ");
    const sessionIds = sessions.map((session) => session.id);
    const focusRows = database.prepare(`
      SELECT session_id, occurred_at, application
      FROM ${activityEventProjection}
      WHERE event_type = 'app_focus' AND session_id IN (${sessionPlaceholders})
      ORDER BY occurred_at ASC, id ASC
    `).all(...sessionIds) as Array<Record<string, unknown>>;
    for (const row of focusRows) {
      const session = byId.get(String(row.session_id));
      if (!session) continue;
      session.applicationEvents.push({
        occurredAt: String(row.occurred_at),
        application: nullableString(row.application)
      });
    }
    const appRows = database.prepare(`
      SELECT session_id, occurred_at, event_type, application, fallback_reason
      FROM ${activityEventProjection}
      WHERE application IS NOT NULL AND application <> '' AND session_id IN (${sessionPlaceholders})
      ORDER BY occurred_at ASC, id ASC
    `).all(...sessionIds) as Array<Record<string, unknown>>;
    const initialClickApps = new Map<string, Set<string>>();
    for (const row of appRows) {
      const session = byId.get(String(row.session_id));
      const application = nullableString(row.application)?.trim();
      if (!session || !application) continue;
      if (row.event_type === "click" && String(row.occurred_at) === session.startedAt
        && row.fallback_reason !== "sensitive_app") {
        const apps = initialClickApps.get(session.id) ?? new Set<string>();
        apps.add(application);
        initialClickApps.set(session.id, apps);
      }
      if (!session.appNames.includes(application)) session.appNames.push(application);
    }
    for (const session of sessions) {
      const apps = initialClickApps.get(session.id);
      if (apps?.size === 1) session.initialClickApplication = [...apps][0];
    }
    const ocrRows = database.prepare(`
      SELECT session_id, text
      FROM (
        SELECT session_id, text,
          ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY created_at ASC, id ASC) AS frame_number
        FROM activity_ocr_frames
        WHERE session_id IN (${sessionPlaceholders})
      )
      WHERE frame_number <= 500
    `).all(...sessionIds) as Array<Record<string, unknown>>;
    for (const row of ocrRows) {
      const session = byId.get(String(row.session_id));
      if (session) session.ocrCharCount += String(row.text ?? "").length;
    }
    const analysisRows = database.prepare(`
      SELECT * FROM activity_sessions
      WHERE id IN (${sessionPlaceholders})
      ORDER BY started_at ASC, id ASC
    `).all(...sessionIds) as Array<Record<string, unknown>>;
    for (const row of analysisRows) {
      const session = byId.get(String(row.id));
      if (session && row.input_hash !== null) {
        session.analysis = parseAnalysisRow(row);
      }
    }
    return { sessions };
  }

  getSnapshotPath(snapshotId: ActivityRecordId): string | undefined {
    const row = this.requireDatabase().prepare("SELECT file_path, directory FROM activity_snapshots WHERE id = ?").get(snapshotId);
    return row && this.snapshotFile(row);
  }

  /** 判断一个已解析真实路径的文件是不是记录里的截图。 */
  async ownsSnapshotFile(file: string): Promise<boolean> {
    const database = this.requireDatabase();
    const roots = database.prepare("SELECT DISTINCT directory FROM activity_snapshots WHERE file_path IS NOT NULL").all()
      .map(({ directory }) => ({ directory: directory!, root: this.snapshotRoot(directory) }));
    for (const { directory, root } of roots) {
      const canonical = await realpath(root).catch(() => undefined);
      if (canonical !== undefined
        && database.prepare("SELECT 1 FROM activity_snapshots WHERE directory IS ? AND file_path = ?").get(directory, path.relative(canonical, file))) return true;
    }
    return false;
  }

  /** 截图所在的目录随记录保存，改过设置后旧截图仍能查看和清理。空字符串是数据目录里的默认位置，会随数据目录搬动。 */
  private snapshotRoot(directory: unknown): string {
    const root = this.requireRoot();
    // 同时开着的旧版本不写目录，它用的是当前设置。
    if (typeof directory !== "string") return root;
    return directory === "" ? this.defaultRoot ?? root : directory;
  }

  private snapshotFile(row: Record<string, unknown>): string | undefined {
    const relativePath = nullableString(row.file_path);
    return relativePath ? safeStoredSnapshotPath(this.snapshotRoot(row.directory), relativePath) : undefined;
  }

  updateSnapshotOcr(snapshotId: ActivityRecordId, rawOcrText: string | undefined): void {
    const database = this.requireDatabase();
    const row = database.prepare("SELECT session_id, captured_at, app_name, window_title FROM activity_snapshots WHERE id = ?").get(snapshotId) as Record<string, unknown> | undefined;
    if (!row) return;
    const application = nullableString(row.app_name);
    const windowTitle = nullableString(row.window_title);
    const ocrText = redactActivityOcrText(rawOcrText);
    const sessionId = String(row.session_id);
    const occurredAt = String(row.captured_at);

    database.exec("BEGIN IMMEDIATE;");
    try {
      database.prepare("DELETE FROM activity_ocr_frames WHERE snapshot_id = ?").run(snapshotId);
      if (ocrText) {
        database.prepare(`
          INSERT INTO activity_ocr_frames (
            id, session_id, snapshot_id, timestamp, occurred_at, text, application, window_title,
            char_count, token_count, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          randomUUID(),
          sessionId,
          snapshotId,
          activityEpochMilliseconds(occurredAt),
          occurredAt,
          ocrText,
          application ?? null,
          windowTitle ?? null,
          ocrText.length,
          Math.ceil(ocrText.length / 4),
          Date.now()
        );
      }
      database.prepare(`
        UPDATE activity_sessions
        SET updated_at = ?
        WHERE id = ?
      `).run(Date.now(), sessionId);
      this.resetSessionAnalysis(database, sessionId);
      database.exec("COMMIT;");
    } catch (error) {
      database.exec("ROLLBACK;");
      throw error;
    }
  }

  updateSnapshotOcrByCaptureId(captureId: string, rawOcrText: string | undefined): boolean {
    const normalized = normalizeShortText(captureId);
    if (!normalized) return false;
    const row = this.requireDatabase().prepare("SELECT id FROM activity_snapshots WHERE capture_id = ?").get(normalized) as { id: unknown } | undefined;
    if (row?.id === undefined || row.id === null) return false;
    this.updateSnapshotOcr(String(row.id), rawOcrText);
    return true;
  }

  listRecentOcrFrames(sinceIso: string, limit = 400): ActivityOcrFrame[] {
    const rows = this.requireDatabase().prepare(`
      SELECT id, session_id, snapshot_id, occurred_at, text, application, window_title
      FROM activity_ocr_frames
      WHERE occurred_at >= ?
      ORDER BY occurred_at DESC, id DESC
      LIMIT ?
    `).all(sinceIso, limit) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      sessionId: String(row.session_id),
      snapshotId: String(row.snapshot_id),
      occurredAt: String(row.occurred_at),
      text: String(row.text),
      application: nullableString(row.application),
      windowTitle: nullableString(row.window_title)
    }));
  }

  listOcrEmbeddingSources(fingerprint: string, limit = 400): ActivityOcrEmbeddingSource[] {
    const rows = this.requireDatabase().prepare(`
      SELECT id, session_id, text FROM activity_ocr_frames
      WHERE text <> '' AND (embedding IS NULL OR model_fingerprint IS NULL OR model_fingerprint <> ?)
      ORDER BY created_at ASC, rowid ASC LIMIT ?
    `).all(fingerprint, limit) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id), sessionId: String(row.session_id), text: String(row.text)
    }));
  }

  upsertOcrEmbedding(
    frameId: ActivityRecordId,
    fingerprint: string,
    embedding: Float32Array,
    embeddedAt: string,
    modelId = "multilingual-e5-small"
  ): boolean {
    const result = this.requireDatabase().prepare(`
      UPDATE activity_ocr_frames
      SET model_fingerprint = ?, embedding = ?, embedded_at = ?, embedding_model = ?, embedding_dim = ?,
          char_count = CASE WHEN char_count = 0 THEN length(text) ELSE char_count END,
          token_count = CASE WHEN token_count = 0 THEN CAST((length(text) + 3) / 4 AS INTEGER) ELSE token_count END
      WHERE id = ?
    `).run(
      fingerprint,
      Buffer.from(embedding.buffer, embedding.byteOffset, embedding.byteLength),
      embeddedAt,
      modelId,
      embedding.length,
      frameId
    );
    return result.changes > 0;
  }

  listOcrEmbeddingRows(fingerprint: string, limit = 2_000): ActivityOcrEmbeddingRow[] {
    const rows = this.requireDatabase().prepare(`
      SELECT f.id, f.snapshot_id, f.session_id, f.occurred_at, f.created_at, f.text, f.application, f.window_title,
        s.started_at AS session_started_at, f.embedding
      FROM activity_ocr_frames f
      JOIN activity_sessions s ON s.id = f.session_id
      WHERE f.model_fingerprint = ? AND f.embedding IS NOT NULL
      ORDER BY f.created_at DESC, f.rowid DESC
      LIMIT ?
    `).all(fingerprint, limit) as Array<Record<string, unknown>>;
    return rows.map((row) => {
      const blob = row.embedding as Uint8Array | undefined;
      return {
        id: String(row.id),
        snapshotId: String(row.snapshot_id),
        sessionId: String(row.session_id),
        occurredAt: String(row.occurred_at),
        createdAt: Number(row.created_at),
        startedAt: activityTimestampString(row.session_started_at),
        text: String(row.text),
        application: nullableString(row.application),
        windowTitle: nullableString(row.window_title),
        embedding: blob === undefined
          ? new Float32Array(0)
          : new Float32Array(blob.buffer, blob.byteOffset, Math.floor(blob.byteLength / 4))
      };
    });
  }

  /** 只读排序需要的列。先按时间截断再排序，旧画面不会占掉名额。 */
  listOcrEmbeddingsForRanking(fingerprint: string, since: number, limit: number): Array<{ sessionId: string; embedding: Float32Array }> {
    const rows = this.requireDatabase().prepare(`
      SELECT session_id, embedding FROM activity_ocr_frames
      WHERE model_fingerprint = ? AND embedding IS NOT NULL AND created_at >= ?
      ORDER BY created_at DESC, rowid DESC LIMIT ?
    `).all(fingerprint, since, limit) as Array<{ session_id: string; embedding: Uint8Array }>;
    return rows.map(({ session_id: sessionId, embedding }) => ({
      sessionId,
      embedding: new Float32Array(embedding.buffer, embedding.byteOffset, Math.floor(embedding.byteLength / 4))
    }));
  }

  getAnalysis(sessionId: string): ActivitySessionAnalysis | undefined {
    const row = this.requireDatabase().prepare(
      "SELECT * FROM activity_sessions WHERE id = ? AND input_hash IS NOT NULL"
    ).get(sessionId) as Record<string, unknown> | undefined;
    return row ? parseAnalysisRow(row) : undefined;
  }

  readAnalysisSnapshot(sessionId: string): ActivitySessionAnalysisSnapshot | undefined {
    const database = this.requireDatabase();
    database.exec("BEGIN;");
    try {
      const snapshot = this.captureAnalysisSnapshot(sessionId);
      database.exec("COMMIT;");
      return snapshot;
    } catch (error) {
      database.exec("ROLLBACK;");
      throw error;
    }
  }

  commitAnalysisIfCurrent(snapshot: ActivitySessionAnalysisSnapshot, change: ActivityAnalysisChange): boolean {
    const database = this.requireDatabase();
    if ("analysis" in change && change.analysis.sessionId !== snapshot.session.id) {
      throw new Error("Activity analysis session does not match its snapshot.");
    }
    database.exec("BEGIN IMMEDIATE;");
    try {
      const current = this.captureAnalysisSnapshot(snapshot.session.id);
      if (!current || JSON.stringify(current) !== JSON.stringify(snapshot)) {
        database.exec("ROLLBACK;");
        return false;
      }
      if ("analysis" in change) this.recordAnalysis(change.analysis);
      else this.recordAnalysisStatus(snapshot.session.id, change.status, change.details);
      database.exec("COMMIT;");
      return true;
    } catch (error) {
      database.exec("ROLLBACK;");
      throw error;
    }
  }

  private captureAnalysisSnapshot(sessionId: string): ActivitySessionAnalysisSnapshot | undefined {
    const session = this.getEndedSession(sessionId);
    if (!session) return undefined;
    const row = this.requireDatabase().prepare(`
      SELECT analysis_status, analysis_title, analysis_description, analysis_model,
        analysis_error, analyzed_at, analysis_generated_at, input_hash
      FROM activity_sessions WHERE id = ?
    `).get(sessionId) as Record<string, unknown>;
    return {
      session,
      events: this.listSessionEventSummaries(sessionId),
      ocrTexts: this.listSessionAnalysisOcrTexts(sessionId),
      revision: this.clearRevision(),
      state: JSON.stringify(row),
      analysis: this.getAnalysis(sessionId)
    };
  }

  private resetSessionAnalysis(database: DatabaseSync, sessionId: string): void {
    database.prepare(`
      UPDATE activity_sessions SET
        analysis_status = 'pending', analysis_title = NULL, analysis_description = NULL,
        analysis_model = NULL, analysis_error = NULL, analyzed_at = NULL,
        analysis_generated_at = NULL, project = NULL, summary = NULL,
        topics = '[]', topics_json = '[]', prs_json = '[]', issues_json = '[]',
        people_json = '[]', versions_json = '[]', decisions_json = '[]',
        entities = '{}', entities_json = '[]', highlights = '[]', highlights_json = '[]',
        worth_memory = 0, worth_knowledge = 0, is_meeting = 0,
        analysis_storage_tier = 'standard', commits_json = '[]', identifiers_json = '[]',
        repos_json = '[]', events_json = '[]', urls_json = '[]', entity_details_json = '{}',
        confidence = 0, source_event_count = 0, input_hash = NULL
      WHERE id = ?
    `).run(sessionId);
  }

  retryFailedAnalysis(): number {
    const database = this.requireDatabase();
    database.exec("BEGIN IMMEDIATE");
    try {
      const rows = database.prepare(`
        SELECT id FROM activity_sessions WHERE ended_at IS NOT NULL AND analysis_status = 'failed'
      `).all() as Array<{ id: string }>;
      for (const { id } of rows) {
        this.recordAnalysisStatus(id, "pending");
        this.clearAnalysisRetry(id);
      }
      database.exec("COMMIT");
      return rows.length;
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }

  /** 到了重试时间的失败会话，失败次数用完的不再自动重试。 */
  listRetryableFailedSessions(at: number, maxAttempts: number, limit: number): string[] {
    const rows = this.requireDatabase().prepare(`
      SELECT id FROM activity_sessions
      WHERE ended_at IS NOT NULL AND analysis_status = 'failed' AND analysis_attempts < ?
        AND (analysis_retry_at IS NULL OR analysis_retry_at <= ?)
      ORDER BY COALESCE(analysis_retry_at, 0) ASC, started_at DESC LIMIT ?
    `).all(maxAttempts, at, limit) as Array<{ id: string }>;
    return rows.map(({ id }) => id);
  }

  recordAnalysisFailure(sessionId: string, backoff: (attempts: number) => number, at: number): void {
    const database = this.requireDatabase();
    const row = database.prepare("SELECT analysis_attempts FROM activity_sessions WHERE id = ?").get(sessionId) as { analysis_attempts: number } | undefined;
    if (!row) return;
    const attempts = row.analysis_attempts + 1;
    database.prepare("UPDATE activity_sessions SET analysis_attempts = ?, analysis_retry_at = ? WHERE id = ?").run(attempts, at + backoff(attempts), sessionId);
  }

  clearAnalysisRetry(sessionId: string): void {
    this.requireDatabase().prepare("UPDATE activity_sessions SET analysis_attempts = 0, analysis_retry_at = NULL WHERE id = ?").run(sessionId);
  }

  recordAnalysisStatus(
    sessionId: string,
    status: "pending" | "skipped" | "failed",
    details: { model?: string; error?: string; analyzedAt?: string; title?: string | null; description?: string | null } = {}
  ): void {
    const database = this.requireDatabase();
    this.resetSessionAnalysis(database, sessionId);
    const analyzedAt = details.analyzedAt === undefined ? null : Date.parse(details.analyzedAt);
    database.prepare(`
      UPDATE activity_sessions
      SET analysis_status = ?,
          analysis_title = ?,
          analysis_description = ?,
          analysis_model = COALESCE(?, analysis_model),
          analysis_error = ?,
          analyzed_at = ?,
          updated_at = ?
      WHERE id = ?
    `).run(
      status,
      details.title ?? null,
      details.description ?? null,
      details.model ?? null,
      details.error ?? null,
      analyzedAt !== null && Number.isFinite(analyzedAt) ? analyzedAt : null,
      Date.now(),
      sessionId
    );
  }

  recordAnalysis(analysis: ActivitySessionAnalysis): void {
    const database = this.requireDatabase();
    const analysisStatus = analysis.analysisStatus ?? "analyzed";
    database.prepare(`
      UPDATE activity_sessions SET
        analysis_status = :status,
        analysis_title = :title,
        analysis_description = :description,
        analysis_model = :model,
        analysis_error = NULL,
        analyzed_at = :analyzedAtEpoch,
        analysis_generated_at = :analyzedAt,
        project = :project,
        summary = :summary,
        topics = :topics,
        topics_json = :topics,
        prs_json = :prs,
        issues_json = :issues,
        people_json = :people,
        versions_json = :versions,
        decisions_json = :decisions,
        entities = :entitiesLegacy,
        entities_json = :entities,
        highlights = :highlights,
        highlights_json = :highlights,
        worth_memory = :worthMemory,
        worth_knowledge = :worthKnowledge,
        is_meeting = :isMeeting,
        analysis_storage_tier = :storageTier,
        commits_json = :commits,
        identifiers_json = :identifiers,
        repos_json = :repos,
        events_json = :events,
        urls_json = :urls,
        entity_details_json = :entityDetails,
        confidence = :confidence,
        source_event_count = :sourceEventCount,
        input_hash = :inputHash,
        updated_at = :updatedAt
      WHERE id = :sessionId
    `).run({
      status: analysisStatus,
      title: analysis.title ?? null,
      description: analysis.description ?? analysis.summary,
      model: analysis.analyzerModel,
      analyzedAtEpoch: Date.parse(analysis.analyzedAt),
      analyzedAt: analysis.analyzedAt,
      project: analysis.project ?? null,
      summary: analysis.summary,
      topics: JSON.stringify(analysis.topics),
      prs: JSON.stringify(analysis.prs),
      issues: JSON.stringify(analysis.issues),
      people: JSON.stringify(analysis.people),
      versions: JSON.stringify(analysis.versions),
      decisions: JSON.stringify(analysis.decisions),
      entities: JSON.stringify(analysis.entities),
      entitiesLegacy: JSON.stringify(analysis.entityDetails ?? analysis.entities),
      entityDetails: JSON.stringify(analysis.entityDetails ?? {}),
      highlights: JSON.stringify(analysis.highlights),
      worthMemory: analysis.worthMemory ? 1 : 0,
      worthKnowledge: analysis.worthKnowledge ? 1 : 0,
      isMeeting: analysis.isMeeting ? 1 : 0,
      storageTier: analysis.storageTier,
      commits: JSON.stringify(analysis.commits ?? []),
      identifiers: JSON.stringify(analysis.identifiers ?? []),
      repos: JSON.stringify(analysis.repos ?? []),
      events: JSON.stringify(analysis.events ?? []),
      urls: JSON.stringify(analysis.urls ?? []),
      confidence: analysis.confidence,
      sourceEventCount: analysis.sourceEventCount,
      inputHash: analysis.inputHash,
      updatedAt: Date.now(),
      sessionId: analysis.sessionId
    });
  }

  listAnalysisForDateRange(startIso: string, endIso: string): ActivityAnalysisReportRow[] {
    const startAt = activityEpochMilliseconds(startIso);
    const endAt = activityEpochMilliseconds(endIso);
    const rows = this.requireDatabase().prepare(`
      SELECT *, started_at AS session_started_at FROM activity_sessions
      WHERE input_hash IS NOT NULL AND started_at >= ? AND started_at < ?
      ORDER BY started_at ASC, id ASC
    `).all(startAt, endAt) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      ...parseAnalysisRow(row),
      sessionStartedAt: activityTimestampString(row.session_started_at)
    }));
  }

  listReportSourceForDateRange(startIso: string, endIso: string): ActivityReportSourceSession[] {
    const database = this.requireDatabase();
    const rows = database.prepare(`
      SELECT * FROM activity_sessions
      WHERE started_at >= ? AND started_at < ?
      ORDER BY started_at DESC, id ASC LIMIT 1000
    `).all(activityEpochMilliseconds(startIso), activityEpochMilliseconds(endIso)) as Array<Record<string, unknown>>;
    const sessions = rows.map((row): ActivityReportSourceSession => ({
      id: String(row.id),
      startedAt: activityTimestampString(row.started_at),
      endedAt: row.ended_at === null ? undefined : activityTimestampString(row.ended_at),
      durationMs: row.ended_at === null ? 0 : Math.max(0, Number(row.duration_ms ?? Number(row.ended_at) - Number(row.started_at))),
      appNames: parseJsonArray<string>(row.app_names),
      focusEvents: [],
      browserUrls: [],
      analysis: row.analysis_status === "analyzed" && nullableString(row.analysis_title)
        ? { ...parseAnalysisRow(row), sessionStartedAt: activityTimestampString(row.started_at) }
        : undefined
    }));
    if (sessions.length === 0) return sessions;
    const byId = new Map(sessions.map((session) => [session.id, session]));
    for (let offset = 0; offset < sessions.length; offset += 400) {
      const ids = sessions.slice(offset, offset + 400).map((session) => session.id);
      const placeholders = ids.map(() => "?").join(", ");
      const events = database.prepare(`
        SELECT session_id, occurred_at, event_type, application, url
        FROM (
          SELECT session_id, occurred_at, event_type, application, url,
            ROW_NUMBER() OVER (PARTITION BY session_id ORDER BY timestamp ASC, id ASC) AS event_number
          FROM ${activityEventProjection}
          WHERE session_id IN (${placeholders})
        )
        WHERE event_type = 'app_focus' OR (event_number <= 200 AND event_type = 'browser_visit')
        ORDER BY occurred_at ASC
      `).all(...ids) as Array<Record<string, unknown>>;
      for (const event of events) {
        const session = byId.get(String(event.session_id));
        if (!session) continue;
        if (event.event_type === "app_focus") {
          session.focusEvents.push({ at: String(event.occurred_at), app: nullableString(event.application) });
        } else if (session.analysis && session.browserUrls.length < 40) {
          const url = nullableString(event.url);
          if (url && !session.browserUrls.includes(url)) session.browserUrls.push(url);
        }
      }
    }
    return sessions;
  }

  listRecentSessionsWithAnalysis(sinceIso: string, limit = 20): ActivityRecentSessionRow[] {
    return this.listSessionsWithAnalysis({ sinceIso, limit });
  }

  listSessionsWithAnalysis(options: {
    sinceIso: string;
    untilIso?: string;
    analysisStatus?: string;
    startedAtOnly?: boolean;
    limit?: number;
    offset?: number;
  }): ActivityRecentSessionRow[] {
    const sinceAt = activityEpochMilliseconds(options.sinceIso);
    const untilAt = options.untilIso === undefined ? null : activityEpochMilliseconds(options.untilIso);
    const rows = this.requireDatabase().prepare(`
      SELECT * FROM activity_sessions
      WHERE (started_at >= ? OR (? = 0 AND ended_at IS NOT NULL AND ended_at >= ?))
        AND (? IS NULL OR started_at <= ?)
        AND (? IS NULL OR analysis_status = ?)
      ORDER BY started_at DESC, id ASC
      LIMIT ? OFFSET ?
    `).all(
      sinceAt, options.startedAtOnly ? 1 : 0, sinceAt, untilAt, untilAt,
      options.analysisStatus ?? null, options.analysisStatus ?? null,
      options.limit ?? 20, options.offset ?? 0
    ) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: String(row.id),
      startedAt: activityTimestampString(row.started_at),
      endedAt: row.ended_at === null ? undefined : activityTimestampString(row.ended_at),
      eventCount: Number(row.event_count),
      analysis: row.input_hash === null ? undefined : parseAnalysisRow(row)
    }));
  }

  getHttpSessionDetail(sessionId: string) {
    const database = this.requireDatabase();
    let row = database.prepare("SELECT * FROM activity_sessions WHERE id = ?").get(sessionId) as Record<string, unknown> | undefined;
    if (!row && sessionId.length >= 6) {
      const matches = database.prepare("SELECT * FROM activity_sessions WHERE substr(id, 1, ?) = ? LIMIT 2")
        .all(sessionId.length, sessionId) as Array<Record<string, unknown>>;
      if (matches.length === 1) row = matches[0];
    }
    if (!row) return undefined;
    sessionId = String(row.id);
    const events = database.prepare(`
      SELECT id, session_id, timestamp, kind, app_name, data, created_at
      FROM activity_events WHERE session_id = ? ORDER BY timestamp ASC, id ASC LIMIT 500
    `).all(sessionId) as Array<Record<string, unknown>>;
    const snapshots = database.prepare(`
      SELECT * FROM activity_snapshots WHERE session_id = ? ORDER BY captured_at ASC, id ASC LIMIT 500
    `).all(sessionId) as Array<Record<string, unknown>>;
    const ocr = database.prepare(`
      SELECT id, snapshot_id, text, char_count, created_at, embedding
      FROM activity_ocr_frames WHERE session_id = ? ORDER BY created_at ASC, id ASC LIMIT 500
    `).all(sessionId) as Array<Record<string, unknown>>;
    return {
      session: parseHttpSessionRow(row),
      events: events.map((event) => ({
        id: String(event.id), sessionId: String(event.session_id), timestamp: Number(event.timestamp),
        kind: String(event.kind), appName: nullableString(event.app_name) ?? null,
        data: parseJsonObject<Record<string, unknown>>(event.data) ?? {}, createdAt: Number(event.created_at)
      })),
      snapshots: snapshots.map((snapshot) => ({
        id: String(snapshot.id), sessionId: String(snapshot.session_id), timestamp: Number(snapshot.timestamp ?? Date.parse(String(snapshot.captured_at))),
        filePath: this.snapshotFile(snapshot) ?? null,
        width: nullableInteger(snapshot.width) ?? 0, height: nullableInteger(snapshot.height) ?? 0,
        sizeBytes: Number(snapshot.bytes), trigger: nullableString(snapshot.trigger) ?? "heartbeat",
        appName: nullableString(snapshot.app_name) ?? null, windowTitle: nullableString(snapshot.window_title) ?? null,
        hashHex: nullableString(snapshot.content_hash) ?? null,
        histogram: snapshot.histogram === null ? null : parseJsonArray<number>(snapshot.histogram),
        diffPct: nullableNumber(snapshot.pixel_diff) ?? null,
        storageTier: parseSnapshotStorageTier(snapshot.storage_tier),
        createdAt: Number(snapshot.created_at ?? Date.parse(String(snapshot.captured_at)))
      })),
      ocr: ocr.map((frame) => ({
        id: String(frame.id), snapshotId: String(frame.snapshot_id), text: String(frame.text),
        charCount: Number(frame.char_count), createdAt: Number(frame.created_at), hasEmbedding: frame.embedding !== null
      }))
    };
  }

  listHttpSessions(options: {
    since?: number;
    until?: number;
    analysisStatus?: string;
    limit?: number;
    offset?: number;
  }): ActivityHttpSessionRecord[] {
    const rows = this.requireDatabase().prepare(`
      SELECT * FROM activity_sessions
      WHERE (? IS NULL OR started_at >= ?)
        AND (? IS NULL OR started_at < ?)
        AND (? IS NULL OR analysis_status = ?)
      ORDER BY started_at DESC, id ASC
      LIMIT ? OFFSET ?
    `).all(
      options.since ?? null, options.since ?? null,
      options.until ?? null, options.until ?? null,
      options.analysisStatus ?? null, options.analysisStatus ?? null,
      options.limit ?? 100, options.offset ?? 0
    ) as Array<Record<string, unknown>>;
    return rows.map(parseHttpSessionRow);
  }

  getLatestApplicationFocus(sessionId: string, untilIso: string): { occurredAt: string; application?: string; bundleId?: string } | undefined {
    const row = this.requireDatabase().prepare(`
      SELECT timestamp, app_name, data FROM activity_events
      WHERE session_id = ? AND kind = 'app_focus' AND timestamp <= ?
      ORDER BY timestamp DESC, id DESC LIMIT 1
    `).get(sessionId, activityEpochMilliseconds(untilIso)) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    const data = parseJsonObject<Record<string, unknown>>(row.data);
    return {
      occurredAt: activityTimestampString(row.timestamp),
      application: nullableString(row.app_name),
      bundleId: typeof data?.bundleId === "string" ? data.bundleId : undefined
    };
  }

  listOpenHttpSessions(limit = 1): ActivityHttpSessionRecord[] {
    const rows = this.requireDatabase().prepare(`
      SELECT * FROM activity_sessions
      WHERE ended_at IS NULL
      ORDER BY started_at DESC, id ASC
      LIMIT ?
    `).all(limit) as Array<Record<string, unknown>>;
    return rows.map(parseHttpSessionRow);
  }

  async deleteSession(sessionId: string): Promise<"deleted" | "not_found" | "active"> {
    const database = this.requireDatabase();
    return await this.withFileLock(async () => {
      database.exec("BEGIN IMMEDIATE;");
      let files: Array<string | undefined>;
      try {
        const session = database.prepare("SELECT ended_at FROM activity_sessions WHERE id = ?").get(sessionId) as { ended_at: number | null } | undefined;
        if (!session || session.ended_at === null) {
          database.exec("ROLLBACK;");
          return session ? "active" : "not_found";
        }
        files = database.prepare("SELECT file_path, directory FROM activity_snapshots WHERE session_id = ? AND file_path IS NOT NULL")
          .all(sessionId).map((row) => this.snapshotFile(row));
        database.prepare("UPDATE activity_generation SET revision = ? WHERE id = 1").run(randomUUID());
        database.exec("DELETE FROM activity_summaries;");
        database.prepare("DELETE FROM activity_sessions WHERE id = ?").run(sessionId);
        database.exec("COMMIT;");
      } catch (error) {
        database.exec("ROLLBACK;");
        throw error;
      }
      for (const file of files) if (file) await unlink(file).catch(() => undefined);
      return "deleted";
    });
  }

  getSessionRecord(sessionId: string): { id: string; startedAt: string; endedAt?: string; eventCount: number } | undefined {
    const row = this.requireDatabase().prepare(`
      SELECT id, started_at, ended_at, event_count
      FROM activity_sessions
      WHERE id = ?
    `).get(sessionId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    return {
      id: String(row.id),
      startedAt: activityTimestampString(row.started_at),
      endedAt: row.ended_at === null ? undefined : activityTimestampString(row.ended_at),
      eventCount: Number(row.event_count)
    };
  }

  listRecentProjects(sinceIso: string, limit = 20): string[] {
    const rows = this.requireDatabase().prepare(`
      SELECT project, COUNT(*) AS n
      FROM activity_sessions
      WHERE input_hash IS NOT NULL AND project IS NOT NULL AND project <> '' AND analysis_generated_at >= ?
      GROUP BY project
      ORDER BY n DESC, project ASC
      LIMIT ?
    `).all(sinceIso, limit) as Array<Record<string, unknown>>;
    return rows.map((row) => String(row.project));
  }

  async clear(): Promise<void> {
    const database = this.requireDatabase();
    const root = this.requireRoot();
    await this.withFileLock(async () => {
      database.exec("BEGIN IMMEDIATE;");
      let files: Array<{ directory: string; file?: string }>;
      try {
        database.prepare("UPDATE activity_generation SET revision = ? WHERE id = 1").run(randomUUID());
        files = database.prepare("SELECT file_path, directory FROM activity_snapshots WHERE file_path IS NOT NULL").all()
          .map((row) => ({ directory: this.snapshotRoot(row.directory), file: this.snapshotFile(row) }));
        database.exec("DELETE FROM activity_summaries; DELETE FROM activity_ocr_frames; DELETE FROM activity_snapshots; DELETE FROM activity_events; DELETE FROM activity_sessions;");
        database.exec("COMMIT;");
      } catch (error) {
        database.exec("ROLLBACK;");
        throw error;
      }
      const remaining = new Set<string>();
      for (const { directory, file } of files) {
        if (file) await unlinkIfPresent(file).catch(() => remaining.add(directory));
      }
      for (const directory of new Set([root, ...files.map((entry) => entry.directory)])) {
        if (await stat(directory).catch(() => undefined) === undefined) {
          remaining.add(directory);
          continue;
        }
        await removeSnapshotFiles(directory);
        await rm(path.join(directory, ".capture-tmp"), { recursive: true, force: true });
      }
      if (remaining.size) {
        throw new Error(`记录已清除，但以下文件夹里的截图没能删除（文件夹不在或没有权限），需要手动处理：${[...remaining].join("、")}`);
      }
    });
  }

  private findStoredEventByCaptureId(captureId: string): ActivityStoredEvent | undefined {
    const row = this.requireDatabase().prepare("SELECT * FROM activity_snapshots WHERE capture_id = ?").get(captureId);
    if (!row) return undefined;
    return { id: String(row.id), snapshotId: String(row.id), sessionId: String(row.session_id),
      occurredAt: String(row.captured_at), source: "screenshot_fallback", eventType: String(row.trigger),
      summary: "", snapshotPath: nullableString(row.file_path), inputEventCount: 0, captureId };
  }

  /** 清理当前目录里没有对应记录的截图，例如写入中途退出留下的文件。 */
  async reconcileSnapshotFiles(): Promise<void> {
    const database = this.requireDatabase();
    const root = this.requireRoot();
    await this.withFileLock(async () => {
      const rows = database.prepare("SELECT file_path, directory FROM activity_snapshots WHERE file_path IS NOT NULL").all();
      const rootStat = await stat(root, { bigint: true });
      // 同一个文件夹可能有不同写法（软链、大小写），按文件系统身份判断。
      const here = new Map<string, boolean>();
      for (const directory of new Set(rows.map((row) => this.snapshotRoot(row.directory)))) {
        const other = await stat(directory, { bigint: true }).catch(() => undefined);
        here.set(directory, other?.dev === rootStat.dev && other.ino === rootStat.ino);
      }
      await removeSnapshotFiles(root, new Set(rows.filter((row) => here.get(this.snapshotRoot(row.directory)))
        .map((row) => path.normalize(String(row.file_path)))));
      await rm(path.join(root, ".capture-tmp"), { recursive: true, force: true });
    });
  }

  private insertEvent(input: ActivityEventInput, snapshot: {
    relativeSnapshotPath: string;
    bytes: number;
    width?: number;
    height?: number;
    trigger?: string;
    contentHash?: string;
    histogram?: number[];
    histogramChange?: number;
    pixelDiff?: number;
  } | undefined): ActivityStoredEvent {
    const database = this.requireDatabase();
    const captureId = normalizeShortText(input.captureId);
    const application = redactActivityText(input.application);
    const windowTitle = redactActivityText(input.windowTitle);
    const url = normalizeStructuredUrl(input.url);
    const redactedText = redactActivityText(input.rawText);
    const ocrText = redactActivityOcrText(input.rawOcrText);
    const summaryText = [redactedText, ocrText].filter((value): value is string => value !== undefined).join("；") || undefined;
    const eventType = normalizeShortText(input.eventType) ?? "activity";
    const source = input.source === "screenshot_fallback" ? "screenshot_fallback" : "event";
    const mouseEventType = normalizeShortText(input.mouseEventType);
    const fallbackReason = normalizeShortText(input.fallbackReason);
    const mouseButton = normalizeShortText(input.mouseButton);
    const keyCode = input.keyCode !== undefined && Number.isSafeInteger(input.keyCode) && input.keyCode >= 0 ? input.keyCode : null;
    const keyModifiers = input.keyModifiers !== undefined && Number.isSafeInteger(input.keyModifiers) && input.keyModifiers >= 0
      ? input.keyModifiers
      : null;
    const mouseX = input.mouseX !== undefined && Number.isFinite(input.mouseX) ? input.mouseX : null;
    const mouseY = input.mouseY !== undefined && Number.isFinite(input.mouseY) ? input.mouseY : null;
    const inputEventFirstAt = normalizeEventTimestamp(input.inputEventFirstAt);
    const summary = activitySummary(application, summaryText, {
      eventType,
      windowTitle,
      mouseEventType,
      fallbackReason
    });
    const inputEventCount = Math.max(0, Math.trunc(input.inputEventCount ?? 0));
    if (captureId) {
      const existing = this.findStoredEventByCaptureId(captureId);
      if (existing) return existing;
    }
    database.exec("BEGIN IMMEDIATE;");
    const eventId = randomUUID();
    let snapshotId: ActivityRecordId | undefined;
    try {
      if (captureId) {
        const existing = this.findStoredEventByCaptureId(captureId);
        if (existing) {
          database.exec("COMMIT;");
          return existing;
        }
      }
      const timestamp = Date.parse(input.occurredAt);
      if (!snapshot) database.prepare("INSERT INTO activity_events (id, session_id, timestamp, kind, app_name, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
        eventId, input.sessionId, timestamp, eventType, application ?? null,
        JSON.stringify(activityEventData(eventType, {timestamp, bundleId:input.bundleId,window_title:windowTitle,url,
          redacted_text:redactedText, mouse_button:mouseButton,key_code:keyCode,key_modifiers:keyModifiers,
          mouse_x:mouseX,mouse_y:mouseY,input_event_count:inputEventCount,input_event_first_at:inputEventFirstAt,
          fallback_reason:fallbackReason,titleSource:input.titleSource,via:normalizeShortText(input.via)})), timestamp
      );
      if (snapshot) {
        const nextSnapshotId = randomUUID();
        database.prepare(`
          INSERT INTO activity_snapshots (
            id, session_id, capture_id, captured_at, file_path, directory, bytes, width, height,
            trigger, content_hash, histogram_change, pixel_diff
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          nextSnapshotId,
          input.sessionId,
          captureId ?? null,
          input.occurredAt,
          snapshot.relativeSnapshotPath,
          this.root === this.defaultRoot ? "" : this.requireRoot(),
          snapshot.bytes,
          normalizeDimension(snapshot.width),
          normalizeDimension(snapshot.height),
          normalizeShortText(snapshot.trigger) ?? null,
          normalizeShortText(snapshot.contentHash) ?? null,
          normalizeRatio(snapshot.histogramChange),
          normalizeRatio(snapshot.pixelDiff)
        );
        snapshotId = nextSnapshotId;
        database.prepare(`
          UPDATE activity_snapshots
          SET timestamp = ?, size_bytes = ?, app_name = ?, window_title = ?, hash_hex = ?,
              histogram = ?, diff_pct = ?, created_at = ?
          WHERE id = ?
        `).run(
          timestamp,
          snapshot.bytes,
          application ?? null,
          windowTitle ?? null,
          normalizeShortText(snapshot.contentHash) ?? null,
          normalizeHistogram(snapshot.histogram),
          normalizeRatio(snapshot.pixelDiff),
          timestamp,
          snapshotId
        );
        if (ocrText) {
          database.prepare(`
          INSERT INTO activity_ocr_frames (
              id, session_id, snapshot_id, timestamp, occurred_at, text, application, window_title,
              char_count, token_count, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            randomUUID(),
            input.sessionId,
            snapshotId,
            timestamp,
            input.occurredAt,
            ocrText,
            application ?? null,
            windowTitle ?? null,
            ocrText.length,
            Math.ceil(ocrText.length / 4),
            Date.now()
          );
        }
      }
      const updatedAt = Date.now();
      const sessionRow = database.prepare("SELECT app_names FROM activity_sessions WHERE id = ?").get(input.sessionId) as { app_names?: unknown } | undefined;
      const appNames = new Set(parseJsonArray<string>(sessionRow?.app_names));
      if (application) appNames.add(application);
      database.prepare(`
        UPDATE activity_sessions
        SET event_count = event_count + ?,
            snapshot_count = snapshot_count + ?,
            total_bytes = total_bytes + ?,
            app_names = ?,
            updated_at = ?
        WHERE id = ?
      `).run(
        source === "screenshot_fallback" ? 0 : 1,
        snapshot ? 1 : 0,
        snapshot?.bytes ?? 0,
        JSON.stringify([...appNames]),
        updatedAt,
        input.sessionId
      );
      this.resetSessionAnalysis(database, input.sessionId);
      database.exec("COMMIT;");
    } catch (error) {
      database.exec("ROLLBACK;");
      throw error;
    }
    return {
      id: snapshotId ?? eventId,
      sessionId: input.sessionId,
      occurredAt: input.occurredAt,
      source,
      eventType,
      application,
      windowTitle,
      url,
      summary,
      ocrText,
      fallbackReason,
      snapshotPath: snapshot?.relativeSnapshotPath,
      inputEventCount,
      mouseButton,
      keyCode: keyCode ?? undefined,
      keyModifiers: keyModifiers ?? undefined,
      mouseX: mouseX ?? undefined,
      mouseY: mouseY ?? undefined,
      inputEventFirstAt,
      snapshotId,
      captureId
    };
  }

  async rotateSnapshots(maxStorageMb: number, now = new Date(), recompress?: ActivitySnapshotCompressor, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return;
    const database = this.requireDatabase();
    const root = this.requireRoot();
    const isCurrentStore = (): boolean => !signal?.aborted && this.database === database && this.root === root;
    const processTier = async (
      tier: ActivitySnapshotStorageTier,
      nextTier: ActivitySnapshotStorageTier,
      thresholdMs: number,
      target: { width: number; height: number; quality: number }
    ): Promise<void> => {
      const rows = await this.withFileLock(async () => {
        if (!isCurrentStore()) return [];
        return database.prepare(`
          SELECT id FROM activity_snapshots WHERE storage_tier = ?
          ORDER BY captured_at ASC, id ASC LIMIT 500
        `).all(tier) as Array<{ id: string }>;
      });
      for (const { id: snapshotId } of rows) {
        if (!isCurrentStore()) return;
        const candidate = await this.withFileLock(async () => {
          if (!isCurrentStore()) return undefined;
          const row = database.prepare(`
            SELECT file_path, directory, bytes, storage_tier, captured_at FROM activity_snapshots WHERE id = ?
          `).get(snapshotId) as { file_path: string | null; directory: string; bytes: number; storage_tier: string; captured_at: string } | undefined;
          if (!row || row.storage_tier !== tier) return undefined;
          const capturedAt = Date.parse(row.captured_at);
          if (!Number.isFinite(capturedAt) || now.getTime() - capturedAt <= thresholdMs) return undefined;
          const absolutePath = this.snapshotFile(row);
          if (!absolutePath || Number(row.bytes) <= 0) {
            this.updateSnapshotTier(snapshotId, nextTier);
            return undefined;
          }
          if (!recompress) return undefined;
          const directory = this.snapshotRoot(row.directory);
          // 目录所在的磁盘可能没有挂载，留到下次再压缩。
          const canonicalRoot = await realpath(directory).catch(() => undefined);
          if (canonicalRoot === undefined) return undefined;
          const canonicalPath = path.resolve(canonicalRoot, path.relative(directory, absolutePath));
          let identity: SnapshotFileIdentity | undefined;
          try {
            identity = await snapshotFileIdentity(absolutePath, canonicalPath);
          } catch {
            return undefined;
          }
          if (!isCurrentStore()) return undefined;
          if (!identity) {
            this.updateSnapshotTier(snapshotId, nextTier);
            return undefined;
          }
          return { ...row, absolutePath, canonicalPath, identity, generation: this.clearRevision() };
        });
        if (!isCurrentStore()) return;
        if (!candidate || !recompress) continue;
        let encoded: Awaited<ReturnType<ActivitySnapshotCompressor>> | undefined;
        try {
          encoded = await recompress(candidate.absolutePath, target);
        } catch (error) {
          console.warn("[ActivityStore] snapshot recompression failed; retry next rotation:",
            error instanceof Error ? error.name : typeof error);
        }
        if (!isCurrentStore()) return;
        await this.withFileLock(async () => {
          if (!isCurrentStore() || this.clearRevision() !== candidate.generation) return;
          const current = database.prepare(`
            SELECT file_path, bytes, storage_tier, captured_at FROM activity_snapshots WHERE id = ?
          `).get(snapshotId) as { file_path: string | null; bytes: number; storage_tier: string; captured_at: string } | undefined;
          if (!current || current.file_path !== candidate.file_path || current.bytes !== candidate.bytes
            || current.storage_tier !== candidate.storage_tier || current.captured_at !== candidate.captured_at) return;
          let identity: SnapshotFileIdentity | undefined;
          try {
            identity = await snapshotFileIdentity(candidate.absolutePath, candidate.canonicalPath);
          } catch { return; }
          if (!isCurrentStore()) return;
          if (!identity) {
            this.updateSnapshotTier(snapshotId, nextTier);
            return;
          }
          if (!sameSnapshotFile(identity, candidate.identity) || !encoded) return;
          if (encoded.data.byteLength >= candidate.bytes) {
            this.updateSnapshotTier(snapshotId, nextTier);
            return;
          }
          const temporaryPath = path.join(path.dirname(candidate.absolutePath), `.${path.basename(candidate.absolutePath)}.${randomUUID()}.tmp`);
          try {
            try {
              await writeFile(temporaryPath, encoded.data, { mode: 0o600, flag: "wx" });
              await chmod(temporaryPath, 0o600);
              if (!isCurrentStore()) return;
              const beforePublish = snapshotFileIdentitySync(candidate.absolutePath, candidate.canonicalPath);
              if (!isCurrentStore() || !beforePublish || !sameSnapshotFile(beforePublish, candidate.identity)) return;
              renameSync(temporaryPath, candidate.absolutePath);
            } catch (error) {
              console.warn("[ActivityStore] snapshot replacement failed; retry next rotation:",
                error instanceof Error ? error.name : typeof error);
              return;
            }
            this.updateSnapshotStorage(snapshotId, encoded.data.byteLength, encoded.width, encoded.height, nextTier);
          } finally {
            await unlink(temporaryPath).catch(() => undefined);
          }
        });
      }
    };

    await processTier("hot", "warm", SNAPSHOT_WARM_AGE_MS, SNAPSHOT_WARM_SIZE);
    if (!isCurrentStore()) return;
    await processTier("warm", "cold", SNAPSHOT_COLD_AGE_MS, SNAPSHOT_COLD_SIZE);
    if (!isCurrentStore()) return;
    await this.withFileLock(async () => {
      if (!isCurrentStore()) return;
      const coldRows = database.prepare(`
        SELECT id, file_path, directory
        FROM activity_snapshots
        WHERE storage_tier = 'cold' AND captured_at < ?
        ORDER BY captured_at ASC, id ASC
        LIMIT 1000
      `).all(new Date(now.getTime() - SNAPSHOT_COLD_DELETE_AGE_MS).toISOString()) as Array<Record<string, unknown>>;
      for (const row of coldRows) {
        await this.deleteSnapshot(String(row.id), this.snapshotFile(row));
        if (!isCurrentStore()) return;
      }

      const maxBytes = Math.max(1, Math.trunc(maxStorageMb)) * 1024 * 1024;
      const targetBytes = Math.floor(maxBytes * SNAPSHOT_TARGET_STORAGE_RATIO);
      const currentBytes = database.prepare("SELECT COALESCE(SUM(bytes), 0) AS bytes FROM activity_snapshots").get() as { bytes: number };
      if (Number(currentBytes.bytes) <= maxBytes) return;
      let remainingBytes = Number(currentBytes.bytes);
      while (remainingBytes > targetBytes) {
        const candidates = database.prepare(`
          SELECT id, file_path, directory, bytes
          FROM activity_snapshots
          WHERE file_path IS NOT NULL AND bytes > 0
          ORDER BY captured_at ASC, id ASC
          LIMIT 500
        `).all() as Array<Record<string, unknown>>;
        if (!candidates.length) break;
        for (const row of candidates) {
          if (remainingBytes <= targetBytes) break;
          await this.deleteSnapshot(String(row.id), this.snapshotFile(row));
          if (!isCurrentStore()) return;
          remainingBytes -= Math.max(0, Number(row.bytes));
        }
      }
    });
  }

  private updateSnapshotTier(snapshotId: ActivityRecordId, tier: ActivitySnapshotStorageTier): void {
    this.requireDatabase().prepare("UPDATE activity_snapshots SET storage_tier = ? WHERE id = ?").run(tier, snapshotId);
  }

  private updateSnapshotStorage(
    snapshotId: ActivityRecordId,
    bytes: number,
    width: number | undefined,
    height: number | undefined,
    tier: ActivitySnapshotStorageTier
  ): void {
    const database = this.requireDatabase();
    database.prepare("UPDATE activity_snapshots SET bytes = ?, width = ?, height = ?, storage_tier = ? WHERE id = ?")
      .run(bytes, width ?? null, height ?? null, tier, snapshotId);
    database.prepare("UPDATE activity_sessions SET updated_at = ? WHERE id = (SELECT session_id FROM activity_snapshots WHERE id = ?)")
      .run(Date.now(), snapshotId);
  }

  private async deleteSnapshot(snapshotId: ActivityRecordId, file: string | undefined): Promise<void> {
    const database = this.requireDatabase();
    const root = this.requireRoot();
    if (file) await unlinkIfPresent(file);
    if (this.database !== database || this.root !== root) return;
    database.prepare("DELETE FROM activity_snapshots WHERE id = ?").run(snapshotId);
  }

  private ensureSessionColumns(database: DatabaseSync): void {
    const columns = tableColumns(database, "activity_sessions");
    if (!columns.has("duration_ms")) {
      database.exec("ALTER TABLE activity_sessions ADD COLUMN duration_ms INTEGER;");
    }
    if (!columns.has("updated_at")) {
      database.exec("ALTER TABLE activity_sessions ADD COLUMN updated_at INTEGER;");
    }
    const rows = database.prepare("SELECT id, started_at, ended_at, updated_at FROM activity_sessions").all() as Array<Record<string, unknown>>;
    const update = database.prepare("UPDATE activity_sessions SET started_at = ?, ended_at = ?, updated_at = ? WHERE id = ?");
    for (const row of rows) {
      const startedAt = activityEpochMillisecondsOrUndefined(row.started_at);
      const endedAt = activityEpochMillisecondsOrUndefined(row.ended_at);
      const updatedAt = activityEpochMillisecondsOrUndefined(row.updated_at);
      if (startedAt === undefined || (row.ended_at !== null && row.ended_at !== undefined && endedAt === undefined)) continue;
      if (typeof row.started_at !== "number" || (endedAt !== undefined && typeof row.ended_at !== "number") || (updatedAt !== undefined && typeof row.updated_at !== "number")) {
        update.run(startedAt, endedAt ?? null, updatedAt ?? null, String(row.id));
      }
    }
    database.exec(`
      UPDATE activity_sessions
      SET duration_ms = MAX(0, ended_at - started_at)
      WHERE ended_at IS NOT NULL AND duration_ms IS NULL;
      UPDATE activity_sessions
      SET updated_at = COALESCE(updated_at, started_at)
      WHERE updated_at IS NULL;
    `);
  }

  private ensureSessionCompatibilityColumns(database: DatabaseSync): void {
    const columns = tableColumns(database, "activity_sessions");
    const additions: ReadonlyArray<readonly [string, string]> = [
      ["trigger_kind", "TEXT NOT NULL DEFAULT 'idle'"],
      ["app_names", "TEXT NOT NULL DEFAULT '[]'"],
      ["snapshot_count", "INTEGER NOT NULL DEFAULT 0"],
      ["total_bytes", "INTEGER NOT NULL DEFAULT 0"],
      ["analysis_status", "TEXT NOT NULL DEFAULT 'pending'"],
      ["analysis_title", "TEXT"],
      ["analysis_description", "TEXT"],
      ["analysis_model", "TEXT"],
      ["analysis_error", "TEXT"],
      ["analyzed_at", "INTEGER"],
      ["worth_memory", "INTEGER NOT NULL DEFAULT 0"],
      ["worth_knowledge", "INTEGER NOT NULL DEFAULT 0"],
      ["is_meeting", "INTEGER NOT NULL DEFAULT 0"],
      ["storage_tier", "TEXT NOT NULL DEFAULT 'hot'"],
      ["entities", "TEXT NOT NULL DEFAULT '{}'"],
      ["topics", "TEXT NOT NULL DEFAULT '[]'"],
      ["project", "TEXT"],
      ["highlights", "TEXT NOT NULL DEFAULT '[]'"],
      ["created_at", "INTEGER"],
      ["analysis_generated_at", "TEXT"],
      ["summary", "TEXT"],
      ["topics_json", "TEXT NOT NULL DEFAULT '[]'"],
      ["prs_json", "TEXT NOT NULL DEFAULT '[]'"],
      ["issues_json", "TEXT NOT NULL DEFAULT '[]'"],
      ["people_json", "TEXT NOT NULL DEFAULT '[]'"],
      ["versions_json", "TEXT NOT NULL DEFAULT '[]'"],
      ["decisions_json", "TEXT NOT NULL DEFAULT '[]'"],
      ["entities_json", "TEXT NOT NULL DEFAULT '[]'"],
      ["highlights_json", "TEXT NOT NULL DEFAULT '[]'"],
      ["analysis_storage_tier", "TEXT NOT NULL DEFAULT 'standard'"],
      ["commits_json", "TEXT NOT NULL DEFAULT '[]'"],
      ["identifiers_json", "TEXT NOT NULL DEFAULT '[]'"],
      ["repos_json", "TEXT NOT NULL DEFAULT '[]'"],
      ["events_json", "TEXT NOT NULL DEFAULT '[]'"],
      ["urls_json", "TEXT NOT NULL DEFAULT '[]'"],
      ["entity_details_json", "TEXT NOT NULL DEFAULT '{}'"],
      ["confidence", "REAL NOT NULL DEFAULT 0"],
      ["source_event_count", "INTEGER NOT NULL DEFAULT 0"],
      ["input_hash", "TEXT"],
      ["analysis_attempts", "INTEGER NOT NULL DEFAULT 0"],
      ["analysis_retry_at", "INTEGER"],
    ];
    for (const [column, definition] of additions) {
      if (!columns.has(column)) database.exec(`ALTER TABLE activity_sessions ADD COLUMN ${column} ${definition};`);
    }
    database.exec("DROP INDEX IF EXISTS activity_analysis_embeddings_fp_idx;");
    for (const name of ["memory_candidates_json", "crystal_pending", "projection_checked_at", "projection_revision", "analysis_embedding", "analysis_embedding_fingerprint", "analysis_embedded_at"]) {
      if (columns.has(name)) database.exec(`ALTER TABLE activity_sessions DROP COLUMN ${name};`);
    }
    database.exec(`
      UPDATE activity_sessions
      SET created_at = COALESCE(created_at, started_at),
          app_names = COALESCE(NULLIF(app_names, ''), '[]')
      WHERE created_at IS NULL OR app_names IS NULL OR app_names = '';
    `);
  }

  private ensureSummaryColumns(database: DatabaseSync): void {
    const columns = tableColumns(database, "activity_summaries");
    if (!columns.has("model")) database.exec("ALTER TABLE activity_summaries ADD COLUMN model TEXT;");
    if (!columns.has("id")) database.exec("ALTER TABLE activity_summaries ADD COLUMN id TEXT;");
    if (!columns.has("stats")) database.exec("ALTER TABLE activity_summaries ADD COLUMN stats TEXT;");
    if (!columns.has("created_at")) database.exec("ALTER TABLE activity_summaries ADD COLUMN created_at INTEGER;");
    if (!columns.has("updated_at")) database.exec("ALTER TABLE activity_summaries ADD COLUMN updated_at INTEGER;");
    database.exec(`
      UPDATE activity_summaries
      SET id = COALESCE(id, kind || ':' || date_key),
          stats = COALESCE(stats, stats_json),
          created_at = COALESCE(created_at, CAST(strftime('%s', generated_at) AS INTEGER) * 1000),
          updated_at = COALESCE(updated_at, CAST(strftime('%s', generated_at) AS INTEGER) * 1000)
      WHERE id IS NULL OR stats IS NULL OR created_at IS NULL OR updated_at IS NULL;
    `);
  }

  private requireDatabase(): DatabaseSync {
    if (!this.database) throw new Error("Activity 存储尚未初始化。");
    return this.database;
  }

  private requireRoot(): string {
    if (!this.root) throw new Error("Activity 存储目录尚未初始化。");
    return this.root;
  }
}

function tableColumns(database: DatabaseSync, table: string): Set<string> {
  const rows = tableInfo(database, table);
  return new Set(rows.map((row) => row.name));
}

function tableInfo(database: DatabaseSync, table: string): Array<{ name: string; type: string; pk: number }> {
  return database.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string; type: string; pk: number }>;
}

function normalizeShortText(value: string | undefined, fallback?: string): string | undefined {
  const normalized = value?.replace(/[\u0000-\u001F\u007F]/gu, " ").replace(/\s+/gu, " ").trim();
  if (normalized) return normalized.slice(0, 256);
  return fallback;
}

function durationBetween(startedAt: unknown, endedAt: string): number {
  const start = activityEpochMillisecondsOrUndefined(startedAt);
  const end = activityEpochMillisecondsOrUndefined(endedAt);
  if (start === undefined || end === undefined) return 0;
  const duration = end - start;
  return Number.isFinite(duration) ? Math.max(0, Math.trunc(duration)) : 0;
}

function activityEpochMilliseconds(value: string | number): number {
  const timestamp = activityEpochMillisecondsOrUndefined(value);
  if (timestamp === undefined) throw new Error(`Invalid activity timestamp: ${String(value)}`);
  return timestamp;
}

function activityEpochMillisecondsOrUndefined(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === "bigint") {
    const number = Number(value);
    return Number.isSafeInteger(number) ? number : undefined;
  }
  if (typeof value !== "string" || !value.trim()) return undefined;
  if (/^-?\d+(?:\.\d+)?$/u.test(value.trim())) {
    const number = Number(value);
    return Number.isSafeInteger(number) ? Math.trunc(number) : undefined;
  }
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : undefined;
}

function activityTimestampString(value: unknown): string {
  const timestamp = activityEpochMillisecondsOrUndefined(value);
  return timestamp === undefined ? String(value) : new Date(timestamp).toISOString();
}

function normalizeEventTimestamp(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : undefined;
}

function normalizeStructuredUrl(value: string | undefined): string | undefined {
  const normalized = value?.replace(/[\u0000-\u001F\u007F]/gu, " ").replace(/\s+/gu, " ").trim();
  if (!normalized) return undefined;
  const schemeEnd = normalized.indexOf("://");
  if (schemeEnd > 0) {
    const prefix = normalized.slice(0, schemeEnd + 3);
    const rest = normalized.slice(schemeEnd + 3);
    const suffixStart = rest.search(/[/?#]/u);
    const authority = suffixStart < 0 ? rest : rest.slice(0, suffixStart);
    const suffix = suffixStart < 0 ? "" : rest.slice(suffixStart);
    const safeAuthority = authority.slice(authority.lastIndexOf("@") + 1);
    const safePath = suffix.split(/[?#]/u, 1)[0] ?? "";
    const result = `${prefix}${safeAuthority}${safePath}`.trim();
    return result ? result.slice(0, 2_048) : undefined;
  }
  const result = normalized.split(/[?#]/u, 1)[0]?.trim();
  return result ? result.slice(0, 2_048) : undefined;
}

function snapshotDateKey(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "unknown-date";
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function safeSnapshotTimestamp(value: string): string {
  const date = new Date(value);
  const iso = Number.isNaN(date.getTime()) ? value : date.toISOString();
  return iso.replace(/[/:]/gu, "-").replace(/[^0-9A-Za-z._-]/gu, "-");
}

function normalizeDimension(value: number | undefined): number | null {
  return value !== undefined && Number.isInteger(value) && value > 0 ? value : null;
}

function normalizeRatio(value: number | undefined): number | null {
  return value !== undefined && Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : null;
}

function normalizeHistogram(value: number[] | undefined): string | null {
  return value?.length === 32 && value.every((bin) => Number.isFinite(bin) && bin >= 0 && bin <= 1)
    ? JSON.stringify(value)
    : null;
}

function nullableString(value: unknown): string | undefined {
  return value === null || value === undefined ? undefined : String(value);
}

function nullableInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : undefined;
}

function nullableNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function parseHttpSessionRow(row: Record<string, unknown>): ActivityHttpSessionRecord {
  return {
    id: String(row.id), startedAt: Number(row.started_at), endedAt: nullableNumber(row.ended_at) ?? null,
    durationMs: nullableNumber(row.duration_ms) ?? null, triggerKind: nullableString(row.trigger_kind) ?? "idle",
    appNames: parseJsonArray<string>(row.app_names), eventCount: Number(row.event_count),
    snapshotCount: Number(row.snapshot_count), totalBytes: Number(row.total_bytes),
    analysisStatus: nullableString(row.analysis_status) ?? "pending",
    analysisTitle: nullableString(row.analysis_title) ?? null,
    analysisDescription: nullableString(row.analysis_description) ?? null,
    analysisModel: nullableString(row.analysis_model) ?? null,
    analysisError: nullableString(row.analysis_error) ?? null,
    analyzedAt: nullableNumber(row.analyzed_at) ?? null,
    worthMemory: Boolean(row.worth_memory), worthKnowledge: Boolean(row.worth_knowledge),
    isMeeting: Boolean(row.is_meeting), storageTier: nullableString(row.storage_tier) ?? "hot",
    entities: parseHttpSessionEntities(row.entities),
    topics: parseJsonArray<string>(row.topics), project: nullableString(row.project) ?? null,
    highlights: parseJsonArray<string>(row.highlights),
    createdAt: Number(row.created_at ?? row.started_at), updatedAt: Number(row.updated_at ?? row.started_at)
  };
}

function parseHttpSessionEntities(value: unknown): Record<string, unknown> | string[] {
  if (typeof value !== "string") return {};
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed.filter((item): item is string => typeof item === "string");
    if (typeof parsed === "object" && parsed !== null) return parsed as Record<string, unknown>;
  } catch {}
  return {};
}

function parseAnalysisRow(row: Record<string, unknown>): ActivitySessionAnalysis {
  return {
    sessionId: String(row.id),
    analyzedAt: String(row.analysis_generated_at),
    analyzerModel: String(row.analysis_model),
    analysisStatus: row.analysis_status === "pending"
      || row.analysis_status === "skipped"
      || row.analysis_status === "failed"
      || row.analysis_status === "not_worth"
      ? row.analysis_status
      : "analyzed",
    project: nullableString(row.project),
    title: nullableString(row.analysis_title),
    description: nullableString(row.analysis_description),
    summary: String(row.summary),
    topics: parseJsonArray<string>(row.topics_json),
    prs: parseJsonArray<ActivityAnalysisReference>(row.prs_json),
    issues: parseJsonArray<ActivityAnalysisReference>(row.issues_json),
    people: parseJsonArray<string>(row.people_json),
    versions: parseJsonArray<string>(row.versions_json),
    decisions: parseJsonArray<string>(row.decisions_json),
    entities: parseJsonArray<string>(row.entities_json),
    highlights: parseJsonArray<string>(row.highlights_json),
    commits: parseJsonArray<ActivityAnalysisCommit>(row.commits_json),
    identifiers: parseJsonArray<string>(row.identifiers_json),
    repos: parseJsonArray<string>(row.repos_json),
    events: parseJsonArray<string>(row.events_json),
    urls: parseJsonArray<string>(row.urls_json),
    entityDetails: parseJsonObject<ActivityAnalysisEntityDetails>(row.entity_details_json),
    worthMemory: Number(row.worth_memory) === 1,
    worthKnowledge: Number(row.worth_knowledge) === 1,
    isMeeting: Number(row.is_meeting) === 1,
    storageTier: parseStorageTier(row.analysis_storage_tier),
    confidence: Number(row.confidence),
    sourceEventCount: Number(row.source_event_count),
    inputHash: String(row.input_hash)
  };
}

function parseStorageTier(value: unknown): ActivityStorageTier {
  return value === "ephemeral" || value === "important" ? value : "standard";
}

function parseSnapshotStorageTier(value: unknown): ActivitySnapshotStorageTier {
  return value === "warm" || value === "cold" ? value : "hot";
}

function parseJsonArray<T>(value: unknown): T[] {
  if (typeof value !== "string" || !value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed as T[] : [];
  } catch {
    return [];
  }
}

function parseJsonObject<T extends object>(value: unknown): T | undefined {
  if (typeof value !== "string" || !value) return undefined;
  try {
    const parsed = JSON.parse(value) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed as T : undefined;
  } catch {
    return undefined;
  }
}

function parseWeeklySummaryStats(value: unknown, weekKey: string): ActivityWeeklySummaryStats | undefined {
  if (typeof value !== "string" || !/^\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])$/u.test(weekKey)) return undefined;
  try {
    const parsed = JSON.parse(value) as Partial<ActivityWeeklySummaryStats>;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
    if (parsed.weekKey !== weekKey || typeof parsed.startDate !== "string" || typeof parsed.endDate !== "string"
      || typeof parsed.totalActiveMs !== "number" || typeof parsed.sessionCount !== "number"
      || !Array.isArray(parsed.apps) || !Array.isArray(parsed.daily) || parsed.daily.length !== 7) return undefined;
    if (!parsed.apps.every((app) => typeof app.app === "string" && typeof app.durationMs === "number")) return undefined;
    if (!parsed.daily.every((day) => typeof day.dateKey === "string" && typeof day.activeMs === "number" && typeof day.sessionCount === "number")) return undefined;
    return parsed as ActivityWeeklySummaryStats;
  } catch {
    return undefined;
  }
}

function parseSummaryStats(value: unknown, dateKey: string): ActivitySummaryStats {
  const fallback: ActivitySummaryStats = {
    dateKey,
    sessionCount: 0,
    totalActiveMs: 0,
    analyzedCount: 0,
    notWorthCount: 0,
    snapshotCount: 0,
    ocrCharCount: 0,
    apps: [],
    hours: Array.from({ length: 24 }, (_, hour) => ({ hour, count: 0 })),
    keyMoments: []
  };
  if (typeof value !== "string" || !value) return fallback;
  try {
    const parsed = JSON.parse(value) as Partial<ActivitySummaryStats>;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return fallback;
    return {
      ...fallback,
      ...parsed,
      dateKey,
      apps: Array.isArray(parsed.apps)
        ? parsed.apps.flatMap((app) => {
            if (typeof app !== "object" || app === null || Array.isArray(app)) return [];
            const value = app as Partial<{ app: unknown; durationMs: unknown; application: unknown; activeMs: unknown }>;
            const name = typeof value.app === "string" ? value.app : value.application;
            const duration = typeof value.durationMs === "number" ? value.durationMs : value.activeMs;
            return typeof name === "string" && typeof duration === "number"
              ? [{ app: name, durationMs: duration }]
              : [];
          })
        : [],
      hours: Array.isArray(parsed.hours)
        ? parsed.hours.flatMap((hour, index) => {
            if (typeof hour === "number") return [{ hour: index, count: hour }];
            if (typeof hour !== "object" || hour === null || Array.isArray(hour)) return [];
            const value = hour as Partial<{ hour: unknown; count: unknown }>;
            return typeof value.hour === "number" && typeof value.count === "number"
              ? [{ hour: value.hour, count: value.count }]
              : [];
          })
        : fallback.hours,
      keyMoments: Array.isArray(parsed.keyMoments)
        ? parsed.keyMoments.flatMap((moment) => {
            if (typeof moment === "string") return [];
            if (typeof moment !== "object" || moment === null || Array.isArray(moment)) return [];
            const value = moment as Partial<ActivitySummaryStats["keyMoments"][number]>;
            return typeof value.sessionId === "string"
              && typeof value.title === "string"
              && typeof value.startedAt === "string"
              && typeof value.durationMs === "number"
              ? [value as ActivitySummaryStats["keyMoments"][number]]
              : [];
          })
        : []
    };
  } catch {
    return fallback;
  }
}

const DAY_MS = 24 * 60 * 60 * 1_000;
const SNAPSHOT_WARM_AGE_MS = DAY_MS;
const SNAPSHOT_COLD_AGE_MS = 7 * DAY_MS;
const SNAPSHOT_COLD_DELETE_AGE_MS = 30 * DAY_MS;
const SNAPSHOT_TARGET_STORAGE_RATIO = 0.75;
const SNAPSHOT_WARM_SIZE = { width: 1_280, height: 720, quality: 40 } as const;
const SNAPSHOT_COLD_SIZE = { width: 640, height: 360, quality: 30 } as const;

function safeStoredSnapshotPath(root: string, relativePath: string): string | undefined {
  const absoluteRoot = path.resolve(root);
  const absolutePath = path.resolve(absoluteRoot, relativePath);
  if (absolutePath === absoluteRoot || absolutePath.startsWith(`${absoluteRoot}${path.sep}`)) return absolutePath;
  return undefined;
}

// 截图目录可以是用户自己的文件夹，清理时只认 Biny 起的文件名，其他内容一律不碰。
const snapshotDayPattern = /^(?:\d{4}-\d{2}-\d{2}|unknown-date)$/u;
const snapshotNamePattern = /^\.?\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z-[0-9a-f]{8}\.jpg(?:\.[0-9a-f-]{36}\.tmp)?$/u;

/** 删除目录里由 Biny 写入的截图，keep 列出的相对路径除外。 */
async function removeSnapshotFiles(root: string, keep?: ReadonlySet<string>): Promise<void> {
  for (const day of await directoryEntries(path.join(root, "snapshots"))) {
    if (!day.isDirectory() || !snapshotDayPattern.test(day.name)) continue;
    const directory = path.join("snapshots", day.name);
    for (const file of await directoryEntries(path.join(root, directory))) {
      const relativePath = path.join(directory, file.name);
      if (file.isFile() && snapshotNamePattern.test(file.name) && !keep?.has(relativePath)) await unlinkIfPresent(path.join(root, relativePath));
    }
    // 只有空目录才删得掉。
    await rmdir(path.join(root, directory)).catch(() => undefined);
  }
}

async function directoryEntries(directory: string): Promise<Dirent[]> {
  return await readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
}

async function unlinkIfPresent(file: string): Promise<void> {
  await unlink(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
}

interface SnapshotFileIdentity {
  dev: bigint;
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
}

async function snapshotFileIdentity(filePath: string, canonicalPath: string): Promise<SnapshotFileIdentity | undefined> {
  try {
    const stat = await lstat(filePath, { bigint: true });
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n || await realpath(filePath) !== canonicalPath) {
      throw new Error("Snapshot must be a canonical single-link regular file.");
    }
    return { dev: stat.dev, ino: stat.ino, size: stat.size, mtimeNs: stat.mtimeNs, ctimeNs: stat.ctimeNs };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function sameSnapshotFile(left: SnapshotFileIdentity, right: SnapshotFileIdentity): boolean {
  return left.dev === right.dev && left.ino === right.ino && left.size === right.size
    && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;
}

function snapshotFileIdentitySync(filePath: string, canonicalPath: string): SnapshotFileIdentity | undefined {
  try {
    const stat = lstatSync(filePath, { bigint: true });
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n || realpathSync(filePath) !== canonicalPath) {
      throw new Error("Snapshot must be a canonical single-link regular file.");
    }
    return { dev: stat.dev, ino: stat.ino, size: stat.size, mtimeNs: stat.mtimeNs, ctimeNs: stat.ctimeNs };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
