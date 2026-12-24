import {
  existsSync,
  lstatSync,
  mkdirSync,
  statSync
} from "node:fs";
import path from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { getLoadablePath } from "sqlite-vec";
import { normalizeEmbedding } from "../../llm/embedding/vector.js";
import { AGENT_DATABASE_FILE } from "../../config/paths.js";
import { enableWal } from "../../utils/sqlite.js";

const sqliteBusyTimeoutMs = 5_000;
const maxSearchLimit = 100;

export interface MemoryVectorInput {
  entryId: string;
  revision: number;
  embedding: ArrayLike<number>;
}

const currentVectorIds = `SELECT v.memory_id FROM memory_embedding_versions v
  JOIN memories m ON m.id = v.memory_id AND m.revision = v.revision`;

export interface MemoryVectorSearchResult {
  entryId: string;
  similarity: number;
}

export interface MemoryVectorIndexStatus {
  active?: {
    modelFingerprint: string;
    dimensions: number;
    vectorCount: number;
    createdAt: string;
    completedAt: string;
  };
}

interface MemoryVectorIndexOpenOptions {
  readOnly?: boolean;
}

interface VectorRow {
  memory_id: unknown;
  embedding: unknown;
}

export class MemoryVectorIndex {
  readonly databasePath: string;
  private readonly database: DatabaseSync;
  private readonly vectorExtensionAvailable: boolean;
  private closed = false;
  private hasSchemaStmt: StatementSync | undefined;
  private readMetadataStmt: StatementSync | undefined;
  private readProjectionHeaderStmt: StatementSync | undefined;
  private countStmt: StatementSync | undefined;
  private isCurrentEntryStmt: StatementSync | undefined;
  private searchStmt: StatementSync | undefined;

  static openReadOnly(memoryRoot: string): MemoryVectorIndex | undefined {
    const resolvedRoot = path.resolve(memoryRoot);
    const databasePath = path.join(resolvedRoot, AGENT_DATABASE_FILE);
    if (!existsSync(databasePath)) return undefined;
    const index = new MemoryVectorIndex(resolvedRoot, { readOnly: true });
    let hasSchema: boolean;
    try {
      hasSchema = index.hasSchema();
    } catch (error) {
      try { index.close(); } catch {}
      throw error;
    }
    if (!hasSchema) {
      index.close();
      return undefined;
    }
    return index;
  }

  constructor(memoryRoot: string, options: MemoryVectorIndexOpenOptions = {}) {
    const resolvedRoot = path.resolve(memoryRoot);
    if (!options.readOnly) mkdirSync(resolvedRoot, { recursive: true });
    this.databasePath = path.join(resolvedRoot, AGENT_DATABASE_FILE);
    assertSafeDatabaseFile(this.databasePath);
    this.database = new DatabaseSync(this.databasePath, {
      timeout: sqliteBusyTimeoutMs,
      enableForeignKeyConstraints: true,
      readOnly: options.readOnly,
      allowExtension: true
    });
    try {
      this.vectorExtensionAvailable = loadVectorExtension(this.database);
      if (!options.readOnly) this.migrate();
    } catch (error) {
      this.database.close();
      throw error;
    }
  }

  replaceAll(
    modelFingerprint: string,
    dimensions: number,
    inputs: readonly MemoryVectorInput[],
    storedModelId?: string
  ): void {
    this.assertOpen();
    validateFingerprint(modelFingerprint);
    if (storedModelId !== undefined) validateFingerprint(storedModelId);
    validateDimensions(dimensions);
    const prepared = prepareInputs(inputs, dimensions);
    if (!this.vectorExtensionAvailable) throw new Error("SQLite vector extension is unavailable.");
    const now = new Date().toISOString();
    this.transaction(() => {
      const activeCount = this.database.prepare("SELECT COUNT(*) AS count FROM memories").get()?.count;
      if (activeCount !== prepared.length || prepared.some((input) => !this.isCurrentEntry(input))) {
        throw new Error("Memory changed before embedding projection commit.");
      }
      this.ensureVectorTable(dimensions);
      this.database.exec("DELETE FROM memory_embeddings");
      this.database.exec("DELETE FROM memory_embedding_versions");
      this.insertVectors(prepared);
      this.writeMetadata({
        embedding_model: modelFingerprint,
        embedding_dimensions: String(dimensions),
        embedding_created_at: now,
        embedding_completed_at: now
      });
      if (storedModelId !== undefined) this.writeMetadata({ embedding_model_id: storedModelId });
      else this.database.prepare("DELETE FROM memory_metadata WHERE key = ?").run("embedding_model_id");
    });
  }

