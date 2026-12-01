import type {
  EmbeddingModelDescriptor,
  EmbeddingModelRef,
  EmbeddingModelRuntime,
  LocalEmbeddingDownloadProgress,
  LocalEmbeddingModelId,
  LocalEmbeddingModelStatus
} from "../../llm/embedding/types.js";
import type { LocalEmbeddingManager } from "../../llm/embedding/LocalEmbeddingRuntime.js";
import { cosineSimilarity } from "../../llm/embedding/vector.js";
import type { MemoryEntry } from "./memoryTypes.js";
import type { MemorySimilarityPair, MemorySimilarityScan } from "./memoryTypes.js";
import type { LocalMemory } from "./LocalMemory.js";
import {
  MemoryVectorIndex,
  type MemoryVectorIndexStatus
} from "./MemoryVectorIndex.js";

const rebuildBatchSize = 64;

export type MemoryEmbeddingOperationStatus =
  | {
      kind: "download";
      state: "running" | "completed" | "cancelled" | "failed";
      model: LocalEmbeddingModelId;
      startedAt: string;
      updatedAt: string;
      progress?: LocalEmbeddingDownloadProgress;
      error?: string;
    }
  | {
      kind: "rebuild";
      state: "running" | "completed" | "cancelled" | "failed";
      startedAt: string;
      updatedAt: string;
      processedEntries: number;
      totalEntries: number;
      error?: string;
    };

export interface MemoryEmbeddingRuntimeStatus {
  activeModel?: EmbeddingModelRef;
  models: EmbeddingModelDescriptor[];
  localModels: LocalEmbeddingModelStatus[];
  index: MemoryVectorIndexStatus;
  totalEntries: number;
  indexedEntries: number;
  pendingEntries: number;
  needsRebuild: boolean;
  operation?: MemoryEmbeddingOperationStatus;
  degradedReason?: string;
}

export interface MemoryEmbeddingServiceOptions {
  localMemory: Pick<LocalMemory, "listMemoryEntries" | "getOverview">;
  localManager: LocalEmbeddingManager;
  getVectorIndex: () => MemoryVectorIndex;
  getReadOnlyVectorIndex: () => MemoryVectorIndex | undefined;
  getActiveModel: () => EmbeddingModelRef | undefined;
  getConfiguredModel?: () => EmbeddingModelRef | undefined;
  getProviderModels: () => EmbeddingModelDescriptor[];
  getRuntime: () => Promise<EmbeddingModelRuntime | undefined>;
  getNeedsRebuild?: () => boolean;
  now?: () => Date;
}

export class MemoryEmbeddingService {
  private operation: MemoryEmbeddingOperationStatus | undefined;
  private downloadAbort: AbortController | undefined;
  private rebuildAbort: AbortController | undefined;
  private vectorIndexInstance: MemoryVectorIndex | undefined;

  constructor(private readonly options: MemoryEmbeddingServiceOptions) {}

  vectorIndex(): MemoryVectorIndex {
    this.vectorIndexInstance ??= this.options.getVectorIndex();
    return this.vectorIndexInstance;
  }

  embeddingRuntime(): Promise<EmbeddingModelRuntime | undefined> {
    return this.options.getRuntime();
  }

  storedModelId(): string | null {
    const index = this.vectorIndexInstance ?? this.options.getReadOnlyVectorIndex();
    if (index === undefined) return null;
    try {
      return index.storedModelId();
    } finally {
      if (index !== this.vectorIndexInstance) index.close();
    }
  }

