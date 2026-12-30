import { open, realpath, stat } from "node:fs/promises";
import { mkdirSync, statSync, type Stats } from "node:fs";
import { performance } from "node:perf_hooks";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { globalAgentDir } from "../config/paths.js";
import { tokenizeMemoryText } from "../agent/context/memoryFormat.js";
import { maxSessionEventLineBytes } from "./limits.js";
import { listAllSessionFiles, sessionIdFromFile } from "./store.js";
import { publicAssistantMessage } from "./publicMessage.js";
import { deleteSessionSearchRows, type SessionSearchCleanupScope } from "./searchCleanup.js";
import { projectSessionSearchLine, sessionSearchDelegatedBatchBytes, type SessionSearchBatchProjector, type SessionSearchProjectedMessage } from "./searchProjection.js";
import { enableWal } from "../utils/sqlite.js";

export interface SessionTranscriptHit {
  sessionId: string;
  sourcePath: string;
  messageId?: string;
  role: "user" | "assistant";
  time?: string;
  excerpt: string;
}

export interface SessionSearchIndexStatus {
  indexedSessions: number;
  indexedMessages: number;
}

const sqliteBusyTimeoutMs = 5_000;
const sessionSearchIndexVersion = 2;
export const sessionSearchDatabaseFileName = "sessions-v2.sqlite";
const sessionSearchReadChunkBytes = 64 * 1024;
export const sessionSearchBatchBytes = 256 * 1024;
export const sessionSearchBatchEvents = 128;
export const sessionSearchRefreshMaxAgeMs = 1_000;

export interface SessionSearchRefreshOptions {
  maxAgeMs?: number;
  signal?: AbortSignal;
}

interface SessionSearchRefreshFlight {
  controller: AbortController;
  promise: Promise<void>;
  waiters: number;
  settled: boolean;
}

interface IndexStateRow {
  session_id: unknown;
  byte_offset: unknown;
  source_dev: unknown;
  source_ino: unknown;
  source_size: unknown;
  source_mtime_ms: unknown;
}

interface SessionSearchBatch {
  events: Array<{ message?: SessionSearchProjectedMessage; endOffset: number }>;
  source: Pick<Stats, "dev" | "ino" | "size" | "mtimeMs">;
}

export async function canonicalSessionSearchSource(filePath: string): Promise<string> {
  const absolute = path.resolve(filePath);
  try {
    return await realpath(absolute);
  } catch (error) {
    if (typeof error !== "object" || error === null || !("code" in error) || error.code !== "ENOENT") throw error;
    const parent = path.dirname(absolute);
    if (parent === absolute) return absolute;
    return path.join(await canonicalSessionSearchSource(parent), path.basename(absolute));
  }
}

export class SessionSearchStore {
  private database: DatabaseSync | undefined;
  private refreshFlight: SessionSearchRefreshFlight | undefined;
  private lastFullRefreshAt: number | undefined;

  constructor(private readonly agentDir: string | (() => string) = globalAgentDir) {}

  protected getAgentRoot(): string {
    return typeof this.agentDir === "function" ? this.agentDir() : this.agentDir;
  }

  close(): void {
    this.database?.close();
    this.database = undefined;
  }

  status(): SessionSearchIndexStatus {
    const database = this.open();
    const sessions = database.prepare("SELECT COUNT(*) AS count FROM session_index_state").get() as { count?: unknown };
    const messages = database.prepare("SELECT COUNT(*) AS count FROM transcript_rows").get() as { count?: unknown };
    return {
      indexedSessions: Number(sessions.count ?? 0),
      indexedMessages: Number(messages.count ?? 0)
    };
  }

