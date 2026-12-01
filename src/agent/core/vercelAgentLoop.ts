import { deferredArguments } from "./deferredToolSearch.js";
import { declaredTools, supportsNativeToolSearch } from "./nativeToolSearch.js";
/**
 * 用 Vercel AI SDK 的 streamText 执行 Biny 的单个模型步骤。
 *
 * Biny 仍然拥有上下文、权限、工具审计和 session 消息；主 Agent 的 provider/model
 * 请求与工具续环交给 AI SDK；所有 API 模型使用同一协议。
 */
import {
  InvalidToolInputError,
  NoSuchToolError,
  stepCountIs,
  streamText,
  wrapLanguageModel,
  type StepResult,
  type ToolSet
} from "ai";
import {
  APICallError,
  TypeValidationError,
  type LanguageModelV4CallOptions,
} from "@ai-sdk/provider";
import { LocalPromptProjectionCache, type PromptShapeDiagnostic } from "../../llm/promptCache.js";
import { modelRequestHeaders } from "../../llm/providerRequest.js";
import type {
  AgentAssistantMessage,
  AgentContext,
  AgentEvent,
  AgentLoopConfig,
  AgentLoopTurnContext,
  AgentMessage,
  AgentTool,
  AgentToolCallContent,
  AgentToolResult,
  AgentToolResultMessage,
  ModelStreamOptions
} from "./types.js";
import {
  beginDirectModelRequest,
  fromVercelFinishReason,
  fromVercelUsage,
  modelMessages,
  recordDirectModelRequest,
  recordDirectModelFailure,
  toVercelReasoning,
  toModelMessages,
  type DirectCallDiagnostics
} from "./vercelModelAdapter.js";
import { createVercelTools } from "./vercelAgentTools.js";
import { errorMessage, isRecord, providerMetadata, stringify } from "./vercelAgentUtils.js";
import { toolCallRepair } from "./toolCallRepair.js";
import { applyCacheMarkers, markInstructions } from "./cacheMarkers.js";
import { EventQueue } from "./EventQueue.js";
import { providerOptionsForSdk, sdkProviderOptionsKey } from "../../llm/sdkProviderOptions.js";
import { DEFAULT_STREAM_IDLE_TIMEOUT_MS, retryAfterExceedsLimit } from "../../ai/providerRules.js";
import { parseWidgetPreview, WIDGET_MAX_HTML_LENGTH } from "../../widgets/widget.js";

export interface VercelLoopState {
  context: AgentContext;
  config: AgentLoopConfig;
  signal: AbortSignal | undefined;
  model: AgentLoopConfig["model"];
  vercelModel: AgentLoopConfig["vercelModel"];
  maxRetries: number | undefined;
  modelOptions: ModelStreamOptions | undefined;
  tools: AgentTool[];
  newMessages: AgentMessage[];
  hasPendingMessages: boolean;
  /** 只承接工具执行和模型重试产生的展示事件，不参与控制流或持久化排序。 */
  displayEvents: EventQueue<AgentLoopDisplayEvent>;
  toolResults: Map<string, AgentToolResult>;
  lastStep: VercelStepRecord | undefined;
  completedSteps: number;
  terminateRequested: boolean;
  stopRequested: boolean;
  streamFailure: string | undefined;
  directModelError: unknown;
  sequentialToolTail: Promise<void>;
  currentText: string;
  currentReasoning: Map<string, { text: string; providerMetadata?: Record<string, unknown> }>;
  currentToolCalls: AgentToolCallContent[];
  widgetInputs: Map<string, { text: string; publishedAt: number }>;
  directCall: DirectCallDiagnostics | undefined;
  directAttempts: Array<{ startedAtMs: number; durationMs?: number; error?: string }>;
  directPromptMessages: AgentMessage[] | undefined;
  previousPromptShape: PromptShapeDiagnostic | undefined;
  promptProjectionCache: LocalPromptProjectionCache;
  promptShapeSkipEpoch: number | undefined;
  outputProducedSinceStep: boolean;
}

interface VercelStepRecord {
  requestId: string;
  message: AgentAssistantMessage;
  toolResults: AgentToolResultMessage[];
  messages: AgentMessage[];
  hadToolCalls: boolean;
  error?: string;
}

