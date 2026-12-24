import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { LocalReferenceUnavailableError, localReferenceUri, parseLocalReferenceUri, type LocalReferenceKind, type LocalReferenceResult, type LocalReferenceSearchScope, type LocalReferenceService } from "./localReferences.js";
import { enableWal } from "../utils/sqlite.js";

export interface LocalReferenceLink { sourceUri: string; targetUri: string; kind: "explicit" | "automatic" }

const inlineReference = /@\[[^\]\n]{1,80}\]\((biny:\/\/[^\s)]+)\)/gu;

export class LocalReferenceGraph {
  private database?: DatabaseSync;
  constructor(private readonly root: string, private readonly service: LocalReferenceService) {}
  close(): void { this.database?.close(); this.database = undefined; }

  private open(): DatabaseSync {
    if (this.database) return this.database;
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    if (lstatSync(this.root).isSymbolicLink()) throw new Error("Reference state root symlink is not allowed.");
    const file = path.join(this.root, "local-references.sqlite");
    try { if (lstatSync(file).isSymbolicLink()) throw new Error("Reference state symlink is not allowed."); }
    catch (cause) { if ((cause as NodeJS.ErrnoException).code !== "ENOENT") throw cause; }
    const db = new DatabaseSync(file, { timeout: 5_000 });
    try {
      enableWal(db);
      db.exec("PRAGMA foreign_keys=ON");
      db.exec(`
        CREATE TABLE IF NOT EXISTS ref_links(project_id TEXT NOT NULL, source_uri TEXT NOT NULL, target_uri TEXT NOT NULL, kind TEXT NOT NULL, PRIMARY KEY(project_id,source_uri,target_uri,kind));
        CREATE INDEX IF NOT EXISTS ref_links_target ON ref_links(project_id,target_uri);
        CREATE TABLE IF NOT EXISTS ref_snippets(id TEXT PRIMARY KEY, project_id TEXT NOT NULL, source_uri TEXT NOT NULL, start_offset INTEGER NOT NULL, end_offset INTEGER NOT NULL, quote TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS ref_scratch(id TEXT PRIMARY KEY, project_id TEXT NOT NULL, content TEXT NOT NULL, expires_at TEXT NOT NULL, promoted INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS ref_pins(project_id TEXT NOT NULL, uri TEXT NOT NULL, PRIMARY KEY(project_id,uri));
      `);
    } catch (error) {
      try { db.close(); } catch {}
      throw error;
    }
    this.database = db;
    return db;
  }