  async refreshAll(options: SessionSearchRefreshOptions = {}): Promise<void> {
    const signal = options.signal;
    signal?.throwIfAborted();
    const pending = this.refreshFlight;
    if (pending) {
      if (!pending.controller.signal.aborted) return await this.joinRefresh(pending, signal);
      try { await this.joinRefresh(pending, signal); }
      catch { signal?.throwIfAborted(); }
      return await this.refreshAll(options);
    }
    const maxAgeMs = options.maxAgeMs;
    if (
      this.lastFullRefreshAt !== undefined
      && maxAgeMs !== undefined
      && Number.isFinite(maxAgeMs)
      && maxAgeMs > 0
      && performance.now() - this.lastFullRefreshAt < maxAgeMs
    ) return;
    const controller = new AbortController();
    const flight: SessionSearchRefreshFlight = { controller, promise: Promise.resolve(), waiters: 0, settled: false };
    flight.promise = Promise.resolve().then(() => this.scanAll(controller.signal)).then(() => {
      controller.signal.throwIfAborted();
      this.lastFullRefreshAt = performance.now();
    }).finally(() => {
      flight.settled = true;
      if (this.refreshFlight === flight) this.refreshFlight = undefined;
    });
    this.refreshFlight = flight;
    return await this.joinRefresh(flight, signal);
  }