type AgentLoopDisplayEvent = Extract<AgentEvent, {
  type: "tool_execution_start" | "tool_execution_update" | "tool_execution_end" | "model_retry";
}>;

export async function* vercelAgentLoopContinue(
  context: AgentContext,
  config: AgentLoopConfig,
  signal?: AbortSignal
): AsyncGenerator<AgentEvent, AgentMessage[], void> {
  if (!context.messages.length) throw new Error("Cannot continue an empty agent context.");
  if (context.messages.at(-1)?.role === "assistant") {
    throw new Error("Cannot continue from an assistant message.");
  }

  const state: VercelLoopState = {
    context: { ...context, messages: [...context.messages], tools: [...config.tools] },
    config,
    signal,
    model: config.model,
    vercelModel: config.vercelModel ?? config.model.vercelModel,
    maxRetries: config.maxRetries,
    modelOptions: config.modelOptions,
    tools: [...config.tools],
    newMessages: [],
    hasPendingMessages: false,
    displayEvents: new EventQueue<AgentLoopDisplayEvent>(),
    toolResults: new Map(),
    lastStep: undefined,
    completedSteps: 0,
    terminateRequested: false,
    stopRequested: false,
    streamFailure: undefined,
    directModelError: undefined,
    sequentialToolTail: Promise.resolve(),
    currentText: "",
    currentReasoning: new Map(),
    currentToolCalls: [],
    widgetInputs: new Map(),
    directCall: undefined,
    directAttempts: [],
    directPromptMessages: undefined,
    previousPromptShape: undefined,
    promptProjectionCache: new LocalPromptProjectionCache(),
    promptShapeSkipEpoch: undefined,
    outputProducedSinceStep: false
  };

  yield { type: "agent_start" };
  yield* appendQueuedMessages(state, await config.getSteeringMessages?.() ?? []);

  let needsFollowUp = true;
  while (needsFollowUp) {
    signal?.throwIfAborted();
    // 这些消息已经写入 context；标记只用于判断上一段 loop 是否需要再次启动。
    state.hasPendingMessages = false;
    if (config.maxSteps !== undefined && state.completedSteps >= config.maxSteps) {
      yield {
        type: "error",
        error: `Agent reached its ${String(config.maxSteps)}-step limit.`,
        fatal: false,
        reason: "step_limit"
      };
      break;
    }

    state.terminateRequested = false;
    state.streamFailure = undefined;
    state.directModelError = undefined;
    state.directAttempts = [];
    state.toolResults.clear();
    state.outputProducedSinceStep = false;
    let stepResult: StepResult<ToolSet> | undefined;
    try {
      const result = streamModelStep(state);
      const stream = result.fullStream[Symbol.asyncIterator]();
      let nextStream = stream.next();
      while (true) {
        const next = await state.displayEvents.waitForEventOr(nextStream);
        yield* state.displayEvents.drain();
        if (!next) continue;
        if (next.done) break;
        yield* handleVercelStreamPart(state, next.value);
        nextStream = stream.next();
      }
      signal?.throwIfAborted();
      if (stream.return) await stream.return();
      stepResult = (await result.steps).at(-1);
      if (!stepResult) throw new Error("Provider stream ended without a completed step.");
    } catch (error) {
      // AI SDK 在首个输出前失败时可能向 fullStream 抛出通用的 NoOutputGeneratedError，
      // onError 仍保留了 provider 原始错误。持久化和界面都应展示原始原因。
      const providerError = state.directModelError ?? error;
      await recordDirectModelFailure(state, providerError);
      if (signal?.aborted) throw error;
      state.streamFailure = errorMessage(providerError);
    } finally {
      await recordDirectModelFailure(state, signal?.aborted ? signal.reason : state.directModelError ?? state.streamFailure ?? "Provider stream ended before a finish event.");
    }
    if (state.streamFailure && !state.outputProducedSinceStep) {
      const failure = state.streamFailure;
      state.streamFailure = undefined;
      const recovery = await recoverDirectModelError(state, failure, signal);
      if (!recovery) {
        state.streamFailure = failure;
        yield { type: "error", error: failure, fatal: true };
      } else {
        yield { type: "model_retry", ...recovery };
      }
    }
    if (state.streamFailure && state.outputProducedSinceStep) {
      yield { type: "error", error: state.streamFailure, fatal: true };
    }
    yield* state.displayEvents.drain();
    let completedStep: VercelStepRecord | undefined;
    if (!state.streamFailure && stepResult !== undefined) {
      try {
        completedStep = completeStep(state, stepResult);
        await state.config.persistStep?.(turnContext(state, completedStep));
      } catch (error) {
        if (signal?.aborted) throw error;
        state.streamFailure = errorMessage(error);
        yield { type: "error", error: state.streamFailure, fatal: true };
      }
    }
    if (completedStep !== undefined && !state.streamFailure) {
      yield* completedStepEvents(completedStep);
      if (completedStep.error) yield { type: "error", error: completedStep.error, fatal: true };
      yield* state.displayEvents.drain();
    }
    if (completedStep !== undefined && !state.streamFailure) {
      try {
        if (await state.config.shouldStopAfterTurn?.(turnContext(state, completedStep))) {
          state.stopRequested = true;
        }
      } catch (error) {
        if (signal?.aborted) throw error;
        state.streamFailure = errorMessage(error);
        yield { type: "error", error: state.streamFailure, fatal: true };
      }
    }
    if (state.streamFailure) break;
    if (state.stopRequested) break;

    // 当前 step 已经提交完成；此后读取追问，持久化顺序直接由控制流保证。
    if (!state.hasPendingMessages) {
      yield* appendQueuedMessages(state, await config.getSteeringMessages?.() ?? []);
    }
    const modelNeedsFollowUp = state.lastStep?.hadToolCalls === true && !state.terminateRequested;
    if (!state.hasPendingMessages && !modelNeedsFollowUp) {
      yield* appendQueuedMessages(state, await config.getQueuedMessages?.() ?? []);
    }
    needsFollowUp = state.hasPendingMessages || modelNeedsFollowUp;
    if (config.maxSteps !== undefined && state.completedSteps >= config.maxSteps && needsFollowUp) {
      yield {
        type: "error",
        error: `Agent reached its ${String(config.maxSteps)}-step limit.`,
        fatal: false,
        reason: "step_limit"
      };
      break;
    }
    if (needsFollowUp && completedStep !== undefined) {
      try {
        await prepareNextModelStep(state, completedStep);
      } catch (error) {
        if (signal?.aborted) throw error;
        state.streamFailure = errorMessage(error);
        yield { type: "error", error: state.streamFailure, fatal: true };
        break;
      }
    }
  }

  yield {
    type: "agent_end",
    messages: state.newMessages,
    contextMessages: [...state.context.messages]
  };
  return state.newMessages;
}

