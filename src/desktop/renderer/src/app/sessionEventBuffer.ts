const DEFAULT_LIMIT = 500;
const DEFAULT_MAX_BUCKETS = 32;

export interface SessionEventBuffer<T> {
  hold(sessionId: string, event: T): void;
  take(sessionId: string, discard?: boolean): T[];
}

export function createSessionEventBuffer<T>(limit: number = DEFAULT_LIMIT, maxBuckets: number = DEFAULT_MAX_BUCKETS): SessionEventBuffer<T> {
  const buckets = new Map<string, T[]>();
  return {
    hold(sessionId, event) {
      const bucket = buckets.get(sessionId);
      if (bucket) {
        // 刷新 LRU 顺序，避免活跃会话被后台会话挤出。
        buckets.delete(sessionId);
        buckets.set(sessionId, bucket);
        bucket.push(event);
        if (bucket.length > limit) bucket.splice(0, bucket.length - limit);
        return;
      }
      buckets.set(sessionId, [event]);
      while (buckets.size > maxBuckets) {
        const oldest = buckets.keys().next().value;
        if (oldest === undefined) break;
        buckets.delete(oldest);
      }
    },
    take(sessionId, discard = false) {
      const bucket = buckets.get(sessionId);
      if (!bucket) return [];
      buckets.delete(sessionId);
      return discard ? [] : bucket;
    }
  };
}
