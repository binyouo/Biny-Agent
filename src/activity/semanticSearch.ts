import { setTimeout as delay } from "node:timers/promises";
import type { ActivityStore, ActivityOcrEmbeddingSource } from "./store.js";
import type { EmbeddingModelRuntime } from "../llm/embedding/types.js";
import { listLocalEmbeddingModels } from "../llm/embedding/LocalEmbeddingRuntime.js";
import { cosineSimilarity } from "../llm/embedding/vector.js";

const OCR_EMBED_BATCH_LIMIT = 32;

const OCR_SCORE_LIMIT = 5_000;

export interface ActivitySemanticSearchDeps {
  store: ActivityStore;
  getEmbeddingRuntime: () => Promise<EmbeddingModelRuntime | undefined>;
  query: string;
  limit?: number;
  signal?: AbortSignal;
  checkpoint?: () => Promise<void>;
}

export interface ActivityEmbeddingPrecomputeDeps {
  store: ActivityStore;
  getEmbeddingRuntime: () => Promise<EmbeddingModelRuntime | undefined>;
  signal?: AbortSignal;
  checkpoint?: () => Promise<void>;
  now?: () => Date;
}

export type ActivityEmbeddingPrecomputeResult =
  | { ok: true; embedded: number; model: string; dimensions: number }
  | { ok: false; reason: "no_runtime" | "no_vectors"; message: string };

export interface ActivitySemanticHit {
  createdAt: number;
  id: string;
  snapshotId: string;
  text: string;
  score: number;
  sessionId: string;
  startedAt: string;
  similarity: number;
  project?: string;
  summary: string;
  topics: string[];
  highlights: string[];
  source?: "ocr";
  excerpt?: string;
  occurredAt?: string;
}

export type ActivitySemanticSearchResult =
  | { ok: true; hits: ActivitySemanticHit[]; model: string; dimensions: number }
  | { ok: false; reason: "no_runtime" | "no_vectors"; message: string };

export async function precomputeActivityEmbeddings(
  deps: ActivityEmbeddingPrecomputeDeps
): Promise<ActivityEmbeddingPrecomputeResult> {
  await deps.checkpoint?.();
  deps.signal?.throwIfAborted();
  const localModel = listLocalEmbeddingModels().find(({ ref }) => ref.kind === "local" && ref.model === "multilingual-e5-small")!;
  if (!deps.store.listOcrEmbeddingSources(localModel.fingerprint, 1).length) {
    return { ok: true, embedded: 0, model: "multilingual-e5-small", dimensions: localModel.dimensions ?? 0 };
  }
  const runtime = await resolveActivityEmbeddingRuntime(deps.getEmbeddingRuntime);
  await deps.checkpoint?.();
  deps.signal?.throwIfAborted();
  if (!runtime) return unsupportedRuntimeResult();
  const embedded = await embedMissingActivitySources(deps, runtime);
  return {
    ok: true,
    embedded,
    model: activityEmbeddingModelName(runtime),
    dimensions: runtime.descriptor.dimensions ?? 0
  };
}