async function recoverDirectModelError(
  state: VercelLoopState,
  error: string,
  signal: AbortSignal | undefined
): Promise<{ reason: string; attempt: number; compactedMessages: number } | undefined> {
  if (state.outputProducedSinceStep) return undefined;
  const recovery = await state.config.recoverFromModelError?.(error, state.context, signal);
  if (!recovery) return undefined;
  state.hasPendingMessages = true;
  return recovery;
}

function streamModelStep(state: VercelLoopState) {
  if (!state.vercelModel) throw new Error("This backend does not provide an API language model.");
  const tools = createVercelTools(state);
  const callSettings = vercelCallSettings(state);
  // SDK 的 call-start 只表示逻辑调用；物理重试要在 SDK middleware 的 doStream 边界计数。
  const model = wrapLanguageModel({
    model: state.vercelModel!,
    middleware: {
      specificationVersion: "v4",
      transformParams: async ({ params }) => {
        if (!supportsNativeToolSearch(state.model) || !state.config.resolveToolSearchTools) return params;
        const visible = new Set(declaredTools(state.tools, state.context.messages, true).map(tool => tool.name));
        return { ...params, tools: params.tools?.filter(tool => visible.has(tool.name)) };
      },
      wrapStream: async ({ doStream }) => {
        const attempt: VercelLoopState["directAttempts"][number] = { startedAtMs: Date.now() };
        state.directAttempts.push(attempt);
        try {
          const result = await doStream();
          let terminal = false;
          const toolCallIds = new Set<string>();
          // 空闲超时只看模型流本身：streamText 的 timeout.chunkMs 会并入工具 execute 的 signal，
          // 且要等整步工具跑完才清除，长时间的权限确认、构建或子任务会被误判为模型空闲。
          let idleTimer: ReturnType<typeof setTimeout> | undefined;
          const stopIdleTimer = (): void => { clearTimeout(idleTimer); idleTimer = undefined; };
          const restartIdleTimer = (controller: TransformStreamDefaultController<unknown>): void => {
            stopIdleTimer();
            idleTimer = setTimeout(() => {
              idleTimer = undefined;
              // 让 TransformStream 进入错误态，pipe 随之取消上游读取并释放连接。
              controller.error(new Error(`Model stream was idle for ${String(DEFAULT_STREAM_IDLE_TIMEOUT_MS / 1000)}s; the request timed out.`));
            }, DEFAULT_STREAM_IDLE_TIMEOUT_MS);
          };
          type StreamPart = typeof result.stream extends ReadableStream<infer Part> ? Part : never;
          // TS 的 DOM lib 尚未声明 Transformer.cancel，Node 运行时会在下游取消时调用它。
          const guard: Transformer<StreamPart, StreamPart> & { cancel(): void } = {
            start(controller) { restartIdleTimer(controller); },
            transform(part, controller) {
              if (!terminal) restartIdleTimer(controller);
              // SDK 在模型步骤完成后派发工具；在流边界拒绝重复身份，阻止整批副作用。
              if (part.type === "tool-call") {
                if (toolCallIds.has(part.toolCallId)) {
                  stopIdleTimer();
                  throw new Error(`Duplicate tool call id received from the model: ${part.toolCallId}. The turn was stopped before tool execution.`);
                }
                toolCallIds.add(part.toolCallId);
              }
              if (part.type === "finish" || part.type === "error") {
                terminal = true;
                stopIdleTimer();
              }
              controller.enqueue(part);
            },
            flush() {
              stopIdleTimer();
              if (!terminal) throw new Error("Model stream ended without a finish event.");
            },
            cancel() { stopIdleTimer(); }
          };
          return { ...result, stream: result.stream.pipeThrough(new TransformStream(guard)) };
        }
        catch (error) {
          attempt.error = errorMessage(error);
          attempt.durationMs = Math.max(0, Date.now() - attempt.startedAtMs);
          throw withoutLongRetryAfter(retryableEmptySuccessfulResponse(error));
        }
      }
    }
  });
  return streamText({
    messages: applyCacheMarkers(
      toModelMessages(state.context.messages, state.context.tools.some((tool) => tool.providerTool === "openai-apply-patch")),
      state.modelOptions?.cacheMarkers
    ),
    abortSignal: state.signal,
    model,
    instructions: markInstructions(state.context.systemPrompt, state.modelOptions?.cacheMarkers),
    tools,
    // 名字或参数不合法的工具调用先自愈再执行，避免可修复失败进入重试循环。
    repairToolCall: toolCallRepair,
    maxRetries: state.maxRetries ?? 0,
    // 接管 SDK 默认的 console.error，错误仍由 fullStream 进入 Biny 稳定事件链。
    onError: ({ error }) => { state.directModelError = error; },
    onAbort: ({ reason }) => {
      state.directModelError = reason ?? new Error("Provider request aborted.");
      state.streamFailure = errorMessage(state.directModelError);
    },
    ...callSettings,
    // SDK 只负责一个 provider step（含该 step 的工具执行）。跨 step 的边界
    // 由 Biny 管理，才能在 assistant turn 完整落库后再消费追问队列。
    stopWhen: [
      stepCountIs(1),
      () => state.terminateRequested || state.stopRequested
    ],
    prepareStep: async () => ({
      model,
      instructions: markInstructions(state.context.systemPrompt, state.modelOptions?.cacheMarkers),
      messages: applyCacheMarkers(await modelMessages(state), state.modelOptions?.cacheMarkers),
      ...vercelCallSettings(state),
      activeTools: state.context.tools.map((candidate) => candidate.name) as Array<keyof ToolSet>
    }),
    onLanguageModelCallStart: (event) => { beginDirectModelRequest(state, event.callId); },
    onLanguageModelCallEnd: async (event) => { await recordDirectModelRequest(state, event); }
  });
}