  private joinRefresh(flight: SessionSearchRefreshFlight, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    flight.waiters += 1;
    return new Promise<void>((resolve, reject) => {
      let waiting = true;
      const release = (): boolean => {
        if (!waiting) return false;
        waiting = false;
        signal?.removeEventListener("abort", onAbort);
        flight.waiters -= 1;
        return true;
      };
      const onAbort = (): void => {
        if (!release()) return;
        const reason: unknown = signal?.reason;
        if (!flight.waiters && !flight.settled) {
          flight.controller.abort(reason);
          void flight.promise.then(() => reject(reason), () => reject(reason));
        } else reject(reason);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      void flight.promise.then(() => {
        if (release()) resolve();
      }, (error: unknown) => {
        if (release()) reject(error);
      });
    });
  }

  private async scanAll(signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const root = this.getAgentRoot();
    const files = await listAllSessionFiles(root, signal);
    if (!files.length) return;
    // 先一次性读出已记录偏移快照，批量 stat 过滤掉未变化的会话文件，避免对每个未变文件逐个走 worker/SQLite 往返。
    const stateBySource = new Map<string, IndexStateRow>();
    const states = this.open().prepare(
      "SELECT source_path, byte_offset, source_dev, source_ino, source_size, source_mtime_ms FROM session_index_state"
    );
    // NTFS 的文件编号常超过 2^53，按普通数字读取会直接报错。
    states.setReadBigInts(true);
    const rows = states.all() as unknown as Array<IndexStateRow & { source_path?: unknown }>;
    for (const row of rows) {
      if (typeof row.source_path === "string") stateBySource.set(row.source_path, row);
    }
    const changed: string[] = [];
    const batchSize = 16;
    for (let offset = 0; offset < files.length;) {
      signal?.throwIfAborted();
      const batch = files.slice(offset, offset + batchSize);
      offset += batch.length;
      const checks = await Promise.all(batch.map(async (file) => {
        const sourcePath = await canonicalSessionSearchSource(file);
        const known = stateBySource.get(sourcePath);
        if (!known) return true;
        try {
          const fileStat = await stat(sourcePath);
          return !(
            fileStat.size === Number(known.byte_offset)
            && fileStat.dev === Number(known.source_dev)
            && fileStat.ino === Number(known.source_ino)
            && fileStat.size === Number(known.source_size)
            && fileStat.mtimeMs === Number(known.source_mtime_ms)
          );
        } catch (error) {
          signal?.throwIfAborted();
          if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return false;
          throw error;
        }
      }));
      for (const [index, needsIndex] of checks.entries()) {
        if (needsIndex) changed.push(batch[index]!);
      }
    }
    for (const file of changed) {
      signal?.throwIfAborted();
      await this.indexSessionFile(sessionIdFromFile(file), file, signal);
    }
    signal?.throwIfAborted();
  }

  grep(query: string, limit = 20): SessionTranscriptHit[] {
    if (!query.trim()) return [];
    const rows = this.open().prepare(
      "SELECT session_id, source_path, message_id, role, time, substr(body, max(1, instr(lower(body), lower(?)) - 80), 500) AS excerpt " +
      "FROM session_transcripts JOIN transcript_rows ON transcript_rows.rowid = session_transcripts.rowid " +
      "WHERE instr(lower(body), lower(?)) > 0 ORDER BY time DESC LIMIT ?"
    ).all(query, query, Math.max(1, Math.min(200, Math.trunc(limit)))) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      sessionId: String(row.session_id),
      sourcePath: String(row.source_path),
      messageId: typeof row.message_id === "string" ? row.message_id : undefined,
      role: row.role === "assistant" ? "assistant" : "user",
      time: typeof row.time === "string" ? row.time : undefined,
      excerpt: String(row.excerpt)
    }));
  }

  /** project 把每批行的计算交给别的实现，没有时逐行用 TypeScript 计算；两者写进索引的内容必须相同。 */
  async indexSessionFile(sessionId: string, filePath: string, signal?: AbortSignal, project?: SessionSearchBatchProjector): Promise<number> {
    signal?.throwIfAborted();
    const sourcePath = await canonicalSessionSearchSource(filePath);
    signal?.throwIfAborted();
    const database = this.open();
    const state = database.prepare("SELECT * FROM session_index_state WHERE source_path = ?");
    state.setReadBigInts(true);
    const previous = state.get(sourcePath) as IndexStateRow | undefined;
    const previousOffset = previous === undefined ? 0 : Number(previous.byte_offset);
    let file: Stats;
    try {
      file = await stat(sourcePath);
    } catch (error) {
      signal?.throwIfAborted();
      if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return 0;
      throw error;
    }
    signal?.throwIfAborted();
    if (previous && (
      file.size < previousOffset
      || file.dev !== Number(previous.source_dev)
      || file.ino !== Number(previous.source_ino)
      || file.size === Number(previous.source_size) && file.mtimeMs !== Number(previous.source_mtime_ms)
    )) {
      database.exec("BEGIN IMMEDIATE");
      try {
        this.deleteSource(database, sourcePath);
        signal?.throwIfAborted();
        database.exec("COMMIT");
      } catch (error) {
        try { database.exec("ROLLBACK"); } catch {}
        throw error;
      }
      return await this.indexSessionFile(sessionId, sourcePath, signal, project);
    }
    if (file.size === previousOffset) return 0;

    let offset = previousOffset;
    let indexed = 0;
    let retry = false;
    const insert = database.prepare(
      "INSERT INTO session_transcripts (session_id, message_id, role, time, body, tokens) VALUES (?, ?, ?, ?, ?, ?)"
    );
    const insertSource = database.prepare("INSERT INTO transcript_rows (rowid, source_path) VALUES (?, ?)");
    for await (const batch of readAppendedEventBatches(sourcePath, previousOffset, signal, project)) {
      signal?.throwIfAborted();
      database.exec("BEGIN IMMEDIATE");
      try {
        const current = database.prepare("SELECT byte_offset FROM session_index_state WHERE source_path = ?").get(sourcePath) as IndexStateRow | undefined;
        if (Number(current?.byte_offset ?? 0) !== offset) {
          database.exec("ROLLBACK");
          retry = true;
          break;
        }
        const source = statSync(sourcePath, { throwIfNoEntry: false });
        if (
          !source
          || source.dev !== batch.source.dev
          || source.ino !== batch.source.ino
          || source.size < (batch.events.at(-1)?.endOffset ?? offset)
          || source.size === batch.source.size && source.mtimeMs !== batch.source.mtimeMs
        ) {
          this.deleteSource(database, sourcePath);
          signal?.throwIfAborted();
          database.exec("COMMIT");
          retry = true;
          break;
        }
        for (const { message, endOffset } of batch.events) {
          signal?.throwIfAborted();
          offset = endOffset;
          if (!message) continue;
          const inserted = insert.run(sessionId, message.messageId ?? null, message.role, message.time ?? null, message.content, message.tokens);
          insertSource.run(inserted.lastInsertRowid, sourcePath);
          indexed += 1;
        }
        signal?.throwIfAborted();
        database.prepare(
          "INSERT INTO session_index_state (source_path, session_id, byte_offset, updated_at, source_dev, source_ino, source_size, source_mtime_ms) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(source_path) DO UPDATE SET " +
          "session_id = excluded.session_id, byte_offset = excluded.byte_offset, updated_at = excluded.updated_at, " +
          "source_dev = excluded.source_dev, source_ino = excluded.source_ino, source_size = excluded.source_size, source_mtime_ms = excluded.source_mtime_ms"
        ).run(sourcePath, sessionId, offset, new Date().toISOString(), source.dev, source.ino, source.size, source.mtimeMs);
        signal?.throwIfAborted();
        database.exec("COMMIT");
      } catch (error) {
        try {
          database.exec("ROLLBACK");
        } catch {}
        throw error;
      }
    }
    signal?.throwIfAborted();
    if (retry) return await this.indexSessionFile(sessionId, sourcePath, signal, project);
    return indexed;
  }

  search(query: string, options: { limit?: number; sessionIds?: readonly string[]; signal?: AbortSignal } = {}): SessionTranscriptHit[] {
    options.signal?.throwIfAborted();
    const tokens = tokenizeMemoryText(query).slice(0, 24);
    if (!tokens.length) return [];
    const limit = Math.max(1, Math.min(200, Math.trunc(options.limit ?? 8)));
    const database = this.open();
    const match = tokens.map((token) => `"${token.replaceAll("\"", "\"\"")}"`).join(" ");
    const rows = (options.sessionIds === undefined
      ? database.prepare(
        "SELECT session_id, source_path, message_id, role, time, body, snippet(session_transcripts, 4, '', '', '…', 24) AS excerpt " +
        "FROM session_transcripts JOIN transcript_rows ON transcript_rows.rowid = session_transcripts.rowid WHERE session_transcripts MATCH ? " +
        "ORDER BY rank LIMIT ?"
      ).all(match, limit)
      : database.prepare(
        "SELECT session_id, source_path, message_id, role, time, body, snippet(session_transcripts, 4, '', '', '…', 24) AS excerpt " +
        "FROM session_transcripts JOIN transcript_rows ON transcript_rows.rowid = session_transcripts.rowid WHERE session_transcripts MATCH ? " +
        "AND session_id IN (SELECT value FROM json_each(?)) " +
        "ORDER BY rank LIMIT ?"
      ).all(match, JSON.stringify(options.sessionIds), limit)) as Array<Record<string, unknown>>;
    return rows.flatMap((row) => {
      options.signal?.throwIfAborted();
      const body = typeof row.body === "string" ? row.body : "";
      const publicBody = row.role === "assistant" ? publicAssistantMessage(body) : body;
      const excerpt = publicBody === body ? row.excerpt : publicBody;
      return typeof row.session_id === "string" && typeof excerpt === "string"
        ? [{
            sessionId: row.session_id,
            sourcePath: String(row.source_path),
            messageId: typeof row.message_id === "string" ? row.message_id : undefined,
            role: row.role === "assistant" ? "assistant" as const : "user" as const,
            time: typeof row.time === "string" ? row.time : undefined,
            excerpt: transcriptSearchExcerpt(publicBody, excerpt, query, tokens)
          }]
        : [];
    });
  }

  async forgetSession(sessionId: string, scope: SessionSearchCleanupScope): Promise<void> {
    const canonicalScope = "sourcePath" in scope
      ? { sourcePath: path.resolve(scope.sourcePath) }
      : { sourceRoot: await canonicalSessionSearchSource(scope.sourceRoot) };
    await deleteSessionSearchRows(path.join(this.getAgentRoot(), "search", sessionSearchDatabaseFileName), sessionId, canonicalScope);
  }

  private deleteSource(database: DatabaseSync, sourcePath: string): void {
    database.prepare("DELETE FROM session_transcripts WHERE rowid IN (SELECT rowid FROM transcript_rows WHERE source_path = ?)").run(sourcePath);
    database.prepare("DELETE FROM transcript_rows WHERE source_path = ?").run(sourcePath);
    database.prepare("DELETE FROM session_index_state WHERE source_path = ?").run(sourcePath);
  }

  protected open(): DatabaseSync {
    if (this.database) return this.database;
    const root = this.getAgentRoot();
    const searchRoot = path.join(root, "search");
    mkdirSync(searchRoot, { recursive: true, mode: 0o700 });
    const databasePath = path.join(searchRoot, sessionSearchDatabaseFileName);
    let database: DatabaseSync;
    try {
      database = new DatabaseSync(databasePath, { timeout: sqliteBusyTimeoutMs });
    } catch (error) {
      throw new Error(`Failed to open session search index at ${databasePath}: ${String(error)}`);
    }
    try {
      enableWal(database);
      const version = Number(database.prepare("PRAGMA user_version").get()?.user_version ?? 0);
      const tables = Number(database.prepare(
        "SELECT COUNT(*) AS count FROM sqlite_schema WHERE type = 'table' " +
        "AND name IN ('session_index_state', 'session_transcripts', 'transcript_rows')"
      ).get()?.count ?? 0);
      if (version !== sessionSearchIndexVersion || tables !== 3) {
        if (version !== 0 && version !== sessionSearchIndexVersion) throw new Error(`Unsupported session search index version: ${String(version)}`);
        if (tables !== 0 && tables !== 3 || version === sessionSearchIndexVersion && tables !== 3) {
          throw new Error("Session search index schema is incomplete.");
        }
        database.exec("BEGIN IMMEDIATE");
        database.exec(
          "CREATE TABLE IF NOT EXISTS session_index_state (" +
          "source_path TEXT PRIMARY KEY NOT NULL, session_id TEXT NOT NULL, byte_offset INTEGER NOT NULL, updated_at TEXT NOT NULL, " +
          "source_dev INTEGER NOT NULL, source_ino INTEGER NOT NULL, source_size INTEGER NOT NULL, source_mtime_ms REAL NOT NULL" +
          "); " +
          "CREATE INDEX IF NOT EXISTS session_index_state_session_id ON session_index_state (session_id); " +
          "CREATE TABLE IF NOT EXISTS transcript_rows (rowid INTEGER PRIMARY KEY, source_path TEXT NOT NULL); " +
          "CREATE INDEX IF NOT EXISTS transcript_rows_source_path ON transcript_rows (source_path); " +
          "CREATE VIRTUAL TABLE IF NOT EXISTS session_transcripts USING fts5(" +
          "session_id UNINDEXED, message_id UNINDEXED, role UNINDEXED, time UNINDEXED, body, tokens" +
          ");"
        );
        database.exec(`PRAGMA user_version = ${String(sessionSearchIndexVersion)};`);
        database.exec("COMMIT");
      }
    } catch (error) {
      try { database.exec("ROLLBACK"); } catch {}
      database.close();
      throw error;
    }
    this.database = database;
    return database;
  }
}

