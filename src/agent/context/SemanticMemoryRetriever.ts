import type { EmbeddingModelRuntime } from "../../llm/embedding/types.js";
import { redactSecrets } from "../../utils/secrets.js";
import { perfNow, recordPerfPhase } from "../../observability/perfTiming.js";
import { type MemoryVectorIndexStatus, type MemoryVectorSearchResult } from "./MemoryVectorIndex.js";
import { entryMatchesMemorySearchScope } from "./memoryFormat.js";
import type {
  MemoryEntriesResult,
  MemoryEntry,
  MemoryMatch,
  MemoryRecallReport,
  MemorySearchResult
} from "./memoryTypes.js";

export type MemoryRecallDegraded = NonNullable<MemoryRecallReport["degraded"]>;

const queryRewriteTimeoutMs = 3_000;
const defaultRecallMaxChars = 12_000;

export interface MemorySearchStore {
  listMemoryEntries(options?: { includeArchived?: boolean; signal?: AbortSignal }): Promise<MemoryEntriesResult>;
  getEntry?(id: string, options?: { activeOnly?: boolean; signal?: AbortSignal }): Promise<MemoryEntry | undefined>;
  recordRecallUsage(ids: string[], options?: { signal?: AbortSignal; now?: Date }): Promise<void>;
}

export interface MemoryVectorSearchIndex {
  status(): MemoryVectorIndexStatus;
  search(
    query: ArrayLike<number>,
    options: {
      modelFingerprint: string;
      limit?: number;
      minimumSimilarity?: number;
      entryIds?: ReadonlySet<string>;
    }
  ): MemoryVectorSearchResult[];
  close?(): void;
}

export interface SemanticMemoryRetrieverOptions {
  workspaceRoot?: string;
  localMemory: MemorySearchStore;
  getEmbeddingRuntime: () => Promise<EmbeddingModelRuntime | undefined>;
  getReadOnlyVectorIndex: () => MemoryVectorSearchIndex | undefined;
  getThreshold: (fingerprint: string, recommended: number) => number;
  rewriteQuery?: (query: string, signal?: AbortSignal, options?: { awaitModelSettlementOnAbort: boolean }) => Promise<string>;
  queryRewriteEnabled?: () => boolean;
  allowEntry?: (entry: MemoryEntry) => boolean;
  closeVectorIndex?: boolean;
}

export interface SemanticMemoryRankingInput {
  entries: readonly MemoryEntry[];
  vectorRanking: readonly { entryId: string; similarity: number }[];
  semanticAvailable: boolean;
  automatic?: boolean;
  degraded?: MemoryRecallDegraded;
  paths?: ReadonlyMap<string, string>;
  limit: number;
  maxChars: number;
}

export class SemanticMemoryRetriever {
  private vectorIndex: MemoryVectorSearchIndex | undefined;

  constructor(private readonly options: SemanticMemoryRetrieverOptions) {}