/**
 * 部分 Anthropic 兼容端点会在 HTTP 200 后直接结束空 SSE 流。
 * 这类错误发生在首个事件之前，重放同一个模型步骤不会重复工具副作用，
 * 因此把它标记成可重试，让 AI SDK 的 maxRetries 真正覆盖该故障。
 */
function retryableEmptySuccessfulResponse(error: unknown): unknown {
  if (!APICallError.isInstance(error)
    || error.isRetryable
    || error.statusCode === undefined
    || error.statusCode < 200
    || error.statusCode >= 300
    || error.message !== "Failed to process successful response") {
    return error;
  }
  return new APICallError({
    message: error.message,
    url: error.url,
    requestBodyValues: error.requestBodyValues,
    statusCode: error.statusCode,
    responseHeaders: error.responseHeaders,
    responseBody: error.responseBody,
    cause: error.cause,
    data: error.data,
    isRetryable: true
  });
}

/** 服务商要求等待超过 60 秒时不再重试（见 ai/providerRules.ts），直接把错误交给用户。 */
function withoutLongRetryAfter(error: unknown): unknown {
  if (!APICallError.isInstance(error) || !error.isRetryable || !retryAfterExceedsLimit((name) => error.responseHeaders?.[name])) return error;
  return new APICallError({
    message: error.message,
    url: error.url,
    requestBodyValues: error.requestBodyValues,
    statusCode: error.statusCode,
    responseHeaders: error.responseHeaders,
    responseBody: error.responseBody,
    cause: error.cause,
    data: error.data,
    isRetryable: false
  });
}