function transcriptSearchExcerpt(body: string, excerpt: string, query: string, tokens: readonly string[]): string {
  const original = excerpt.replaceAll("\n", " ").trim().slice(0, 500);
  body = body.replaceAll("\n", " ").trim();
  const missing = tokens.find((token) => token.charCodeAt(0) > 127 && !original.includes(token) && body.includes(token));
  if (!missing) return original;

  const trimmed = query.replaceAll("\n", " ").trim();
  const quoted = trimmed.startsWith('"') && trimmed.endsWith('"') || trimmed.startsWith("“") && trimmed.endsWith("”");
  const phrase = quoted ? trimmed.slice(1, -1) : trimmed;
  const exact = phrase.length <= 498
    ? new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "iu").exec(body)?.index
    : undefined;
  const before = exact === undefined ? 80 : Math.min(80, 498 - phrase.length);
  let start = Math.max(0, (exact ?? body.indexOf(missing)) - before);
  const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(body);
  const first = segments.containing(start);
  if (first && first.index < start) start = first.index + first.segment.length;
  let end = Math.min(body.length, start + 498);
  const last = segments.containing(end);
  if (last && last.index < end) end = last.index;
  return `${start > 0 ? "…" : ""}${body.slice(start, end)}${end < body.length ? "…" : ""}`;
}

