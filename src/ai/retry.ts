import { retryAfterExceedsLimit, retryAfterMs } from "./providerRules.js";

export interface RetryPolicy {
  maxAttempts: number;
  initialDelayMs: number;
  maxDelayMs: number;
}

export interface RetryAttemptMetrics {
  attempt: number;
  durationMs: number;
  status?: number;
  error?: string;
  willRetry: boolean;
  retryDelayMs?: number;
}

export type RetryAttemptObserver = (attempt: RetryAttemptMetrics) => void;

const retryableStatuses = new Set([408, 409, 425, 429, 500, 502, 503, 504, 529]);

export function createRetryFetch(
  policy: RetryPolicy,
  baseFetch: typeof fetch = fetch,
  onAttempt?: RetryAttemptObserver
): typeof fetch {
  const maxAttempts = Math.max(1, Math.min(6, Math.floor(policy.maxAttempts)));
  const initialDelayMs = Math.max(0, policy.initialDelayMs);
  const maxDelayMs = Math.max(initialDelayMs, policy.maxDelayMs);
  return async (input, init) => {
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const startedAt = Date.now();
      let response: Response;
      try {
        response = await baseFetch(input, init);
      } catch (error) {
        const willRetry = attempt < maxAttempts && !init?.signal?.aborted;
        const retryDelay = willRetry
          ? Math.min(maxDelayMs, initialDelayMs * 2 ** (attempt - 1))
          : undefined;
        reportAttempt(onAttempt, {
          attempt,
          durationMs: Math.max(0, Date.now() - startedAt),
          error: errorMessage(error),
          willRetry,
          retryDelayMs: retryDelay
        });
        if (!willRetry) throw error;
        init?.signal?.throwIfAborted();
        await delay(retryDelay ?? 0, init?.signal ?? undefined);
        continue;
      }
      const header = (name: string): string | null => response.headers.get(name);
      const willRetry = retryableStatuses.has(response.status) && attempt < maxAttempts && !retryAfterExceedsLimit(header);
      const retryDelay = willRetry
        ? Math.min(maxDelayMs, retryAfterMs(header) ?? initialDelayMs * 2 ** (attempt - 1))
        : undefined;
      reportAttempt(onAttempt, {
        attempt,
        durationMs: Math.max(0, Date.now() - startedAt),
        status: response.status,
        willRetry,
        retryDelayMs: retryDelay
      });
      if (!willRetry) return response;
      void response.body?.cancel().catch(() => undefined);
      init?.signal?.throwIfAborted();
      await delay(retryDelay ?? 0, init?.signal ?? undefined);
    }
    throw new Error("Provider request retry loop ended unexpectedly.");
  };
}

function reportAttempt(observer: RetryAttemptObserver | undefined, metrics: RetryAttemptMetrics): void {
  try {
    observer?.(metrics);
  } catch {}
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function delay(milliseconds: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (milliseconds <= 0) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, milliseconds);
    const onAbort = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      reject(signal?.reason ?? new DOMException("The operation was aborted.", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
}

export function withResponseHeadersTimeout(baseFetch: typeof fetch, timeoutMs: number): typeof fetch {
  return async (input, init) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new DOMException(`Provider did not respond within ${String(timeoutMs)}ms.`, "TimeoutError")), timeoutMs);
    const signal = init?.signal ? AbortSignal.any([init.signal, controller.signal]) : controller.signal;
    try {
      return await baseFetch(input, { ...init, signal });
    } finally {
      clearTimeout(timer);
    }
  };
}