function completeStep(state: VercelLoopState, step: StepResult<ToolSet>): VercelStepRecord {
  const message = assistantFromStep(step, state);
  const toolResults = step.toolCalls.map(call => {
    const input = isRecord(call.input) ? call.input : {};
    const domain = domainToolCall(state, call.toolCallId, call.toolName, input);
    return toolResultMessage(call.toolCallId, domain.name, state.toolResults.get(call.toolCallId), step, domain.viaToolCall);
  });
  const messages = [...state.context.messages, message, ...toolResults];
  state.context.messages.push(message, ...toolResults);
  state.newMessages.push(message, ...toolResults);
  state.completedSteps += 1;
  const record: VercelStepRecord = { requestId: step.callId, message, toolResults, messages, hadToolCalls: step.toolCalls.length > 0 };
  state.lastStep = record;
  updateStepReasoningMetadata(state, record);
  const invalidToolCall = step.toolCalls.find((call) => call.invalid
    && !InvalidToolInputError.isInstance(call.error)
    && !NoSuchToolError.isInstance(call.error));
  const truncatedToolCall = step.finishReason === "length" && step.toolCalls.length > 0;
  const unavailableToolCall = step.toolCalls.find((call) => !call.toolName.trim()
    || (!state.tools.some((candidate) => candidate.name === call.toolName) && !NoSuchToolError.isInstance(call.error)));
  if (invalidToolCall || truncatedToolCall) {
    // AI SDK 只在 stop/tool-calls 时执行客户端工具，length 下即使参数通过 schema 也不会执行；
    // 这里负责停止 Biny 续环并保留 length，让上层将任务标记为可恢复的 model_length。
    state.stopRequested = true;
    if (invalidToolCall && step.finishReason !== "length") {
      const name = invalidToolCall.toolName.trim();
      const error = name
        ? `Tool call for ${name} is invalid.`
        : "Tool call is missing a function name.";
      record.error = error;
    }
  } else if (unavailableToolCall) {
    const error = unavailableToolCall.toolName.trim()
      ? `Tool ${unavailableToolCall.toolName} not found.`
      : "Tool call is missing a function name.";
    record.error = error;
    state.stopRequested = true;
  }

  return record;
}

function turnContext(state: VercelLoopState, record: VercelStepRecord): AgentLoopTurnContext {
  return {
    requestId: record.requestId,
    message: record.message,
    toolResults: record.toolResults,
    context: state.context,
    newMessages: state.newMessages
  };
}