export async function searchActivitySemantic(deps: ActivitySemanticSearchDeps): Promise<ActivitySemanticSearchResult> {
  await deps.checkpoint?.();
  deps.signal?.throwIfAborted();
  if (!deps.query.trim()) return { ok: false, reason: "no_vectors", message: "查询不能为空。" };

  const runtime = await resolveActivityEmbeddingRuntime(deps.getEmbeddingRuntime);
  await deps.checkpoint?.();
  deps.signal?.throwIfAborted();
  if (!runtime) return unsupportedRuntimeResult();
  const fingerprint = runtime.fingerprint;

  const ocrRows = deps.store.listOcrEmbeddingRows(fingerprint, OCR_SCORE_LIMIT);
  if (!ocrRows.length) return { ok: false, reason: "no_vectors", message: "还没有可检索的 Activity 向量；后台会补齐索引，当前可用 biny activity search 查询关键词。" };

  const queryResult = await runtime.embed({ texts: [deps.query], inputType: "query", signal: deps.signal });
  await deps.checkpoint?.();
  deps.signal?.throwIfAborted();
  const queryVector = queryResult.embeddings[0];
  if (!queryVector) return { ok: false, reason: "no_vectors", message: "查询向量生成失败。" };

  const limit = Math.max(1, Math.min(100, deps.limit ?? 20));
  // 只维护有序 Top-K 窗口，避免对最多 5,000 条向量全量建数组并 O(N log N) 排序。
  const top: Array<{ row: (typeof ocrRows)[number]; similarity: number }> = [];
  for (const row of ocrRows) {
    const similarity = cosineSimilarity(queryVector, row.embedding);
    if (!Number.isFinite(similarity)) continue;
    if (top.length === limit && similarity <= top[top.length - 1]!.similarity) continue;
    let insertAt = top.length;
    while (insertAt > 0 && similarity > top[insertAt - 1]!.similarity) insertAt -= 1;
    top.splice(insertAt, 0, { row, similarity });
    if (top.length > limit) top.pop();
  }
  const scored: ActivitySemanticHit[] = top.map(({ row, similarity }) => ({
    createdAt: row.createdAt, id: row.id, snapshotId: row.snapshotId, text: row.text, score: similarity,
    sessionId: row.sessionId, startedAt: row.startedAt, occurredAt: row.occurredAt,
    similarity, summary: row.text, topics: [], highlights: [], source: "ocr", excerpt: row.text
  }));

  return {
    ok: true,
    model: activityEmbeddingModelName(runtime),
    dimensions: queryResult.dimensions,
    hits: scored
  };
}

async function resolveActivityEmbeddingRuntime(
  getRuntime: () => Promise<EmbeddingModelRuntime | undefined>
): Promise<EmbeddingModelRuntime | undefined> {
  let runtime: EmbeddingModelRuntime | undefined;
  try {
    runtime = await getRuntime();
  } catch {
    runtime = undefined;
  }
  if (!runtime) return undefined;
  const runtimeRef = runtime.descriptor.ref;
  if (runtime.descriptor.source !== "local" || runtimeRef.kind !== "local" || runtimeRef.model !== "multilingual-e5-small") {
    return undefined;
  }
  return runtime;
}

function unsupportedRuntimeResult(): { ok: false; reason: "no_runtime"; message: string } {
  return {
    ok: false,
    reason: "no_runtime",
    message: "Activity 本地 multilingual-e5-small 不可用（未下载或运行时未配置）。可以改用 biny activity search 查询关键词。"
  };
}

function activityEmbeddingModelName(runtime: EmbeddingModelRuntime): string {
  const ref = runtime.descriptor.ref;
  return ref.kind === "local" ? ref.model : ref.kind === "provider" ? `${ref.provider}/${ref.model}` : "unavailable";
}

async function embedMissingActivitySources(
  deps: ActivityEmbeddingPrecomputeDeps,
  runtime: EmbeddingModelRuntime
): Promise<number> {
  const fingerprint = runtime.fingerprint;
  const ocrMissing = deps.store.listOcrEmbeddingSources(fingerprint, OCR_EMBED_BATCH_LIMIT);
  return await embedOcrPassages(deps, runtime, fingerprint, ocrMissing);
}

async function embedOcrPassages(
  deps: ActivityEmbeddingPrecomputeDeps,
  runtime: EmbeddingModelRuntime,
  fingerprint: string,
  sources: ReadonlyArray<ActivityOcrEmbeddingSource>
): Promise<number> {
  let embedded = 0;
  for (const [index, source] of sources.entries()) {
    await deps.checkpoint?.();
    deps.signal?.throwIfAborted();
    try {
      const result = await runtime.embed({ texts: [source.text], inputType: "passage", signal: deps.signal });
      await deps.checkpoint?.();
      deps.signal?.throwIfAborted();
      const vector = result.embeddings[0];
      if (vector?.length) {
        const saved = deps.store.upsertOcrEmbedding(
          source.id,
          fingerprint,
          vector,
          (deps.now?.() ?? new Date()).toISOString(),
          runtime.descriptor.ref.kind === "auto" ? "unavailable" : runtime.descriptor.ref.model
        );
        if (saved) embedded += 1;
      }
    } catch (error) {
      if (deps.signal?.aborted) throw error;
    }
    if ((index + 1) % 4 === 0 || index === sources.length - 1) {
      await delay(250, undefined, { signal: deps.signal });
    }
  }
  return embedded;
}
