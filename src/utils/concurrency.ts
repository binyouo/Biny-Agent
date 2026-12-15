/**
 * 有界并发执行。
 *
 * 本地批量读文件时串行 `await` 会让墙钟时间几乎全部花在等待 I/O 上（全局用量扫描实测 70% 以上
 * 是空闲等待），而一次性发起上万次读取又会打爆描述符和内存。这里固定并发窗口，并按输入顺序
 * 写回结果，调用方看到的顺序与串行执行一致。
 */

/** 并发窗口；归还槽位时直接移交下一个等待者，避免两次递减之间被新任务插入而超出上限。 */
export function createConcurrencyLimiter(limit: number): <T>(task: () => Promise<T>) => Promise<T> {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("Concurrency limit must be a positive integer.");
  let active = 0;
  const waiting: Array<() => void> = [];
  return async function run<T>(task: () => Promise<T>): Promise<T> {
    if (active >= limit) await new Promise<void>((resolve) => { waiting.push(resolve); });
    else active += 1;
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active -= 1;
    }
  };
}

/** 按输入顺序返回结果；worker 抛错会让整体失败，需要容错时由 worker 自己捕获。 */
export async function mapConcurrent<T, R>(items: readonly T[], limit: number, worker: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("Concurrency limit must be a positive integer.");
  // 固定数量的消费者本身就是并发上限。失败后停止领新任务，等已经发出的 I/O 结束再返回。
  let failure: { error: unknown } | undefined;
  let nextIndex = 0;
  const consume = async (): Promise<void> => {
    while (!failure && nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      try { results[index] = await worker(items[index] as T, index); }
      catch (error) { failure ??= { error }; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, consume));
  if (failure) throw failure.error;
  return results;
}
