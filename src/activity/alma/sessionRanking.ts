// 来自 Alma（https://github.com/yetone/alma，MIT）的 electron/services/activityContext.ts（selectRelevantSessions）
// 和 electron/services/activityEmbedder.ts（search），提交 bc925c3。
// 改动：两段合并成纯函数，向量由调用方按时间范围读出；没有搬内存索引，因为 Biny 每轮聊天都重新打开存储。

const RELEVANCE_TOP_K = 3;
/** Minimum cosine score to consider relevant (tuned for multilingual-e5-small). */
const RELEVANCE_THRESHOLD = 0.75;
/** Only consider OCR frames captured within this window. */
export const RELEVANCE_LOOKBACK_MS = 24 * 60 * 60 * 1000;
/** OCR frames kept before grouping: many top hits collapse into the same session. */
const FRAME_LIMIT = 20;
export const OCR_SEARCH_MAX_CANDIDATES = 5000;

export interface RankableFrame {
    sessionId: string;
    embedding: Float32Array;
}

/** `frames` must already be cut to the lookback window, so old frames cannot take the top places. */
export function rankRelevantSessions(query: Float32Array, frames: readonly RankableFrame[]): Array<{ sessionId: string; score: number }> {
    let qNorm = 0;
    for (const v of query) qNorm += v * v;
    const qMag = Math.sqrt(qNorm);
    if (qMag === 0 || !Number.isFinite(qMag)) return [];

    const top: Array<{ sessionId: string; score: number }> = [];
    for (const { sessionId, embedding } of frames) {
        if (embedding.length !== query.length) continue;
        const score = cosineSimilarityWithNormA(query, qMag, embedding);
        if (!Number.isFinite(score)) continue;
        if (top.length === FRAME_LIMIT && score <= top[FRAME_LIMIT - 1]!.score) continue;
        let pos = top.length;
        while (pos > 0 && score > top[pos - 1]!.score) pos--;
        top.splice(pos, 0, { sessionId, score });
        if (top.length > FRAME_LIMIT) top.pop();
    }

    const bestPerSession = new Map<string, number>();
    for (const { sessionId, score } of top) {
        if (score < RELEVANCE_THRESHOLD) continue;
        const cur = bestPerSession.get(sessionId);
        if (cur === undefined || score > cur) bestPerSession.set(sessionId, score);
    }
    return [...bestPerSession.entries()]
        .map(([sessionId, score]) => ({ sessionId, score }))
        .sort((a, b) => b.score - a.score)
        .slice(0, RELEVANCE_TOP_K);
}

function cosineSimilarityWithNormA(a: Float32Array, normA: number, b: Float32Array): number {
    let dot = 0;
    let nb = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i]! * b[i]!;
        nb += b[i]! * b[i]!;
    }
    const denom = normA * Math.sqrt(nb);
    if (denom === 0) return 0;
    return dot / denom;
}