  clearEmptyProjection(storedModelId?: string): void {
    this.assertOpen();
    if (storedModelId !== undefined) validateFingerprint(storedModelId);
    if (!this.vectorExtensionAvailable) throw new Error("SQLite vector extension is unavailable.");
    this.transaction(() => {
      if (this.database.prepare("SELECT id FROM memories LIMIT 1").get() !== undefined) {
        throw new Error("Memory changed before embedding projection commit.");
      }
      this.database.exec("DELETE FROM memory_embeddings");
      this.database.exec("DELETE FROM memory_embedding_versions");
      this.database.prepare("DELETE FROM memory_metadata WHERE key IN (?, ?, ?, ?)")
        .run("embedding_model", "embedding_dimensions", "embedding_created_at", "embedding_completed_at");
      if (storedModelId !== undefined) this.writeMetadata({ embedding_model_id: storedModelId });
      else this.database.prepare("DELETE FROM memory_metadata WHERE key = ?").run("embedding_model_id");
    });
  }

  storedModelId(): string | null {
    this.assertOpen();
    if (!this.hasSchema()) return null;
    return this.readMetadata("embedding_model_id") ?? null;
  }

  upsertActiveVectors(
    modelFingerprint: string,
    dimensions: number,
    inputs: readonly MemoryVectorInput[]
  ): boolean {
    this.assertOpen();
    validateFingerprint(modelFingerprint);
    validateDimensions(dimensions);
    const prepared = prepareInputs(inputs, dimensions);
    if (!this.vectorExtensionAvailable) return false;
    return this.transaction(() => {
      const active = this.status().active;
      if (!active || active.modelFingerprint !== modelFingerprint || active.dimensions !== dimensions) return false;
      const current = prepared.filter((input) => this.isCurrentEntry(input));
      const remove = this.database.prepare("DELETE FROM memory_embeddings WHERE memory_id = ?");
      for (const input of current) remove.run(input.entryId);
      this.insertVectors(current);
      this.writeMetadata({ embedding_completed_at: new Date().toISOString() });
      return true;
    });
  }

  removeEntries(entryIds: readonly string[]): void {
    this.assertOpen();
    if (!this.vectorExtensionAvailable) return;
    const ids = uniqueEntryIds(entryIds);
    if (!ids.length || !this.hasSchema()) return;
    this.transaction(() => {
      const remove = this.database.prepare("DELETE FROM memory_embeddings WHERE memory_id = ?");
      const removeVersion = this.database.prepare("DELETE FROM memory_embedding_versions WHERE memory_id = ?");
      for (const id of ids) { remove.run(id); removeVersion.run(id); }
    });
  }

