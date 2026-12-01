const DEFAULT_LIMIT = 500;

export interface SessionEventBuffer<T> {
  hold(sessionId: string, event: T): void;
  take(sessionId: string, discard?: boolean): T[];
}

export function createSessionEventBuffer<T>(limit: number = DEFAULT_LIMIT): SessionEventBuffer<T> {
  const buckets = new Map<string, T[]>();
  return {
    hold(sessionId, event) {
      const bucket = buckets.get(sessionId);
      if (bucket) {
        bucket.push(event);
        if (bucket.length > limit) bucket.splice(0, bucket.length - limit);
        return;
      }
      buckets.set(sessionId, [event]);
    },
    take(sessionId, discard = false) {
      const bucket = buckets.get(sessionId);
      if (!bucket) return [];
      buckets.delete(sessionId);
      return discard ? [] : bucket;
    }
  };
}