  async status(): Promise<MemoryEmbeddingRuntimeStatus> {
    const [localModels, overview] = await Promise.all([
      this.options.localManager.list(),
      this.options.localMemory.getOverview()
    ]);
    const models = [
      ...localModels.map(({ descriptor, installed }) => ({ ...descriptor, installed })),
      ...this.options.getProviderModels()
    ];
    const activeModel = this.options.getActiveModel();
    const descriptor = activeModel === undefined
      ? undefined
      : models.find((candidate) => sameEmbeddingModel(candidate.ref, activeModel));
    let index: MemoryVectorIndexStatus;
    let indexAvailable = false;
    let statusIndex: MemoryVectorIndex | undefined;
    try {
      statusIndex = this.vectorIndexInstance ?? this.options.getReadOnlyVectorIndex();
      if (statusIndex === undefined) {
        index = {};
      } else {
        indexAvailable = true;
        index = statusIndex.status();
      }
    } catch (error) {
      return {
        activeModel,
        models,
        localModels,
        index: {},
        totalEntries: overview.entryCount,
        indexedEntries: 0,
        pendingEntries: overview.entryCount,
        needsRebuild: this.options.getNeedsRebuild?.() === true,
        operation: cloneOperation(this.operation),
        degradedReason: `向量索引不可用：${errorMessage(error)}`
      };
    } finally {
      if (statusIndex !== undefined && statusIndex !== this.vectorIndexInstance) statusIndex.close();
    }
    const activeMatches = descriptor !== undefined
      && index.active?.modelFingerprint === descriptor.fingerprint;
    const storedIndexedEntries = index.active?.vectorCount ?? 0;
    const indexedEntries = activeMatches ? Math.min(storedIndexedEntries, overview.entryCount) : 0;
    const pendingEntries = descriptor === undefined
      ? overview.entryCount
      : !indexAvailable
        ? overview.entryCount
        : Math.max(overview.entryCount - indexedEntries, 0);
    const needsRebuild = this.options.getNeedsRebuild?.() === true
      || (descriptor !== undefined && indexAvailable && index.active !== undefined && !activeMatches);
    return {
      activeModel,
      models,
      localModels,
      index,
      totalEntries: overview.entryCount,
      indexedEntries,
      pendingEntries,
      needsRebuild,
      operation: cloneOperation(this.operation),
      degradedReason: degradedReason(
        activeModel,
        descriptor,
        index,
        indexedEntries,
        pendingEntries,
        overview.entryCount,
        needsRebuild
      )
    };
  }

  async download(model: LocalEmbeddingModelId, signal?: AbortSignal): Promise<void> {
    this.assertNoRunningOperation("下载本地 Embedding 模型");
    const controller = new AbortController();
    this.downloadAbort = controller;
    const combined = signal === undefined ? controller.signal : AbortSignal.any([signal, controller.signal]);
    const startedAt = this.now();
    this.operation = {
      kind: "download",
      state: "running",
      model,
      startedAt,
      updatedAt: startedAt
    };
    try {
      await this.options.localManager.download(model, {
        signal: combined,
        onProgress: (progress) => {
          this.operation = {
            kind: "download",
            state: "running",
            model,
            startedAt,
            updatedAt: this.now(),
            progress: { ...progress }
          };
        }
      });
      this.operation = {
        kind: "download",
        state: "completed",
        model,
        startedAt,
        updatedAt: this.now(),
        progress: { model, status: "ready", progress: 1 }
      };
    } catch (error) {
      const cancelled = combined.aborted;
      this.operation = {
        kind: "download",
        state: cancelled ? "cancelled" : "failed",
        model,
        startedAt,
        updatedAt: this.now(),
        error: cancelled ? undefined : errorMessage(error)
      };
      throw error;
    } finally {
      if (this.downloadAbort === controller) this.downloadAbort = undefined;
    }
  }

  cancelDownload(model: LocalEmbeddingModelId): boolean {
    if (this.operation?.kind !== "download" || this.operation.state !== "running" || this.operation.model !== model) {
      return false;
    }
    this.downloadAbort?.abort(new DOMException("Embedding model download cancelled.", "AbortError"));
    return true;
  }

  async removeLocalModel(model: LocalEmbeddingModelId): Promise<{ filesDeleted: number; bytesFreed: number }> {
    this.assertNoRunningOperation("删除本地 Embedding 模型");
    const active = this.options.getActiveModel();
    return await this.options.localManager.remove(model, {
      activeModel: active?.kind === "local" ? active.model : undefined
    });
  }