  search(
    query: ArrayLike<number>,
    options: {
      modelFingerprint: string;
      limit?: number;
      minimumSimilarity?: number;
      entryIds?: ReadonlySet<string>;
    }
  ): MemoryVectorSearchResult[] {
    this.assertOpen();
    const limit = options.limit ?? 20;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > maxSearchLimit) {
      throw new Error(`Memory vector search limit must be between 1 and ${String(maxSearchLimit)}.`);
    }
    const minimumSimilarity = options.minimumSimilarity ?? -1;
    if (!Number.isFinite(minimumSimilarity) || minimumSimilarity < -1 || minimumSimilarity > 1) {
      throw new Error("Memory vector similarity threshold must be between -1 and 1.");
    }
    const active = this.status().active;
    if (!active || active.modelFingerprint !== options.modelFingerprint || active.dimensions !== query.length) return [];
    if (!this.vectorExtensionAvailable) return [];
    const normalizedQuery = normalizeEmbedding(query);
    const queryBytes = float32Bytes(normalizedQuery);
    const entryIdsJson = options.entryIds ? JSON.stringify([...options.entryIds]) : null;
    // for a different dimension. vec0 accepts raw little-endian Float32 BLOBs directly.
    this.searchStmt ??= this.database.prepare(
      `SELECT memory_id, CASE
         WHEN (SELECT value FROM memory_metadata WHERE key = 'embedding_model') = ?
           AND length(embedding) = ?
         THEN 1 - vec_distance_cosine(embedding, ?)
       END AS similarity
       FROM memory_embeddings
       WHERE similarity >= ?
         AND memory_id IN (${currentVectorIds})
         AND (? IS NULL OR memory_id IN (SELECT value FROM json_each(?)))
       ORDER BY similarity DESC, memory_id ASC
       LIMIT ?`
    );
    const rows = this.searchStmt.all(
      options.modelFingerprint,
      active.dimensions * 4,
      queryBytes,
      minimumSimilarity,
      entryIdsJson,
      entryIdsJson,
      limit
    ) as unknown as Array<{ memory_id?: unknown; similarity?: unknown }>;
    return rows.flatMap((row) => {
      const entryId = typeof row.memory_id === "string" ? row.memory_id : undefined;
      const similarity = typeof row.similarity === "number" ? row.similarity : Number(row.similarity);
      return entryId !== undefined && Number.isFinite(similarity) ? [{ entryId, similarity }] : [];
    });
  }

  listActiveEmbeddings(options: {
    modelFingerprint: string;
    entryIds?: ReadonlySet<string>;
  }): Array<{ entryId: string; embedding: Float32Array }> {
    this.assertOpen();
    const active = this.status().active;
    if (!active || active.modelFingerprint !== options.modelFingerprint || !this.vectorExtensionAvailable) return [];
    const entryIds = options.entryIds ? JSON.stringify([...options.entryIds]) : null;
    const rows = this.database.prepare(
      `SELECT memory_id, embedding FROM memory_embeddings WHERE memory_id IN (${currentVectorIds})
       AND (? IS NULL OR memory_id IN (SELECT value FROM json_each(?)))
       AND (SELECT value FROM memory_metadata WHERE key = 'embedding_model') = ?
       AND length(embedding) = ? ORDER BY memory_id ASC`
    ).all(entryIds, entryIds, options.modelFingerprint, active.dimensions * 4) as unknown as VectorRow[];
    const embeddings: Array<{ entryId: string; embedding: Float32Array }> = [];
    for (const row of rows) {
      const entryId = stringValue(row.memory_id, "memory entry");
      if (options.entryIds && !options.entryIds.has(entryId)) continue;
      try {
        embeddings.push({ entryId, embedding: decodeEmbedding(row.embedding, active.dimensions) });
      } catch {}
    }
    return embeddings;
  }

  status(entryIds?: ReadonlySet<string>): MemoryVectorIndexStatus {
    this.assertOpen();
    const header = this.activeProjectionHeader();
    if (!header) return {};
    const scope = entryIds === undefined ? null : JSON.stringify([...entryIds]);
    this.countStmt ??= this.database.prepare(
      `SELECT COUNT(*) AS count FROM memory_embeddings WHERE memory_id IN (${currentVectorIds})
        AND (? IS NULL OR memory_id IN (SELECT value FROM json_each(?)))`
    );
    const vectorCount = nonNegativeInteger(
      (this.countStmt.get(scope, scope) as { count?: unknown } | undefined)?.count,
      "vector count"
    );
    return { active: { ...header, vectorCount } };
  }

  private activeProjectionHeader(): { modelFingerprint: string; dimensions: number; createdAt: string; completedAt: string } | undefined {
    if (!this.hasSchema()) return undefined;
    this.readProjectionHeaderStmt ??= this.database.prepare(
      "SELECT key, value FROM memory_metadata WHERE key IN ('embedding_model', 'embedding_dimensions', 'embedding_created_at', 'embedding_completed_at')"
    );
    const rows = this.readProjectionHeaderStmt.all() as Array<{ key?: unknown; value?: unknown }>;
    let model: string | undefined;
    let storedDimensions: number | undefined;
    let createdAt: string | undefined;
    let completedAt: string | undefined;
    for (const row of rows) {
      if (typeof row.value !== "string" || !row.value) continue;
      if (row.key === "embedding_model") model = row.value;
      else if (row.key === "embedding_dimensions") {
        const parsed = Number(row.value);
        if (Number.isSafeInteger(parsed) && parsed > 0) storedDimensions = parsed;
      } else if (row.key === "embedding_created_at") createdAt = row.value;
      else if (row.key === "embedding_completed_at") completedAt = row.value;
    }
    const dimensions = storedDimensions ?? this.readDimensions();
    if (!model || !dimensions || !createdAt || !completedAt) return undefined;
    return { modelFingerprint: model, dimensions, createdAt, completedAt };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.database.close();
  }

  private migrate(): void {
    enableWal(this.database);
    this.database.exec("PRAGMA synchronous = NORMAL;");
    this.transaction(() => {
      this.database.exec(`
        CREATE TABLE IF NOT EXISTS memory_metadata (
          key TEXT PRIMARY KEY NOT NULL,
          value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS memory_embedding_versions (
          memory_id TEXT PRIMARY KEY NOT NULL,
          revision INTEGER NOT NULL
        );
        DROP TABLE IF EXISTS memory_vectors;
        DROP TABLE IF EXISTS memory_vector_entry_states;
        DROP TABLE IF EXISTS memory_vector_generations;
        DROP TABLE IF EXISTS memory_vector_meta;
      `);
      if (this.vectorExtensionAvailable) this.ensureVectorTable(this.readDimensions() ?? 384);
    });
  }

  private ensureVectorTable(dimensions: number): void {
    if (!this.vectorExtensionAvailable) throw new Error("SQLite vector extension is unavailable.");
    validateDimensions(dimensions);
    const current = this.readDimensions();
    if (this.hasSchema() && current === dimensions) return;
    if (this.hasSchema()) {
      this.database.exec("DROP TABLE IF EXISTS memory_embeddings");
      this.searchStmt = undefined;
      this.countStmt = undefined;
    }
    this.database.exec(`CREATE VIRTUAL TABLE memory_embeddings USING vec0(memory_id TEXT PRIMARY KEY, embedding FLOAT[${String(dimensions)}])`);
    this.writeMetadata({ embedding_dimensions: String(dimensions) });
  }

  private insertVectors(inputs: readonly PreparedVectorInput[]): void {
    const insert = this.database.prepare("INSERT INTO memory_embeddings (memory_id, embedding) VALUES (?, ?)");
    const version = this.database.prepare("INSERT INTO memory_embedding_versions (memory_id, revision) VALUES (?, ?) ON CONFLICT(memory_id) DO UPDATE SET revision = excluded.revision");
    for (const input of inputs) {
      insert.run(input.entryId, float32Bytes(input.embedding));
      version.run(input.entryId, input.revision);
    }
  }

  private isCurrentEntry(input: PreparedVectorInput): boolean {
    this.isCurrentEntryStmt ??= this.database.prepare("SELECT revision FROM memories WHERE id = ?");
    const current = this.isCurrentEntryStmt.get(input.entryId);
    return current?.revision === input.revision;
  }

  private writeMetadata(values: Record<string, string>): void {
    const statement = this.database.prepare(
      "INSERT INTO memory_metadata (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
    );
    for (const [key, value] of Object.entries(values)) statement.run(key, value);
  }

  private readMetadata(key: string): string | undefined {
    this.readMetadataStmt ??= this.database.prepare("SELECT value FROM memory_metadata WHERE key = ?");
    const row = this.readMetadataStmt.get(key) as { value?: unknown } | undefined;
    return typeof row?.value === "string" && row.value ? row.value : undefined;
  }

  private readDimensions(): number | undefined {
    const stored = Number(this.readMetadata("embedding_dimensions"));
    if (Number.isSafeInteger(stored) && stored > 0) return stored;
    const table = this.database.prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'memory_embeddings'"
    ).get() as { sql?: unknown } | undefined;
    const match = typeof table?.sql === "string" ? /FLOAT\[(\d+)\]/u.exec(table.sql) : undefined;
    return match?.[1] ? Number(match[1]) : undefined;
  }

  private hasSchema(): boolean {
    this.hasSchemaStmt ??= this.database.prepare(
      "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name IN ('memory_embeddings', 'memory_embedding_versions', 'memories')"
    );
    return this.hasSchemaStmt.get()?.count === 3;
  }

  private transaction<T>(execute: () => T): T {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const result = execute();
      this.database.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        this.database.exec("ROLLBACK");
      } catch {}
      throw error;
    }
  }

  private assertOpen(): void {
    if (this.closed) throw new Error("Memory vector index is closed.");
  }
}

