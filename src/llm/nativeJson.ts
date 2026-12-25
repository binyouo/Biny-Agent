import { toVercelReasoning } from "../agent/core/vercelModelAdapter.js";
import { streamText } from "ai";
import { randomUUID } from "node:crypto";
import type { LanguageModelV4, LanguageModelV4CallOptions, LanguageModelV4StreamPart } from "@ai-sdk/provider";
import type { AgentMessage, AgentModel, AgentStopReason, AgentUsage, ModelRequestContext, ModelRequestObserver, ToolModelThinking } from "../agent/core/types.js";
import { fromVercelFinishReason, fromVercelUsage, toModelMessages } from "../agent/core/vercelModelAdapter.js";
import { modelRequestHeaders } from "./providerRequest.js";
import { providerOptionsForSdk } from "./sdkProviderOptions.js";

export interface NativeTextGenerationOptions {
  systemPrompt?: string;
  signal?: AbortSignal;
  maxOutputTokens?: number;
  maxRetries?: number;
  providerOptions?: Record<string, unknown>;
  reasoning?: "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
  timeoutMs?: number;
  idleTimeoutMs?: number;
  awaitModelSettlementOnAbort?: boolean;
  onRequestMetrics?: ModelRequestObserver;
  requestContext?: ModelRequestContext;
}

export interface NativeTextGenerationResult {
  text: string;
  usage?: AgentUsage;
  finishReason?: string;
}