  async rebuild(signal?: AbortSignal): Promise<void> {
    this.assertNoRunningOperation("重建记忆向量索引");
    const controller = new AbortController();
    this.rebuildAbort = controller;
    const combined = signal === undefined ? controller.signal : AbortSignal.any([signal, controller.signal]);
    const startedAt = this.now();
    let entries: MemoryEntry[] = [];
    let snapshotRevision = 0;
    const vectors: Array<{ entryId: string; revision: number; embedding: ArrayLike<number> }> = [];
    let dimensions: number | undefined;
    this.operation = {
      kind: "rebuild",
      state: "running",
      startedAt,
      updatedAt: startedAt,
      processedEntries: 0,
      totalEntries: 0
    };
    try {
      const snapshot = await this.options.localMemory.listMemoryEntries({ signal: combined });
      entries = snapshot.entries;
      snapshotRevision = snapshot.storeRevision;
      this.operation = { ...this.operation, totalEntries: entries.length };
      const runtime = await this.options.getRuntime();
      if (!runtime) throw new Error("尚未选择 Embedding 模型。");
      if (!entries.length) {
        dimensions = runtime.descriptor.dimensions;
      } else {
        for (let offset = 0; offset < entries.length; offset += rebuildBatchSize) {
          combined.throwIfAborted();
          const batch = entries.slice(offset, offset + rebuildBatchSize);
          const embedded = await runtime.embed({
            texts: batch.map((entry) => entry.content),
            inputType: "passage",
            signal: combined
          });
          if (embedded.fingerprint !== runtime.descriptor.fingerprint || embedded.embeddings.length !== batch.length) {
            throw new Error("Embedding 模型返回了不一致的指纹或向量数量。");
          }
          dimensions ??= embedded.dimensions;
          vectors.push(...batch.map((entry, index) => ({
            entryId: entry.id,
            revision: entry.revision,
            embedding: embedded.embeddings[index]!
          })));
          this.operation = {
            kind: "rebuild",
            state: "running",
            startedAt,
            updatedAt: this.now(),
            processedEntries: Math.min(entries.length, offset + batch.length),
            totalEntries: entries.length
          };
        }
        if (dimensions === undefined) throw new Error("记忆向量维度未确定。");
      }
      const latest = await this.options.localMemory.getOverview({ signal: combined });
      if (latest.storeRevision !== snapshotRevision) {
        throw new Error("记忆在向量索引重建期间发生变化，请稍后重试。");
      }
      combined.throwIfAborted();
      if (runtime.descriptor.ref.kind === "auto") throw new Error("Embedding 模型未解析为具体模型。");
      const storedModelId = runtime.descriptor.ref.model;
      if (dimensions !== undefined) {
        this.vectorIndex().replaceAll(runtime.descriptor.fingerprint, dimensions, vectors, storedModelId);
      } else {
        this.vectorIndex().clearEmptyProjection(storedModelId);
      }
      this.operation = {
        kind: "rebuild",
        state: "completed",
        startedAt,
        updatedAt: this.now(),
        processedEntries: entries.length,
        totalEntries: entries.length
      };
    } catch (error) {
      const cancelled = combined.aborted;
      this.operation = {
        kind: "rebuild",
        state: cancelled ? "cancelled" : "failed",
        startedAt,
        updatedAt: this.now(),
        processedEntries: this.operation?.kind === "rebuild" ? this.operation.processedEntries : 0,
        totalEntries: entries.length,
        error: cancelled ? undefined : errorMessage(error)
      };
      throw error;
    } finally {
      if (this.rebuildAbort === controller) this.rebuildAbort = undefined;
    }
  }