interface PreparedVectorInput {
  entryId: string;
  revision: number;
  embedding: Float32Array;
}

function float32Bytes(vector: Float32Array): Uint8Array {
  return new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength);
}

function prepareInputs(inputs: readonly MemoryVectorInput[], dimensions: number): PreparedVectorInput[] {
  const unique = new Map<string, PreparedVectorInput>();
  for (const input of inputs) {
    validateIdentifier(input.entryId, "memory entry");
    nonNegativeInteger(input.revision, "memory revision");
    if (input.embedding.length !== dimensions) throw new Error(`Memory vector for ${input.entryId} has an incompatible dimension.`);
    unique.set(input.entryId, { entryId: input.entryId, revision: input.revision, embedding: normalizeEmbedding(input.embedding) });
  }
  return [...unique.values()];
}

function decodeEmbedding(value: unknown, dimensions: number): Float32Array {
  if (value instanceof Uint8Array && value.byteLength === dimensions * 4) {
    const buffer = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    const embedding = new Float32Array(dimensions);
    for (let index = 0; index < dimensions; index += 1) embedding[index] = buffer.readFloatLE(index * 4);
    return normalizeEmbedding(embedding);
  }
  if (Array.isArray(value) && value.length === dimensions) return normalizeEmbedding(value);
  if (typeof value === "string") {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed) && parsed.length === dimensions) return normalizeEmbedding(parsed);
  }
  throw new Error("Memory vector has an invalid format.");
}