async function* readAppendedEventBatches(
  filePath: string,
  startOffset: number,
  signal?: AbortSignal,
  project?: SessionSearchBatchProjector
): AsyncGenerator<SessionSearchBatch> {
  signal?.throwIfAborted();
  const handle = await open(filePath, "r").catch((error: unknown) => {
    signal?.throwIfAborted();
    if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!handle) return;
  try {
    signal?.throwIfAborted();
    const source = await handle.stat();
    const { size } = source;
    signal?.throwIfAborted();
    if (size <= startOffset) {
      yield { events: [], source };
      return;
    }
    const buffer = Buffer.allocUnsafe(sessionSearchReadChunkBytes);
    const lineParts: Buffer[] = [];
    let lineBytes = 0;
    let lineTooLarge = false;
    let offset = startOffset;
    let batchBytes = 0;
    let yieldedBatch = false;
    let batch: SessionSearchBatch["events"] = [];
    // 只在把批交出去计算时使用：每行的字节，超过单行上限的行没有。
    let delegated: Array<Buffer | undefined> = [];
    const finish = async (): Promise<SessionSearchBatch> => {
      if (project && batch.length) await projectDelegatedBatch(batch, delegated, batchBytes, project, signal);
      return { events: batch, source };
    };
    while (offset < size) {
      signal?.throwIfAborted();
      const read = await handle.read(buffer, 0, Math.min(buffer.length, size - offset), offset);
      signal?.throwIfAborted();
      if (read.bytesRead === 0) break;
      const chunk = buffer.subarray(0, read.bytesRead);
      let lineStart = 0;
      let newline = chunk.indexOf(0x0a, lineStart);
      while (newline !== -1) {
        signal?.throwIfAborted();
        const segment = chunk.subarray(lineStart, newline);
        const completeLineBytes = lineBytes + segment.length;
        const oversized = lineTooLarge || completeLineBytes > maxSessionEventLineBytes;
        const line = oversized
          ? undefined
          : lineParts.length ? Buffer.concat([...lineParts, segment], completeLineBytes) : segment;
        const endOffset = offset + newline + 1;
        if (project) {
          // 没有拼接过的行指向下一次读取会覆盖的缓冲区，留到整批一起计算时要复制。
          delegated.push(line && (lineParts.length ? line : Buffer.from(line)));
          batch.push({ endOffset });
        } else batch.push({ message: line && projectSessionSearchLine(line), endOffset });
        batchBytes += completeLineBytes + 1;
        if (batch.length >= sessionSearchBatchEvents || batchBytes >= sessionSearchBatchBytes) {
          yield await finish();
          signal?.throwIfAborted();
          yieldedBatch = true;
          batch = [];
          delegated = [];
          batchBytes = 0;
        }
        lineParts.length = 0;
        lineBytes = 0;
        lineTooLarge = false;
        lineStart = newline + 1;
        newline = chunk.indexOf(0x0a, lineStart);
      }
      const trailing = chunk.subarray(lineStart);
      if (trailing.length) {
        lineBytes += trailing.length;
        if (lineTooLarge || lineBytes > maxSessionEventLineBytes) {
          lineTooLarge = true;
          lineParts.length = 0;
        } else {
          lineParts.push(Buffer.from(trailing));
        }
      }
      offset += read.bytesRead;
    }
    signal?.throwIfAborted();
    if (batch.length || !yieldedBatch) yield await finish();
  } finally {
    await handle.close();
  }
}

const lineFeed = Buffer.from("\n");

/** 整批交出去计算。对方没有给出结果时逐行用 TypeScript 计算，这是安全的重做：这一批还没有写入任何东西。 */
async function projectDelegatedBatch(
  events: SessionSearchBatch["events"],
  lines: Array<Buffer | undefined>,
  byteLength: number,
  project: SessionSearchBatchProjector,
  signal?: AbortSignal
): Promise<void> {
  // 超过单行上限的行没有保留字节，它所在的批必然超过交出去的上限。
  const bytes = byteLength <= sessionSearchDelegatedBatchBytes ? Buffer.concat(lines.flatMap(line => line ? [line, lineFeed] : [])) : undefined;
  const rows = await project({ byteLength, bytes }, signal);
  signal?.throwIfAborted();
  // 行号不在这一批之内的结果不能用，当作没有结果。
  if (rows?.every(row => events[row.line - 1])) for (const { line, ...message } of rows) events[line - 1]!.message = message;
  else for (const [index, line] of lines.entries()) events[index]!.message = line && projectSessionSearchLine(line);
}