  async prepareSynthesis(content: string, signal?: AbortSignal): Promise<((entry: MemoryEntry) => void) | undefined> {
    signal?.throwIfAborted();
    const runtime = await this.options.getRuntime();
    if (!runtime) return undefined;
    const index = this.vectorIndex();
    const active = index.status().active;
    if (!active || active.modelFingerprint !== runtime.descriptor.fingerprint) return undefined;
    const embedded = await runtime.embed({ texts: [content], inputType: "passage", signal });
    signal?.throwIfAborted();
    const vector = embedded.embeddings[0];
    if (!vector || embedded.embeddings.length !== 1 || embedded.dimensions !== active.dimensions
      || embedded.fingerprint !== active.modelFingerprint
      || vector.length !== active.dimensions || !vector.every(Number.isFinite)) {
      throw new Error("Sleep synthesis embedding is invalid.");
    }
    return (entry) => {
      signal?.throwIfAborted();
      if (entry.content !== content) throw new Error("Sleep synthesis changed after embedding.");
      const current = index.status().active;
      if (!current || current.modelFingerprint !== active.modelFingerprint || current.dimensions !== active.dimensions) {
        throw new Error("Sleep synthesis embedding index changed.");
      }
      if (!index.upsertActiveVectors(embedded.fingerprint, active.dimensions, [{ entryId: entry.id, revision: entry.revision, embedding: vector }])) {
        throw new Error("Sleep synthesis embedding index changed.");
      }
      if (index.status(new Set([entry.id])).active?.vectorCount !== 1) {
        throw new Error("Sleep synthesis is no longer retrievable.");
      }
    };
  }

  async indexEntry(entry: MemoryEntry): Promise<void> {
    try {
      const runtime = await this.options.getRuntime();
      if (!runtime) return;
      const index = this.vectorIndex();
      const active = index.status().active;
      if (!active
        || active.modelFingerprint !== runtime.descriptor.fingerprint
        || (runtime.descriptor.dimensions !== undefined && active.dimensions !== runtime.descriptor.dimensions)) {
        await this.rebuild();
        return;
      }
      const embedded = await runtime.embed({ texts: [entry.content], inputType: "passage" });
      const vector = embedded.embeddings[0];
      if (!vector || embedded.fingerprint !== runtime.descriptor.fingerprint) {
        throw new Error("Embedding 模型没有返回可用的单条向量。");
      }
      const updated = index.upsertActiveVectors(embedded.fingerprint, active.dimensions, [{ entryId: entry.id, revision: entry.revision, embedding: vector }]);
      if (!updated) {
        await this.rebuild();
        return;
      }
    } catch {}
  }

  async findSimilarPairs(
    entries: readonly MemoryEntry[],
    minimumSimilarity: number,
    signal?: AbortSignal
  ): Promise<MemorySimilarityScan> {
    if (!Number.isFinite(minimumSimilarity) || minimumSimilarity < -1 || minimumSimilarity > 1) {
      throw new Error("Memory sleep similarity threshold must be between -1 and 1.");
    }
    if (entries.length === 0) return { examined: 0, pairs: [] };
    signal?.throwIfAborted();
    const cachedIndex = this.vectorIndexInstance;
    let index: MemoryVectorIndex | undefined;
    try {
      index = cachedIndex ?? this.options.getReadOnlyVectorIndex();
    } catch {
      return { examined: 0, pairs: [] };
    }
    if (!index) return { examined: 0, pairs: [] };
    try {
      const active = index.status().active;
      if (!active) return { examined: 0, pairs: [] };
      const fingerprint = await this.activeModelFingerprint(active.modelFingerprint);
      signal?.throwIfAborted();
      if (active.modelFingerprint !== fingerprint) return { examined: 0, pairs: [] };
      const vectorById = new Map(index.listActiveEmbeddings({
        modelFingerprint: fingerprint,
        entryIds: new Set(entries.map((entry) => entry.id))
      }).map((vector) => [vector.entryId, vector] as const));
      const usable = entries.filter((entry) => {
        return vectorById.has(entry.id);
      }).map((entry) => ({ entry, vector: vectorById.get(entry.id)! }));
      const pairs: MemorySimilarityPair[] = [];
      for (let left = 0; left < usable.length; left += 1) {
        signal?.throwIfAborted();
        for (let right = left + 1; right < usable.length; right += 1) {
          const similarity = cosineSimilarity(usable[left]!.vector.embedding, usable[right]!.vector.embedding);
          if (similarity >= minimumSimilarity) {
            pairs.push({
              leftId: usable[left]!.entry.id,
              rightId: usable[right]!.entry.id,
              similarity
            });
          }
        }
        if (left % 64 === 63) {
          await new Promise<void>((resolve) => setImmediate(resolve));
          signal?.throwIfAborted();
        }
      }
      return { examined: usable.length, pairs: pairs.sort((left, right) => (
        right.similarity - left.similarity
        || left.leftId.localeCompare(right.leftId)
        || left.rightId.localeCompare(right.rightId)
      )) };
    } catch {
      signal?.throwIfAborted();
      return { examined: 0, pairs: [] };
    } finally {
      if (index !== cachedIndex) index.close();
    }
  }