function assertSafeDatabaseFile(databasePath: string): void {
  if (!existsSync(databasePath)) return;
  const link = lstatSync(databasePath);
  if (!link.isFile() || link.isSymbolicLink()) throw new Error("Memory database must be a regular file.");
  if (statSync(databasePath).nlink !== 1) throw new Error("Memory database must not be hard-linked.");
}

function uniqueEntryIds(values: readonly string[]): string[] {
  const ids = [...new Set(values)];
  for (const id of ids) validateIdentifier(id, "memory entry");
  return ids;
}

function stringValue(value: unknown, label: string): string {
  if (typeof value !== "string" || !value) throw new Error(`Invalid ${label}.`);
  return value;
}

function nonNegativeInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new Error(`Invalid ${label}.`);
  return value;
}

function validateFingerprint(value: string): void {
  if (!value.trim() || value.length > 256) throw new Error("Embedding model fingerprint is invalid.");
}

function validateDimensions(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1 || value > 65_536) throw new Error("Embedding dimensions are invalid.");
}

function validateIdentifier(value: string, label: string): void {
  if (!value.trim() || value.length > 512 || value.includes("\0")) throw new Error(`Invalid ${label} identifier.`);
}

function loadVectorExtension(database: DatabaseSync): boolean {
  try {
    let extensionPath = getLoadablePath();
    const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
    if (process.versions.electron && resources && path.isAbsolute(resources) && path.isAbsolute(extensionPath)) {
      const relative = path.relative(path.join(resources, "app.asar"), extensionPath);
      if (relative && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) {
        extensionPath = path.join(resources, "app.asar.unpacked", relative);
      }
    }
    database.loadExtension(extensionPath);
    return true;
  } catch {
    return false;
  }
}
