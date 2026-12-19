import type { EmbeddingModelRuntime } from "../llm/embedding/types.js";
import { cosineSimilarity } from "../llm/embedding/vector.js";
import { redactSecrets } from "../utils/secrets.js";
import { isBareGreeting, recentActivityForGreeting } from "./greeting.js";
import type { ActivityStore } from "./store.js";

const relevantLookbackMs = 24 * 60 * 60 * 1_000;
const relevantThreshold = 0.75;
const relevantTimeoutMs = 350;

export interface ActivityChatContext {
  kind: "greeting" | "relevant";
  text: string;
}

export async function activityContextForTurn(options: {
  store: ActivityStore;
  input: string;
  now: Date;
  enabled: boolean;
  getEmbeddingRuntime: (signal?: AbortSignal) => Promise<EmbeddingModelRuntime | undefined>;
  onPendingTask?: (task: Promise<unknown>) => void;
  signal?: AbortSignal;
}): Promise<ActivityChatContext | undefined> {
  if (!options.enabled) return undefined;
  if (isBareGreeting(options.input)) {
    const text = recentActivityForGreeting(options.store, options.input, options.now);
    return text ? { kind: "greeting", text } : undefined;
  }
  if (options.input.trim().length < 4) return undefined;

  const controller = new AbortController();
  const onAbort = () => controller.abort();
  options.signal?.addEventListener("abort", onAbort, { once: true });
  if (options.signal?.aborted) onAbort();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => { controller.abort(); resolve(undefined); }, relevantTimeoutMs);
  });
  try {
    const candidate = relevantActivityForChat(options.store, options.input, options.now,
      options.getEmbeddingRuntime, controller.signal).catch(() => undefined);
    options.onPendingTask?.(candidate);
    const text = await Promise.race([candidate, timeout]);
    return text && !controller.signal.aborted ? { kind: "relevant", text } : undefined;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

async function relevantActivityForChat(
  store: ActivityStore,
  input: string,
  now: Date,
  getEmbeddingRuntime: (signal?: AbortSignal) => Promise<EmbeddingModelRuntime | undefined>,
  signal: AbortSignal
): Promise<string | undefined> {
  signal.throwIfAborted();
  const runtime = await getEmbeddingRuntime(signal);
  signal.throwIfAborted();
  if (runtime?.descriptor.source !== "local" || runtime.descriptor.ref.kind !== "local"
    || runtime.descriptor.ref.model !== "multilingual-e5-small") return undefined;
  const since = now.getTime() - relevantLookbackMs;
  const rows = store.listOcrEmbeddingRows(runtime.fingerprint, 5_000, since);
  if (!rows.length) return undefined;
  const embedded = await runtime.embed({ texts: [input], inputType: "query", signal });
  signal.throwIfAborted();
  const query = embedded.embeddings[0];
  if (!query || embedded.fingerprint !== runtime.fingerprint) return undefined;

  const best = new Map<string, number>();
  const topHits: Array<{ row: (typeof rows)[number]; score: number }> = [];
  for (const row of rows) {
    if (!Number.isFinite(row.createdAt) || row.createdAt < since) continue;
    const score = cosineSimilarity(query, row.embedding);
    if (!Number.isFinite(score) || score < relevantThreshold) continue;
    if (topHits.length < 20 || score > topHits[topHits.length - 1]!.score) {
      let insertAt = topHits.length;
      while (insertAt > 0 && topHits[insertAt - 1]!.score < score) insertAt -= 1;
      topHits.splice(insertAt, 0, { row, score });
      if (topHits.length > 20) topHits.pop();
    }
  }
  for (const { row, score } of topHits) {
    const previous = best.get(row.sessionId);
    if (previous === undefined || score > previous) best.set(row.sessionId, score);
  }
  const lines = [...best]
    .sort((left, right) => right[1] - left[1])
    .slice(0, 3)
    .map(([id, score]) => ({ session: store.getSessionRecord(id), analysis: store.getAnalysis(id), score }))
    .filter(({ session, analysis }) => session !== undefined && Boolean(analysis?.title?.trim()))
    .map(({ session, analysis, score }) => {
      const ageMinutes = Math.max(0, Math.round((now.getTime() - Date.parse(session!.startedAt)) / 60_000));
      const durationMinutes = Math.max(0, Math.round(((session!.endedAt ? Date.parse(session!.endedAt) : now.getTime()) - Date.parse(session!.startedAt)) / 60_000));
      const age = ageMinutes < 60 ? `${ageMinutes} 分钟前` : `${Math.round(ageMinutes / 60)} 小时前`;
      const project = analysis!.project ? ` [${analysis!.project}]` : "";
      const description = (analysis!.description ?? analysis!.summary).replace(/\s+/gu, " ").slice(0, 160);
      return `- ${age}，约 ${durationMinutes} 分钟：${analysis!.title}${project} — ${description}（相似度 ${score.toFixed(2)}）`;
    });
  if (!lines.length) return undefined;
  return redactSecrets(["## 与当前消息相关的过往活动", ...lines].join("\n")).slice(0, 800);
}