  async findSimilarEntries(
    query: string,
    entries: readonly MemoryEntry[],
    limit: number,
    minimumSimilarity: number,
    signal?: AbortSignal
  ): Promise<MemoryEntry[] | undefined> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new Error("Memory semantic candidate limit must be between 1 and 100.");
    }
    if (!Number.isFinite(minimumSimilarity) || minimumSimilarity < -1 || minimumSimilarity > 1) {
      throw new Error("Memory semantic candidate threshold must be between -1 and 1.");
    }
    const text = query.trim();
    if (!text) return [];
    signal?.throwIfAborted();

    let runtime: EmbeddingModelRuntime | undefined;
    try {
      runtime = await this.options.getRuntime();
    } catch {
      signal?.throwIfAborted();
      return undefined;
    }
    if (!runtime) return undefined;
    signal?.throwIfAborted();
    if (!entries.length) return [];

    const cachedIndex = this.vectorIndexInstance;
    let index: MemoryVectorIndex | undefined;
    try {
      index = cachedIndex ?? this.options.getReadOnlyVectorIndex();
      if (!index) return undefined;
      const embedded = await runtime.embed({ texts: [text], inputType: "query", signal });
      signal?.throwIfAborted();
      const queryEmbedding = embedded.embeddings[0];
      if (!queryEmbedding
        || embedded.embeddings.length !== 1
        || embedded.fingerprint !== runtime.descriptor.fingerprint
        || (runtime.descriptor.dimensions !== undefined && embedded.dimensions !== runtime.descriptor.dimensions)
        || embedded.dimensions !== queryEmbedding.length) return undefined;
      const entryById = new Map(entries.map((entry) => [entry.id, entry] as const));
      const entryIds = new Set(entryById.keys());
      const active = index.status(entryIds).active;
      if (!active
        || active.modelFingerprint !== runtime.descriptor.fingerprint
        || active.dimensions !== embedded.dimensions
        || active.vectorCount !== entryIds.size) {
        return undefined;
      }
      const results = index.search(queryEmbedding, {
        modelFingerprint: runtime.descriptor.fingerprint,
        limit,
        minimumSimilarity,
        entryIds
      });
      const matches = results.flatMap((result) => {
        const entry = entryById.get(result.entryId);
        return entry ? [entry] : [];
      });
      return matches;
    } catch {
      signal?.throwIfAborted();
      return undefined;
    } finally {
      if (index !== undefined && index !== cachedIndex) index.close();
    }
  }

  removeEntries(entryIds: readonly string[]): void {
    try {
      this.vectorIndex().removeEntries(entryIds);
    } catch {}
  }

  cancelRebuild(): boolean {
    if (this.operation?.kind !== "rebuild" || this.operation.state !== "running") return false;
    this.rebuildAbort?.abort(new DOMException("Memory embedding rebuild cancelled.", "AbortError"));
    return true;
  }

  close(): void {
    this.downloadAbort?.abort(new DOMException("Agent session closed.", "AbortError"));
    this.rebuildAbort?.abort(new DOMException("Agent session closed.", "AbortError"));
    try {
      this.vectorIndexInstance?.close();
      this.vectorIndexInstance = undefined;
    } catch {}
  }

  private assertNoRunningOperation(next: string): void {
    if (this.operation?.state === "running") {
      throw new Error(`不能${next}：${this.operation.kind === "download" ? "模型下载" : "索引重建"}正在进行。`);
    }
  }

  private now(): string {
    return (this.options.now?.() ?? new Date()).toISOString();
  }

  private async activeModelFingerprint(storedFingerprint: string): Promise<string | undefined> {
    const active = this.options.getActiveModel();
    if (active) {
      const models = active.kind === "local"
        ? (await this.options.localManager.list()).map(({ descriptor }) => descriptor)
        : this.options.getProviderModels();
      return models.find((candidate) => sameEmbeddingModel(candidate.ref, active))?.fingerprint;
    }
    const configured = this.options.getConfiguredModel?.();
    if (!configured) return undefined;
    const models = this.options.getProviderModels();
    if (configured.kind === "provider") {
      return models.find((candidate) => sameEmbeddingModel(candidate.ref, configured))?.fingerprint;
    }
    if (configured.kind === "auto") {
      return models.some((candidate) => candidate.source === "provider"
        && candidate.ref.kind === "provider"
        && candidate.fingerprint === storedFingerprint) ? storedFingerprint : undefined;
    }
    return undefined;
  }
}