  async retrieve(
    query: string,
    _paths: string[],
    options: {
      limit: number;
      threshold?: number;
      rewriteQuery?: boolean;
      maxChars?: number;
      signal?: AbortSignal;
      automatic?: boolean;
      allowEntry?: (entry: MemoryEntry) => boolean;
      tags?: string[];
      threadId?: string;
      userId?: string;
      userIds?: string[];
    }
  ): Promise<MemorySearchResult> {
    options.signal?.throwIfAborted();
    const listPerfStartedAt = perfNow();
    const snapshot = await this.options.localMemory.listMemoryEntries({ signal: options.signal });
    recordPerfPhase("memory.listEntries", listPerfStartedAt, undefined, this.options.workspaceRoot);
    options.signal?.throwIfAborted();
    const safeQuery = redactSecrets(query).trim();
    if (!snapshot.entries.length || options.limit < 1) return {
      ...emptySearchResult(snapshot), originalQuery: safeQuery
    };
    const eligibleEntryIds = new Set(snapshot.entries.filter((entry) => entryMatchesMemorySearchScope(entry, options)
        && (this.options.allowEntry?.(entry) ?? true)
        && (options.allowEntry?.(entry) ?? true)).map((entry) => entry.id));
    options.signal?.throwIfAborted();
    if (eligibleEntryIds.size === 0) return {
      ...emptySearchResult(snapshot), originalQuery: safeQuery
    };
    const semanticPerfStartedAt = perfNow();
    const semantic = await this.semanticSearch(safeQuery, options.limit, options.signal, options.threshold, options.rewriteQuery,
      eligibleEntryIds, options.automatic !== true);
    recordPerfPhase("memory.semantic", semanticPerfStartedAt, { available: semantic.available }, this.options.workspaceRoot);
    options.signal?.throwIfAborted();
    const byId = new Map(snapshot.entries.map((entry) => [entry.id, entry]));
    let selected = semantic.results.filter(({ entryId }) => {
      const entry = byId.get(entryId);
      return entry !== undefined
        && entryMatchesMemorySearchScope(entry, options)
        && (this.options.allowEntry?.(entry) ?? true)
        && (options.allowEntry?.(entry) ?? true);
    });
    options.signal?.throwIfAborted();
    if (selected.length) {
      const memory = this.options.localMemory;
      const currentEntries = memory.getEntry
        ? await Promise.all(selected.map(({ entryId }) => memory.getEntry!(entryId, { activeOnly: true, signal: options.signal })))
        : (await memory.listMemoryEntries({ signal: options.signal })).entries;
      options.signal?.throwIfAborted();
      const currentById = new Map(currentEntries.flatMap((entry) => entry === undefined ? [] : [[entry.id, entry] as const]));
      selected = selected.filter(({ entryId }) => {
        const current = currentById.get(entryId);
        return current !== undefined && current.archivedAt === undefined && current.revision === byId.get(entryId)!.revision;
      });
    }
    options.signal?.throwIfAborted();
    if (selected.length) await this.options.localMemory.recordRecallUsage(selected.map(({ entryId }) => entryId), { signal: options.signal });
    options.signal?.throwIfAborted();

    return {
      ...rankSemanticMemory({
        entries: selected.map(({ entryId }) => byId.get(entryId)!),
        vectorRanking: selected,
        semanticAvailable: semantic.available,
        automatic: options.automatic,
        degraded: !semantic.available && safeQuery.length > 0
          ? semantic.degraded ?? "no_vector_index"
          : undefined,
        paths: new Map(Object.entries(snapshot.paths ?? {})),
        limit: options.limit,
        maxChars: options.maxChars ?? defaultRecallMaxChars
      }, snapshot.storeRevision),
      originalQuery: safeQuery,
      rewrittenQuery: semantic.rewrittenQuery
    };
  }

  private async rewrite(query: string, signal?: AbortSignal, awaitModelSettlementOnAbort = true): Promise<string> {
    signal?.throwIfAborted();
    if (!query || !this.options.rewriteQuery) return query;
    const timeout = AbortSignal.timeout(queryRewriteTimeoutMs);
    const rewriteSignal = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
    const startedAt = perfNow();
    try {
      const operation = this.options.rewriteQuery(query, rewriteSignal, { awaitModelSettlementOnAbort });
      const rewritten = (await (awaitModelSettlementOnAbort ? operation : raceWithAbort(operation, rewriteSignal)))
        .trim().replace(/\s+/gu, " ").slice(0, 1_000);
      rewriteSignal.throwIfAborted();
      signal?.throwIfAborted();
      return rewritten || query;
    } catch {
      signal?.throwIfAborted();
      return query;
    } finally {
      recordPerfPhase("memory.rewrite", startedAt, undefined, this.options.workspaceRoot);
    }
  }

  async recordRecallUsage(ids: string[], options: { signal?: AbortSignal; now?: Date } = {}): Promise<void> {
    const uniqueIds = [...new Set(ids)];
    if (!uniqueIds.length) return;
    await this.options.localMemory.recordRecallUsage(uniqueIds, options);
  }

  close(): void {
    if (this.options.closeVectorIndex === false) return;
    this.vectorIndex?.close?.();
    this.vectorIndex = undefined;
  }