async function prepareNextModelStep(state: VercelLoopState, record: VercelStepRecord): Promise<void> {
  const nextTurn = await state.config.prepareNextTurn?.(turnContext(state, record));
  if (!nextTurn) return;
  if (nextTurn.context) state.context = nextTurn.context;
  state.tools = [...(nextTurn.tools ?? state.context.tools)];
  state.context.tools = [...state.tools];
  if (nextTurn.model) {
    state.model = nextTurn.model;
    state.vercelModel = nextTurn.vercelModel ?? nextTurn.model?.vercelModel;
  } else if (nextTurn.vercelModel) {
    state.vercelModel = nextTurn.vercelModel;
  }
  state.modelOptions = nextTurn.modelOptions ?? state.modelOptions;
  if ("maxRetries" in nextTurn) state.maxRetries = nextTurn.maxRetries;
}

function appendQueuedMessages(state: VercelLoopState, messages: AgentMessage[]): AgentEvent[] {
  if (!messages.length) return [];
  state.hasPendingMessages = true;
  state.context.messages.push(...messages);
  state.newMessages.push(...messages);
  return messages.flatMap((message): AgentEvent[] => [
    { type: "message_start", message },
    { type: "message_end", message }
  ]);
}

function vercelCallSettings(state: VercelLoopState): {
  maxOutputTokens: number | undefined;
  temperature: number | undefined;
  reasoning: LanguageModelV4CallOptions["reasoning"];
  providerOptions: LanguageModelV4CallOptions["providerOptions"];
  timeout: number | undefined;
  headers: Record<string, string>;
} {
  return {
    headers: modelRequestHeaders(state.modelOptions?.requestContext, "agent"),
    maxOutputTokens: state.modelOptions?.maxOutputTokens,
    temperature: state.modelOptions?.temperature,
    reasoning: toVercelReasoning(state.modelOptions?.reasoning),
    providerOptions: vercelProviderOptions(state),
    // 调用方给出的时限是整次预算；流式空闲由 streamModelStep 的模型流 middleware 单独守护。
    timeout: state.modelOptions?.timeoutMs
  };
}

function vercelProviderOptions(state: VercelLoopState): LanguageModelV4CallOptions["providerOptions"] {
  const providerKey = sdkProviderOptionsKey(state.vercelModel?.provider);
  const resolved = providerOptionsForSdk(state.modelOptions?.providerOptions, state.vercelModel?.provider, state.model.provider);
  if (state.modelOptions?.serviceTier !== "priority" || !providerKey) {
    return resolved as LanguageModelV4CallOptions["providerOptions"];
  }
  const isOpenAiProvider = state.model.provider === "openai" || state.model.provider === "openai-codex";
  const optionsKey = isOpenAiProvider ? "openai" : providerKey;
  const tierOption = isOpenAiProvider ? { serviceTier: "priority" } : { service_tier: "priority" };
  const inherited = resolved?.[optionsKey];
  return {
    ...resolved,
    [optionsKey]: {
      ...(typeof inherited === "object" && inherited !== null && !Array.isArray(inherited) ? inherited : {}),
      ...tierOption
    }
  } as LanguageModelV4CallOptions["providerOptions"];
}