function sameEmbeddingModel(left: EmbeddingModelRef, right: EmbeddingModelRef): boolean {
  return left.kind === right.kind
    && (left.kind === "local"
      ? left.model === (right as Extract<EmbeddingModelRef, { kind: "local" }>).model
      : left.kind === "auto" ? true
      : left.provider === (right as Extract<EmbeddingModelRef, { kind: "provider" }>).provider
        && left.model === (right as Extract<EmbeddingModelRef, { kind: "provider" }>).model);
}

function degradedReason(
  activeModel: EmbeddingModelRef | undefined,
  descriptor: EmbeddingModelDescriptor | undefined,
  index: MemoryVectorIndexStatus,
  indexedEntries: number,
  pendingEntries: number,
  totalEntries: number,
  needsRebuild: boolean
): string | undefined {
  if (!activeModel) return "没有可用的 Embedding 模型，记忆语义搜索暂不可用。";
  if (!descriptor) return "当前 Embedding 模型不可用，记忆语义搜索暂不可用。";
  if (descriptor.source === "local" && descriptor.installed !== true) return "本地 Embedding 模型尚未下载，记忆语义搜索暂不可用。";
  if (descriptor.available === false) return "云端 Embedding 模型当前不可用，记忆语义搜索暂不可用。";
  if (totalEntries === 0) return undefined;
  if (needsRebuild) return "Embedding 模型已变化，需要重建记忆向量索引。";
  if (!index.active) return totalEntries ? "记忆向量索引尚未建立，语义搜索暂不可用。" : undefined;
  if (index.active.modelFingerprint !== descriptor.fingerprint) return "索引模型与当前设置不一致，需要重建。";
  if (pendingEntries > 0) return `${String(pendingEntries)} 条记忆等待索引，未索引条目暂不能被搜索。`;
  if (indexedEntries < totalEntries) return "部分记忆尚未索引，未索引条目暂不能被搜索。";
  return undefined;
}

function cloneOperation(operation: MemoryEmbeddingOperationStatus | undefined): MemoryEmbeddingOperationStatus | undefined {
  if (!operation) return undefined;
  return operation.kind === "download"
    ? { ...operation, progress: operation.progress === undefined ? undefined : { ...operation.progress } }
    : { ...operation };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