export async function generateNativeText(
  model: AgentModel,
  messages: AgentMessage[],
  options: NativeTextGenerationOptions = {}
): Promise<NativeTextGenerationResult> {
  options.signal?.throwIfAborted();
  const startedAtMs = Date.now();
  let reported = false;
  const onRequestMetrics: ModelRequestObserver | undefined = options.onRequestMetrics === undefined ? undefined : async (metrics) => {
    if (reported) return;
    reported = true;
    await options.onRequestMetrics?.(metrics);
  };
  const timeoutMs = Object.hasOwn(options, "timeoutMs") ? options.timeoutMs : model.vercelOptions?.timeoutMs;
  const timeout = timeoutMs === undefined && options.idleTimeoutMs === undefined ? undefined : new AbortController();
  const timer = timeout && timeoutMs !== undefined
    ? setTimeout(() => timeout.abort(new DOMException("Auxiliary model request timed out.", "TimeoutError")), timeoutMs)
    : undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  const onProgress = () => {
    if (idleTimer) clearTimeout(idleTimer);
    if (timeout && !timeout.signal.aborted && options.idleTimeoutMs !== undefined) {
      idleTimer = setTimeout(() => timeout.abort(new DOMException("Auxiliary model stream stalled.", "TimeoutError")), options.idleTimeoutMs);
    }
  };
  const signal = timeout
    ? (options.signal ? AbortSignal.any([options.signal, timeout.signal]) : timeout.signal)
    : options.signal;
  let onAbort: (() => void) | undefined;
  try {
    onProgress();
    const aborted = options.awaitModelSettlementOnAbort ? undefined : new Promise<never>((_resolve, reject) => {
      onAbort = () => reject(signal?.reason);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    const result = (async () => {
      const prepared = await model.prepareTextRequest?.(signal) ?? model;
      signal?.throwIfAborted();
      if (!prepared.vercelModel) throw new Error("This backend does not provide an API language model.");
      return await consumeVercelText(prepared, messages, { ...nativeTextRequestOptions(prepared, options, model.auxiliaryThinking), signal, onRequestMetrics }, onProgress);
    })();
    if (aborted !== undefined) return await Promise.race([result, aborted]);
    try {
      const settled = await result;
      signal?.throwIfAborted();
      return settled;
    } catch (error) {
      signal?.throwIfAborted();
      throw error;
    }
  } catch (error) {
    await reportVercelMetrics(model, { ...options, onRequestMetrics }, startedAtMs, undefined, { error });
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
    if (idleTimer) clearTimeout(idleTimer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  }
}

/** 后台任务的输出上限按不思考估算，思考也占用这个额度，开启时要另外留出来。 */
const auxiliaryThinkingHeadroom = 8_192;

/** 续期凭据会换一个模型对象，强度取自续期前的模型。 */
function nativeTextRequestOptions(model: AgentModel, options: NativeTextGenerationOptions, thinking?: ToolModelThinking): NativeTextGenerationOptions {
  const defaults = model.vercelOptions;
  const requested = thinking === undefined ? options.reasoning
    : thinking === "least" ? "off" : thinking === "model" ? "default" : thinking;
  if (requested === undefined || !model.resolveTextReasoning) return { ...defaults, ...options };
  const resolved = model.resolveTextReasoning(requested);
  let providerOptions = defaults?.providerOptions;
  if (resolved.providerOptions !== undefined) {
    providerOptions = { ...providerOptions };
    for (const [namespace, fields] of Object.entries(resolved.providerOptions)) {
      const inherited = providerOptions[namespace];
      providerOptions[namespace] = typeof inherited === "object" && inherited !== null && !Array.isArray(inherited)
        && typeof fields === "object" && fields !== null && !Array.isArray(fields)
        ? { ...inherited, ...fields } : fields;
    }
  }
  const thinks = thinking !== undefined && thinking !== "least" && resolved.reasoning !== undefined && resolved.reasoning !== "off";
  const maxOutputTokens = thinks && options.maxOutputTokens !== undefined
    ? Math.max(options.maxOutputTokens, Math.min(options.maxOutputTokens + auxiliaryThinkingHeadroom, defaults?.maxOutputTokens ?? Infinity))
    : options.maxOutputTokens ?? defaults?.maxOutputTokens;
  return { ...defaults, providerOptions, ...options, maxOutputTokens, reasoning: resolved.reasoning };
}

async function consumeVercelText(
  model: AgentModel,
  messages: AgentMessage[],
  options: NativeTextGenerationOptions,
  onProgress: () => void
): Promise<NativeTextGenerationResult> {
  const startedAtMs = Date.now();
  let usage: AgentUsage | undefined;
  const tracked = options.awaitModelSettlementOnAbort
    ? trackProviderModel(model.vercelModel!, options.signal)
    : undefined;
  try {
    const result = streamText({
      model: tracked?.model ?? model.vercelModel!,
      headers: modelRequestHeaders(options.requestContext, "auxiliary"),
      system: options.systemPrompt,
      messages: toModelMessages(messages),
      abortSignal: options.signal,
      maxOutputTokens: options.maxOutputTokens,
      ...(options.reasoning === undefined ? {} : { reasoning: toVercelReasoning(options.reasoning) }),
      providerOptions: providerOptionsForSdk(options.providerOptions, model.vercelModel!.provider, model.provider) as LanguageModelV4CallOptions["providerOptions"],
      maxRetries: options.maxRetries ?? model.vercelOptions?.maxRetries ?? 0,
      onError: () => undefined
    });
    let text = "";
    let finishReason: string | undefined;
    let cacheMissTokens: number | undefined;
    let cacheMissComplete = true;
    let failure: { error: unknown } | undefined;
    for await (const part of result.fullStream) {
      options.signal?.throwIfAborted();
      onProgress();
      if (part.type === "text-delta") text += part.text;
      else if (part.type === "finish-step") {
        const stepCacheMissTokens = fromVercelUsage(part.usage).cacheMissTokens;
        if (stepCacheMissTokens === undefined) cacheMissComplete = false;
        else cacheMissTokens = (cacheMissTokens ?? 0) + stepCacheMissTokens;
      }
      else if (part.type === "finish") {
        usage = {
          ...fromVercelUsage(part.totalUsage),
          ...(cacheMissComplete && cacheMissTokens !== undefined ? { cacheMissTokens } : {})
        };
        finishReason = part.finishReason;
      }
      else if (part.type === "error") failure ??= { error: part.error };
    }
    if (failure !== undefined) throw failure.error instanceof Error ? failure.error : new Error(String(failure.error));
    await reportVercelMetrics(model, options, startedAtMs, usage, undefined,
      finishReason === undefined ? undefined : fromVercelFinishReason(finishReason));
    return { text, usage, finishReason };
  } catch (error) {
    await reportVercelMetrics(model, options, startedAtMs, usage, { error });
    throw error;
  } finally {
    await tracked?.settle(options.signal?.reason);
  }
}

function trackProviderModel(provider: LanguageModelV4, signal?: AbortSignal): {
  model: LanguageModelV4;
  settle: (reason: unknown) => Promise<void>;
} {
  const settlements: Promise<void>[] = [];
  const cancellations: Array<(reason: unknown) => Promise<void>> = [];
  const cleanupErrors: unknown[] = [];
  let consumptionEnded = false;
  let endReason: unknown;
  return {
    model: {
      specificationVersion: provider.specificationVersion,
      provider: provider.provider,
      modelId: provider.modelId,
      supportedUrls: provider.supportedUrls,
      doGenerate: (options) => provider.doGenerate(options),
      doStream: async (options) => {
        signal?.throwIfAborted();
        options.abortSignal?.throwIfAborted();
        if (consumptionEnded) throw new Error("Auxiliary model consumption has already ended.");
        let complete!: () => void;
        settlements.push(new Promise<void>((resolve) => { complete = resolve; }));
        try {
          const result = await provider.doStream(options);
          const requestSignal = signal && options.abortSignal
            ? AbortSignal.any([signal, options.abortSignal]) : signal ?? options.abortSignal;
          const tracked = trackProviderStream(result.stream, requestSignal, complete, (error) => { cleanupErrors.push(error); });
          cancellations.push(tracked.cancel);
          if (consumptionEnded) void tracked.cancel(endReason).catch(() => undefined);
          return { ...result, stream: tracked.stream };
        } catch (error) {
          complete();
          throw error;
        }
      }
    },
    settle: async (reason) => {
      consumptionEnded = true;
      endReason = reason;
      await Promise.allSettled(cancellations.map((cancel) => cancel(reason)));
      await Promise.all(settlements);
      if (cleanupErrors.length) throw new AggregateError(cleanupErrors, "Auxiliary provider stream cleanup failed.");
    }
  };
}

function trackProviderStream(
  source: ReadableStream<LanguageModelV4StreamPart>,
  signal: AbortSignal | undefined,
  complete: () => void,
  onFailure: (error: unknown) => void
): { stream: ReadableStream<LanguageModelV4StreamPart>; cancel: (reason: unknown) => Promise<void> } {
  const reader = source.getReader();
  let reading: Promise<ReadableStreamReadResult<LanguageModelV4StreamPart>> | undefined;
  let finishing: Promise<void> | undefined;
  let cancellation: Promise<void> | undefined;
  let finished = false;
  let cancelled = false;
  const finish = (): Promise<void> => finishing ??= (async () => {
    finished = true;
    signal?.removeEventListener("abort", onAbort);
    try {
      await reading?.catch(() => undefined);
      reader.releaseLock();
    } catch (error) { onFailure(error); throw error; }
    finally { complete(); }
  })();
  const cancel = (reason: unknown): Promise<void> => {
    if (cancellation !== undefined) return cancellation;
    if (finished) return finish();
    cancelled = true;
    cancellation = (async () => {
      try { await reader.cancel(reason); }
      catch (error) { onFailure(error); throw error; }
      finally { await finish(); }
    })();
    void cancellation.catch(() => undefined);
    return cancellation;
  };
  const onAbort = (): void => { void cancel(signal?.reason); };
  const stream = new ReadableStream<LanguageModelV4StreamPart>({
    start(controller) {
      void reader.closed.then(() => {
        if (cancellation === undefined) void finish().catch(() => undefined);
      }, (error) => {
        if (cancellation !== undefined) return;
        controller.error(error);
        void finish().catch(() => undefined);
      });
    },
    async pull(controller) {
      if (finished || cancelled) { controller.close(); return; }
      try {
        reading = reader.read();
        const next = await reading;
        if (next.done || cancelled) controller.close();
        else controller.enqueue(next.value);
      } catch (error) { controller.error(error); }
    },
    cancel
  });
  if (signal?.aborted) onAbort();
  else signal?.addEventListener("abort", onAbort, { once: true });
  return { stream, cancel };
}

async function reportVercelMetrics(
  model: AgentModel,
  options: NativeTextGenerationOptions,
  startedAtMs: number,
  usage: AgentUsage | undefined,
  failure: { error: unknown } | undefined,
  finishReason?: AgentStopReason
): Promise<void> {
  if (!options.onRequestMetrics) return;
  const error = failure?.error;
  try {
    await options.onRequestMetrics({
      requestId: randomUUID(),
      provider: model.provider,
      modelId: model.modelId,
      startedAt: new Date(startedAtMs).toISOString(),
      durationMs: Math.max(0, Date.now() - startedAtMs),
      attempts: [{
        attempt: 1,
        durationMs: Math.max(0, Date.now() - startedAtMs),
        error: error instanceof Error ? error.message : undefined,
        willRetry: false
      }],
      finishReason: failure === undefined ? finishReason : "error",
      usage,
      error: error instanceof Error ? error.message : failure === undefined ? undefined : String(error),
      errorPhase: failure === undefined ? undefined : "request",
      eventCount: failure === undefined ? 1 : 0,
      requestContext: options.requestContext
    });
  } catch {}
}

export function nativeJsonMessages(systemPrompt: string, prompt: string): AgentMessage[] {
  return [
    { role: "user", content: [{ type: "text", text: `${systemPrompt}\n\n${prompt}` }] }
  ];
}

export function parseNativeJson(text: string): unknown {
  const normalized = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/u, "");
  return JSON.parse(normalized);
}