function handleVercelStreamPart(state: VercelLoopState, part: {
  type: string;
  [key: string]: unknown;
}): AgentEvent[] {
  if (part.type === "start-step") {
    state.currentText = "";
    state.currentReasoning.clear();
    state.currentToolCalls = [];
    state.widgetInputs.clear();
    return [{ type: "turn_start" }, { type: "message_start", message: emptyAssistant() }];
  }
  if (part.type === "text-delta" && typeof part.text === "string") {
    state.outputProducedSinceStep = true;
    state.currentText += part.text;
    return [{
      type: "message_update",
      message: assistantSnapshot(state),
      event: { type: "text-delta", text: part.text }
    }];
  }
  if (part.type === "reasoning-start" && typeof part.id === "string") {
    state.currentReasoning.set(part.id, {
      text: "",
      providerMetadata: providerMetadata(part.providerMetadata)
    });
    return [{
      type: "message_update",
      message: assistantSnapshot(state),
      event: { type: "reasoning-start", id: part.id, providerMetadata: providerMetadata(part.providerMetadata) }
    }];
  }
  if (part.type === "reasoning-delta" && typeof part.id === "string" && typeof part.text === "string") {
    state.outputProducedSinceStep = true;
    const reasoning = state.currentReasoning.get(part.id) ?? { text: "" };
    reasoning.text += part.text;
    reasoning.providerMetadata = providerMetadata(part.providerMetadata) ?? reasoning.providerMetadata;
    state.currentReasoning.set(part.id, reasoning);
    return [{
      type: "message_update",
      message: assistantSnapshot(state),
      event: { type: "reasoning-delta", id: part.id, text: part.text, providerMetadata: providerMetadata(part.providerMetadata) }
    }];
  }
  if (part.type === "reasoning-end" && typeof part.id === "string") {
    const reasoning = state.currentReasoning.get(part.id);
    if (reasoning) reasoning.providerMetadata = providerMetadata(part.providerMetadata) ?? reasoning.providerMetadata;
    return [{
      type: "message_update",
      message: assistantSnapshot(state),
      event: { type: "reasoning-end", id: part.id, providerMetadata: providerMetadata(part.providerMetadata) }
    }];
  }
  if (part.type === "tool-input-start" && typeof part.id === "string") {
    if (part.toolName === "WidgetRenderer" && state.widgetInputs.size < 32 && state.tools.some(tool => tool.name === "WidgetRenderer")) state.widgetInputs.set(part.id, { text: "", publishedAt: -Infinity });
    return [];
  }
  if (part.type === "tool-input-delta" && typeof part.id === "string" && typeof part.delta === "string") {
    const previous = state.widgetInputs.get(part.id);
    if (previous === undefined) return [];
    const input = previous.text + part.delta;
    if (input.length > WIDGET_MAX_HTML_LENGTH + 8_000) { state.widgetInputs.delete(part.id); return []; }
    previous.text = input;
    if (performance.now() - previous.publishedAt < 150) return [];
    const args = parseWidgetPreview(input);
    if (!args) return [];
    previous.publishedAt = performance.now();
    state.outputProducedSinceStep = true;
    return [{ type: "message_update", message: assistantSnapshot(state), event: { type: "tool-input-preview", id: part.id, name: "WidgetRenderer", arguments: args } }];
  }
  if (part.type === "tool-call" && typeof part.toolCallId === "string" && typeof part.toolName === "string") {
    state.widgetInputs.delete(part.toolCallId);
    state.outputProducedSinceStep = true;
    const input = isRecord(part.input) ? part.input : {};
    const metadata = isRecord(part.input) ? providerMetadata(part.providerMetadata) : undefined;
    const call = domainToolCall(state, part.toolCallId, part.toolName, input, metadata);
    state.currentToolCalls.push(call);
    return [{
      type: "message_update",
      message: assistantSnapshot(state),
      event: { type: "tool-call", id: call.id, name: call.name, arguments: call.arguments }
    }];
  }
  if (part.type === "finish-step") {
    return [];
  }
  if (part.type === "error") {
    const error = errorMessage(part.error);
    state.streamFailure = error;
    return [];
  }
  return [];
}

function completedStepEvents(record: VercelStepRecord): AgentEvent[] {
  return [
    { type: "message_end", message: record.message },
    {
      type: "turn_end",
      message: record.message,
      toolResults: record.toolResults,
      messages: record.messages
    }
  ];
}

function updateStepReasoningMetadata(state: VercelLoopState, record: VercelStepRecord): void {
  const previousMessage = record.message;
  const message = attachStreamedReasoningMetadata(previousMessage, state.currentReasoning);
  if (message === previousMessage) return;
  const contextIndex = state.context.messages.indexOf(previousMessage);
  if (contextIndex >= 0) state.context.messages[contextIndex] = message;
  const newMessageIndex = state.newMessages.indexOf(previousMessage);
  if (newMessageIndex >= 0) state.newMessages[newMessageIndex] = message;
  record.message = message;
  record.messages = record.messages.map((candidate) => candidate === previousMessage ? message : candidate);
}

function attachStreamedReasoningMetadata(
  message: AgentAssistantMessage,
  reasoning: Map<string, { text: string; providerMetadata?: Record<string, unknown> }>
): AgentAssistantMessage {
  const streamed = [...reasoning.values()];
  let index = 0;
  let changed = false;
  const content = message.content.map((part) => {
    if (part.type !== "reasoning") return part;
    const metadata = streamed[index++]?.providerMetadata;
    if (!metadata || part.providerMetadata) return part;
    changed = true;
    return { ...part, providerMetadata: metadata };
  });
  return changed ? { ...message, content } : message;
}