  private async semanticSearch(
    query: string,
    limit: number,
    signal?: AbortSignal,
    thresholdOverride?: number,
    rewriteOverride?: boolean,
    entryIds?: ReadonlySet<string>,
    awaitRewriteSettlementOnAbort = true
  ): Promise<{ available: boolean; results: MemoryVectorSearchResult[]; rewrittenQuery?: string; degraded?: MemoryRecallDegraded }> {
    signal?.throwIfAborted();
    if (!query) return { available: false, results: [] };
    let rewritten = query;
    let rewrittenQuery: string | undefined;
    let failureReason: MemoryRecallDegraded = "no_vector_index";
    try {
      const index = this.vectorIndex ?? this.options.getReadOnlyVectorIndex();
      signal?.throwIfAborted();
      if (!index) return { available: false, results: [], degraded: "no_vector_index" };
      this.vectorIndex = index;
      const active = index.status().active;
      signal?.throwIfAborted();
      if (!active || active.vectorCount < 1) return { available: false, results: [], degraded: "no_vector_index" };
      failureReason = "no_embedding_runtime";
      const runtime = await this.options.getEmbeddingRuntime();
      signal?.throwIfAborted();
      if (!runtime) return { available: false, results: [], degraded: "no_embedding_runtime" };
      if (
        active.modelFingerprint !== runtime.descriptor.fingerprint
        || (runtime.descriptor.dimensions !== undefined && active.dimensions !== runtime.descriptor.dimensions)
      ) return { available: false, results: [], degraded: "model_mismatch" };
      signal?.throwIfAborted();
      if (rewriteOverride ?? this.options.queryRewriteEnabled?.() ?? true) {
        rewritten = await this.rewrite(query, signal, awaitRewriteSettlementOnAbort);
        rewrittenQuery = rewritten;
      }
      signal?.throwIfAborted();
      const embedded = await runtime.embed({ texts: [rewritten], inputType: "query", signal });
      signal?.throwIfAborted();
      const queryVector = embedded.embeddings[0];
      if (!queryVector || embedded.embeddings.length !== 1 || embedded.fingerprint !== runtime.descriptor.fingerprint) {
        return { available: false, results: [], degraded: "no_embedding_runtime" };
      }
      if (active.dimensions !== embedded.dimensions) return { available: false, results: [], rewrittenQuery, degraded: "model_mismatch" };

      const threshold = thresholdOverride ?? this.options.getThreshold(
        runtime.descriptor.fingerprint,
        runtime.descriptor.recommendedThreshold
      );
      failureReason = "no_vector_index";
      const results = index.search(queryVector, {
        modelFingerprint: runtime.descriptor.fingerprint,
        limit,
        minimumSimilarity: threshold,
        entryIds
      });
      signal?.throwIfAborted();
      return { available: true, rewrittenQuery, results };
    } catch (error) {
      signal?.throwIfAborted();
      void error;
      return { available: false, results: [], rewrittenQuery, degraded: failureReason };
    }
  }
}

export function rankSemanticMemory(input: SemanticMemoryRankingInput, storeRevision = 0): MemorySearchResult {
  const entries = new Map(input.entries.map((entry) => [entry.id, entry]));
  const scores = new Map<string, number>();
  if (!input.semanticAvailable) return emptyRankedMemoryResult(storeRevision, input.degraded);
  for (const candidate of input.vectorRanking) {
    if (entries.has(candidate.entryId)) scores.set(candidate.entryId, candidate.similarity);
  }

  const ranked = [...scores].map(([id, score]) => ({ entry: entries.get(id)!, score })).sort((left, right) => (
    right.score - left.score
    || (input.automatic === true
      ? left.entry.id.localeCompare(right.entry.id)
      : right.entry.importance - left.entry.importance
        || right.entry.updatedAt.localeCompare(left.entry.updatedAt)
        || left.entry.id.localeCompare(right.entry.id))
  ));

  const omitted: MemoryRecallReport["omitted"] = [];
  const matches: MemoryMatch[] = [];
  let usedChars = 0;
  let budgetOmitted = 0;
  for (const { entry, score } of ranked) {
    const excerpt = entry.content;
    const chars = excerpt.length + 5;
    const reason = matches.length >= input.limit
      ? "entry_limit" as const
      : usedChars + chars > Math.max(0, input.maxChars)
        ? "budget" as const
        : undefined;
    if (reason) {
      omitted.push({ id: entry.id, reason });
      if (reason === "budget") budgetOmitted += 1;
      continue;
    }
    usedChars += chars;
    matches.push({
      entry,
      path: input.paths?.get(entry.id) ?? "memory://" + entry.id,
      excerpt,
      score
    });
  }

  return {
    matches,
    storeRevision,
    report: {
      omitted,
      budgetOmission: budgetOmitted > 0
        ? { maxChars: Math.max(0, input.maxChars), usedChars, omitted: budgetOmitted }
        : undefined,
      degraded: input.degraded
    }
  };
}

function emptyRankedMemoryResult(storeRevision: number, degraded?: MemoryRecallDegraded): MemorySearchResult {
  return {
    matches: [],
    storeRevision,
    report: { omitted: [], budgetOmission: undefined, degraded }
  };
}

function emptySearchResult(snapshot: MemoryEntriesResult): MemorySearchResult {
  return {
    matches: [],
    storeRevision: snapshot.storeRevision,
    report: { omitted: [], budgetOmission: undefined }
  };
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = (): void => {
      signal.removeEventListener("abort", abort);
      reject(signal.reason);
    };
    void promise.then((value) => {
      signal.removeEventListener("abort", abort);
      resolve(value);
    }, (error: unknown) => {
      signal.removeEventListener("abort", abort);
      reject(error);
    });
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
}