  /** 只刷新本次要读取的自动关系。反链可能来自项目内任意会话，出链只来自当前消息。 */
  private async refreshAutomatic(projectId: string, uri: string, direction: "in" | "out" | "both", limit: number): Promise<void> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("Invalid graph limit.");
    const source = await this.service.resolve(uri, projectId);
    const messages = direction !== "out" ? await this.service.allMessages(projectId)
      : source.kind === "message" ? await this.service.allMessages(projectId, source.threadId) : [];
    const edges: LocalReferenceLink[] = [];
    const available = new Map([[uri, true]]);
    for (const message of messages) {
      if (direction === "out" && message.uri !== uri) continue;
      for (const match of message.content.matchAll(inlineReference)) {
        const targetUri = match[1]!;
        if (targetUri !== uri && (direction === "in" || message.uri !== uri)) continue;
        if (!available.has(targetUri)) {
          try {
            await this.service.resolve(targetUri, projectId);
            available.set(targetUri, true);
          } catch { available.set(targetUri, false); }
        }
        if (available.get(targetUri)) edges.push({ sourceUri: message.uri, targetUri, kind: "automatic" });
      }
    }
    const db = this.open();
    db.exec("BEGIN IMMEDIATE");
    try {
      const field = direction === "in" ? "target_uri=?" : direction === "out" ? "source_uri=?" : "(source_uri=? OR target_uri=?)";
      db.prepare(`DELETE FROM ref_links WHERE project_id=? AND kind='automatic' AND ${field}`)
        .run(projectId, uri, ...direction === "both" ? [uri] : []);
      const insert = db.prepare("INSERT OR IGNORE INTO ref_links(project_id,source_uri,target_uri,kind) VALUES(?,?,?,'automatic')");
      for (const edge of edges) insert.run(projectId, edge.sourceUri, edge.targetUri);
      db.exec("COMMIT");
    } catch (cause) { db.exec("ROLLBACK"); throw cause; }
  }

  async link(sourceUri: string, targetUri: string, projectId: string): Promise<boolean> {
    if (sourceUri === targetUri) throw new Error("Reference cannot link to itself.");
    await Promise.all([this.service.resolve(sourceUri, projectId), this.service.resolve(targetUri, projectId)]);
    return this.open().prepare("INSERT OR IGNORE INTO ref_links(project_id,source_uri,target_uri,kind) VALUES(?,?,?,'explicit')")
      .run(projectId, sourceUri, targetUri).changes > 0;
  }

  async unlink(sourceUri: string, targetUri: string, projectId: string): Promise<boolean> {
    parseLocalReferenceUri(sourceUri); parseLocalReferenceUri(targetUri);
    return this.open().prepare("DELETE FROM ref_links WHERE project_id=? AND source_uri=? AND target_uri=? AND kind='explicit'")
      .run(projectId, sourceUri, targetUri).changes > 0;
  }

  private async links(projectId: string, field: "source_uri" | "target_uri", uri: string, limit: number): Promise<LocalReferenceLink[]> {
    const rows = this.open().prepare(`SELECT source_uri,target_uri,kind FROM ref_links WHERE project_id=? AND ${field}=? ORDER BY kind,source_uri,target_uri LIMIT ?`)
      .all(projectId, uri, limit + 1) as Array<{ source_uri: string; target_uri: string; kind: "explicit" | "automatic" }>;
    const valid: LocalReferenceLink[] = [];
    for (const row of rows) {
      try {
        await Promise.all([this.service.resolve(row.source_uri, projectId), this.service.resolve(row.target_uri, projectId)]);
        valid.push({ sourceUri: row.source_uri, targetUri: row.target_uri, kind: row.kind });
      } catch {}
    }
    return valid.slice(0, limit);
  }

  async backlinks(uri: string, projectId: string, limit = 50): Promise<LocalReferenceLink[]> {
    await this.refreshAutomatic(projectId, uri, "in", limit);
    return this.links(projectId, "target_uri", uri, limit);
  }
  async outlinks(uri: string, projectId: string, limit = 50): Promise<LocalReferenceLink[]> {
    await this.refreshAutomatic(projectId, uri, "out", limit);
    return this.links(projectId, "source_uri", uri, limit);
  }
  private async bothDirections(uri: string, projectId: string, limit: number): Promise<[LocalReferenceLink[], LocalReferenceLink[]]> {
    await this.refreshAutomatic(projectId, uri, "both", limit);
    return Promise.all([this.links(projectId, "target_uri", uri, limit), this.links(projectId, "source_uri", uri, limit)]);
  }
  async related(uri: string, projectId: string, limit = 50): Promise<string[]> {
    const [inbound, outbound] = await this.bothDirections(uri, projectId, limit);
    return [...new Set([...inbound.map((edge) => edge.sourceUri), ...outbound.map((edge) => edge.targetUri)])].slice(0, limit);
  }
  async graph(uri: string, projectId: string, limit = 50): Promise<{ nodes: string[]; links: LocalReferenceLink[] }> {
    const [inbound, outbound] = await this.bothDirections(uri, projectId, limit);
    const links = [...inbound, ...outbound].slice(0, limit);
    return { nodes: [...new Set([uri, ...links.flatMap((edge) => [edge.sourceUri, edge.targetUri])])], links };
  }

  async captureSnippet(sourceUri: string, start: number, end: number, projectId: string): Promise<LocalReferenceResult> {
    if (parseLocalReferenceUri(sourceUri).kind !== "message") throw new Error("Snippet source must be a message.");
    const source = await this.service.resolve(sourceUri, projectId);
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > source.content.length || end - start > 4_000) {
      throw new Error("Snippet must be a bounded continuous selection.");
    }
    const quote = source.content.slice(start, end);
    const id = createHash("sha256").update(`${projectId}\0${sourceUri}\0${start}\0${end}\0${quote}`).digest("hex");
    this.open().prepare("INSERT OR IGNORE INTO ref_snippets(id,project_id,source_uri,start_offset,end_offset,quote) VALUES(?,?,?,?,?,?)")
      .run(id, projectId, sourceUri, start, end, quote);
    return { kind: "snippet", uri: localReferenceUri({ kind: "snippet", id }), label: quote.slice(0, 80), content: quote,
      projectId, threadId: source.threadId, messageId: source.messageId };
  }

  async captureQuote(sourceUri: string, quote: string, projectId: string): Promise<LocalReferenceResult> {
    if (!quote || quote.length > 4_000) throw new Error("Invalid quote selection.");
    const source = await this.service.resolve(sourceUri, projectId);
    const start = source.content.indexOf(quote);
    if (start < 0 || source.content.indexOf(quote, start + 1) >= 0) throw new Error("Quote must identify one continuous source span.");
    return await this.captureSnippet(sourceUri, start, start + quote.length, projectId);
  }

  async captureSelectionQuote(sourceUri: string, quote: string, projectId: string): Promise<LocalReferenceResult> {
    const text = quote.trim();
    if (!text || text.length > 4_000) throw new Error("Invalid quote selection.");
    if (parseLocalReferenceUri(sourceUri).kind !== "message") throw new Error("Snippet source must be a message.");
    const source = await this.service.resolve(sourceUri, projectId);
    const id = createHash("sha256").update(`${projectId}\0${sourceUri}\0-1\0-1\0${text}`).digest("hex");
    this.open().prepare("INSERT OR IGNORE INTO ref_snippets(id,project_id,source_uri,start_offset,end_offset,quote) VALUES(?,?,?,?,?,?)")
      .run(id, projectId, sourceUri, -1, -1, text);
    return { kind: "snippet", uri: localReferenceUri({ kind: "snippet", id }), label: text.slice(0, 80), content: text,
      projectId, threadId: source.threadId, messageId: source.messageId };
  }

  async createScratch(content: string, projectId: string, now = new Date(), ttlMs = 24 * 60 * 60_000): Promise<LocalReferenceResult> {
    await this.service.search("", projectId, "project", 1);
    if (!content.trim() || content.length > 4_000 || !Number.isInteger(ttlMs) || ttlMs < 1 || ttlMs > 30 * 86_400_000) {
      throw new Error("Invalid temporary reference.");
    }
    const id = randomUUID();
    this.open().prepare("INSERT INTO ref_scratch(id,project_id,content,expires_at) VALUES(?,?,?,?)")
      .run(id, projectId, content, new Date(now.getTime() + ttlMs).toISOString());
    return { kind: "scratch", uri: localReferenceUri({ kind: "scratch", id }), label: content.slice(0, 80), content, projectId };
  }

  async promoteScratch(uri: string, projectId: string): Promise<boolean> {
    const ref = parseLocalReferenceUri(uri);
    if (ref.kind !== "scratch") throw new Error("Reference is not temporary.");
    return this.open().prepare("UPDATE ref_scratch SET promoted=1 WHERE id=? AND project_id=? AND promoted=0")
      .run(ref.id, projectId).changes > 0;
  }

  async resolve(uri: string, projectId: string, now = new Date()): Promise<LocalReferenceResult> {
    const ref = parseLocalReferenceUri(uri);
    if (ref.kind === "snippet") {
      const row = this.open().prepare("SELECT source_uri,start_offset,end_offset,quote FROM ref_snippets WHERE id=? AND project_id=?")
        .get(ref.id, projectId) as { source_uri: string; start_offset: number; end_offset: number; quote: string } | undefined;
      if (!row) throw new LocalReferenceUnavailableError("Snippet is not available.");
      const source = await this.service.resolve(row.source_uri, projectId);
      if (row.start_offset !== -1 || row.end_offset !== -1) {
        if (row.start_offset < 0 || row.end_offset <= row.start_offset || source.content.slice(row.start_offset, row.end_offset) !== row.quote) {
          throw new LocalReferenceUnavailableError("Snippet source has changed.");
        }
      }
      return { kind: "snippet", uri, label: row.quote.slice(0, 80), content: row.quote,
        projectId, threadId: source.threadId, messageId: source.messageId };
    }
    if (ref.kind === "scratch") {
      const row = this.open().prepare("SELECT content,expires_at,promoted FROM ref_scratch WHERE id=? AND project_id=?")
        .get(ref.id, projectId) as { content: string; expires_at: string; promoted: number } | undefined;
      if (!row || (!row.promoted && Date.parse(row.expires_at) <= now.getTime())) throw new LocalReferenceUnavailableError("Temporary reference has expired or is unavailable.");
      return { kind: "scratch", uri, label: row.content.slice(0, 80), content: row.content, projectId };
    }
    throw new Error("Reference is not stored in the graph.");
  }

  async pin(uri: string, projectId: string): Promise<boolean> {
    await this.service.resolve(uri, projectId);
    return this.open().prepare("INSERT OR IGNORE INTO ref_pins(project_id,uri) VALUES(?,?)").run(projectId, uri).changes > 0;
  }
  unpin(uri: string, projectId: string): boolean {
    parseLocalReferenceUri(uri);
    return this.open().prepare("DELETE FROM ref_pins WHERE project_id=? AND uri=?").run(projectId, uri).changes > 0;
  }
  async pins(projectId: string, limit = 50, kind?: LocalReferenceKind, scope?: LocalReferenceSearchScope): Promise<LocalReferenceResult[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error("Invalid pin limit.");
    const rows = this.open().prepare("SELECT uri FROM ref_pins WHERE project_id=? ORDER BY uri LIMIT ?")
      .all(projectId, limit) as Array<{ uri: string }>;
    const results: LocalReferenceResult[] = [];
    for (const row of rows) {
      try {
        const ref = parseLocalReferenceUri(row.uri);
        if (kind && ref.kind !== kind) continue;
        if (scope && (ref.kind === "message" || ref.kind === "tool-call") && ref.threadId !== scope.sessionId) continue;
        if (scope && ref.kind === "snippet") {
          const source = this.open().prepare("SELECT source_uri FROM ref_snippets WHERE id=? AND project_id=?")
            .get(ref.id, projectId) as { source_uri: string } | undefined;
          if (!scope.sessionId || !source?.source_uri.startsWith(`${localReferenceUri({ kind: "thread", id: scope.sessionId })}/message/`)) continue;
        }
        results.push(await this.service.resolve(row.uri, projectId));
      } catch {}
    }
    return results;
  }

  async searchStored(query: string, projectId: string, kind: "snippet" | "scratch", limit = 30, now = new Date(), scope?: LocalReferenceSearchScope): Promise<LocalReferenceResult[]> {
    if (kind === "snippet" && scope && !scope.sessionId) return [];
    const table = kind === "snippet" ? "ref_snippets" : "ref_scratch";
    const field = kind === "snippet" ? "quote" : "content";
    let prefix: string | undefined;
    if (kind === "snippet" && scope?.sessionId) {
      try { prefix = `${localReferenceUri({ kind: "thread", id: scope.sessionId })}/message/`; }
      catch { return []; }
    }
    const filter = prefix === undefined ? "" : " AND substr(source_uri,1,?)=?";
    const rows = this.open().prepare(`SELECT id,${field} AS text FROM ${table} WHERE project_id=?${filter} ORDER BY id LIMIT 1000`)
      .all(...(prefix === undefined ? [projectId] : [projectId, prefix.length, prefix])) as Array<{ id: string; text: string }>;
    const results: LocalReferenceResult[] = [];
    for (const row of rows) {
      if (!row.text.toLocaleLowerCase().includes(query.toLocaleLowerCase())) continue;
      try { results.push(await this.resolve(localReferenceUri({ kind, id: row.id }), projectId, now)); }
      catch {}
      if (results.length >= limit) break;
    }
    return results;
  }
}