function domainToolCall(state: VercelLoopState, id: string, name: string, input: Record<string, unknown>, metadata?: Record<string, unknown>): AgentToolCallContent {
  if (name === "ToolCall" && typeof input.name === "string"
    && state.tools.some(tool => tool.deferredTarget)) {
    const args = deferredArguments(input, state.model.wireProtocol === "gemini");
    if (args) {
      const raw = input.argumentsJson;
      return { type: "toolCall", id, name: input.name, arguments: args, viaToolCall: true,
        geminiArgumentsJson: state.model.wireProtocol === "gemini" && typeof raw === "string" && raw !== JSON.stringify(args) ? raw : undefined,
        ...(metadata === undefined ? {} : { providerMetadata: metadata }) };
    }
  }
  return { type: "toolCall", id, name, arguments: name === "ToolSearch" && isRecord(input.arguments) ? input.arguments : input, ...(metadata === undefined ? {} : { providerMetadata: metadata }) };
}

function assistantFromStep(step: StepResult<ToolSet>, state: VercelLoopState): AgentAssistantMessage {
  const content: AgentAssistantMessage["content"] = [];
  // SDK content retains block-start order and assembles deltas by stream ID.
  // Rebuilding from text/reasoning/toolCalls groups would reorder signed thinking
  // and merge distinct text blocks before the next provider continuation.
  for (const part of step.content) {
    if (part.type === "text") {
      if (part.text) content.push({ type: "text", text: part.text });
    } else if (part.type === "reasoning") {
      content.push({
        type: "reasoning",
        text: part.text,
        providerMetadata: providerMetadata(part.providerMetadata)
      });
    } else if (part.type === "tool-call") {
      const metadata = isRecord(part.input) ? providerMetadata(part.providerMetadata) : undefined;
      content.push({ ...domainToolCall(state, part.toolCallId, part.toolName, isRecord(part.input) ? part.input : {}, metadata), invalid: part.invalid });
    }
  }
  return {
    role: "assistant",
    content,
    stopReason: fromVercelFinishReason(step.finishReason),
    usage: fromVercelUsage(step.usage),
    timestamp: Date.now()
  };
}

export function assistantSnapshot(state: VercelLoopState): AgentAssistantMessage {
  const content: AgentAssistantMessage["content"] = [];
  if (state.currentText) content.push({ type: "text", text: state.currentText });
  for (const reasoning of state.currentReasoning.values()) {
    if (reasoning.text) content.push({ type: "reasoning", text: reasoning.text, providerMetadata: reasoning.providerMetadata });
    else content.push({ type: "reasoning", text: "", providerMetadata: reasoning.providerMetadata });
  }
  content.push(...state.currentToolCalls);
  return {
    role: "assistant",
    content,
    timestamp: Date.now()
  };
}

function emptyAssistant(): AgentAssistantMessage {
  return { role: "assistant", content: [] };
}

function toolResultMessage(
  toolCallId: string,
  toolName: string,
  result: AgentToolResult | undefined,
  step: StepResult<ToolSet>,
  viaToolCall?: true
): AgentToolResultMessage {
  if (result) {
    return {
      role: "toolResult",
      toolCallId,
      toolName,
      viaToolCall,
      content: result.content,
      details: result.details,
      isError: result.isError,
      timestamp: Date.now()
    };
  }
  const call = step.toolCalls.find((candidate) => candidate.toolCallId === toolCallId);
  let output = step.toolResults.find((candidate) => candidate.toolCallId === toolCallId)?.output;
  if (call?.invalid && InvalidToolInputError.isInstance(call.error)) {
    // SDK 包装错误会重复完整输入；原始校验原因已经包含错误字段和约束。
    const cause = TypeValidationError.isInstance(call.error.cause) ? call.error.cause.cause : call.error.cause;
    output = `Tool was not executed. Correct the arguments and try again. ${errorMessage(cause)}`;
  } else if (call?.invalid && NoSuchToolError.isInstance(call.error)) {
    output = `Tool ${toolName} is unavailable and was not executed. Use a tool from the current tool definitions, or answer directly if the task is complete.`;
  }
  return {
    role: "toolResult",
    toolCallId,
    toolName,
    viaToolCall,
    content: [{ type: "text", text: stringify(output ?? "Tool execution returned no result.") }],
    isError: true,
    timestamp: Date.now()
  };
}
