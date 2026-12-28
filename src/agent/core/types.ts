import type { JsonSchema } from "../../tools/schema.js";
import type { ToolNamespace } from "../../tools/types.js";
import type { ActivityModelRuntime } from "../../activity/types.js";
import type { ActivityDataResidency } from "../../activity/settings.js";
import type { ReasoningEffort } from "../../config/schema.js";
import type { PromptEpochReason, PromptShapeDiagnostic, PromptShapeStatus } from "../../llm/promptCache.js";
import type { LanguageModelV4 } from "@ai-sdk/provider";

export type AgentTextContent = { type: "text"; text: string };
/** `path` 是附件的保存位置，模型看不到图片时用来说明图片在哪里。 */
export type AgentImageContent = { type: "image"; data: string; mimeType: string; path?: string };
export type AgentAudioContent = { type: "audio"; data: string; mimeType: string };
export type AgentReasoningContent = {
  type: "reasoning";
  text: string;
  providerMetadata?: Record<string, unknown>;
};
export type AgentToolCallContent = {
  type: "toolCall";
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  invalid?: boolean;
  viaToolCall?: true;
  geminiArgumentsJson?: string;
  providerMetadata?: Record<string, unknown>;
};
export type AgentToolResultContent = AgentTextContent | AgentImageContent;

export type AgentMessage =
  | AgentUserMessage
  | AgentAssistantMessage
  | AgentToolResultMessage;

export interface AgentUserMessage {
  role: "user";
  content: string | Array<AgentTextContent | AgentImageContent | AgentAudioContent>;
  originalContent?: AgentUserMessage["content"];
  runtimeDateContext?: true;
  runtimeContext?: string;
  emotionSnapshot?: string;
  sentAt?: string;
  sentAtTimeZone?: string;
  timestamp?: number;
}

export interface AgentAssistantMessage {
  role: "assistant";
  content: Array<AgentTextContent | AgentReasoningContent | AgentToolCallContent>;
  stopReason?: AgentStopReason;
  usage?: AgentUsage;
  errorMessage?: string;
  timestamp?: number;
}

export interface AgentToolResultMessage {
  viaToolCall?: true;
  role: "toolResult";
  toolCallId: string;
  toolName: string;
  content: AgentToolResultContent[];
  details?: unknown;
  requestSnapshot?: { content: AgentToolResultContent[]; details?: unknown };
  isError?: boolean;
  timestamp?: number;
}

export type AgentStopReason = "stop" | "tool-calls" | "length" | "error" | "aborted" | "other";

export interface AgentUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  reasoningTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  cacheMissTokens?: number;
}

export type ModelRequestOperation = "agent" | "compaction" | "memory" | "subagent" | "vision";

export type ModelRequestErrorCode =
  | "aborted"
  | "timeout"
  | "context_overflow"
  | "http_error"
  | "network_error"
  | "protocol_error"
  | "provider_error"
  | "unknown";

export type ModelRequestErrorPhase = "request" | "stream";

export interface ModelRequestContext {
  sessionId?: string;
  runId?: string;
  turnId?: string;
  sessionGoalId?: string;
  sessionGoalRevision?: number;
  step?: number;
  operation?: ModelRequestOperation;
  promptEpoch?: number;
  promptEpochReason?: PromptEpochReason;
  promptEpochCreatedAt?: string;
  relatedToolCallIds?: string[];
}

export interface ModelRequestAttempt {
  attempt: number;
  durationMs: number;
  status?: number;
  error?: string;
  willRetry: boolean;
  retryDelayMs?: number;
}

export interface ModelRequestMetrics {
  requestId: string;
  provider: string;
  modelId: string;
  startedAt: string;
  durationMs: number;
  timeToFirstEventMs?: number;
  timeToFirstOutputMs?: number;
  attempts: ModelRequestAttempt[];
  status?: number;
  finishReason?: AgentStopReason;
  usage?: AgentUsage;
  error?: string;
  errorCode?: ModelRequestErrorCode;
  errorPhase?: ModelRequestErrorPhase;
  eventCount: number;
  requestContext?: ModelRequestContext;
  promptShape?: PromptShapeDiagnostic;
  promptShapeDurationMs?: number;
  promptShapeStatus?: PromptShapeStatus;
  promptShapeBudgetExceeded?: boolean;
}

export type ModelRequestObserver = (metrics: ModelRequestMetrics) => Promise<void> | void;

export interface AgentToolResult<TDetails = unknown> {
  content: AgentToolResultContent[];
  details?: TDetails;
  isError?: boolean;
  recoverableError?: boolean;
  terminate?: boolean;
  usage?: AgentUsage;
}

export type AgentToolUpdate = (update: AgentToolResult) => void;

export interface AgentTool {
  anthropicDeferredDigest?: string;
  deferredTarget?(name: string): AgentTool | undefined;
  providerTool?: "openai-apply-patch";
  promptSnippet?: string;
  promptGuidelines?: string[];
  name: string;
  label?: string;
  description: string;
  parameters: JsonSchema;
  outputSchema?: JsonSchema;
  namespace?: ToolNamespace;
  executionMode?: "parallel" | "sequential";
  execute(
    toolCallId: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    onUpdate?: AgentToolUpdate
  ): Promise<AgentToolResult>;
}

export interface AgentContext {
  systemPrompt?: string;
  messages: AgentMessage[];
  tools: AgentTool[];
}

export interface ModelStreamContext {
  systemPrompt?: string;
  messages: AgentMessage[];
  tools: AgentTool[];
}

export type CacheMarkerProtocol = "anthropic" | "openai-compatible";

export interface CacheMarkerPlan {
  protocol: CacheMarkerProtocol;
}

export interface ModelStreamOptions {
  signal?: AbortSignal;
  maxOutputTokens?: number;
  temperature?: number;
  reasoning?: "off" | ReasoningEffort;
  providerOptions?: Record<string, unknown>;
  serviceTier?: "priority";
  cacheMarkers?: CacheMarkerPlan;
  timeoutMs?: number;
  onRequestMetrics?: ModelRequestObserver;
  requestContext?: ModelRequestContext;
}

export type ToolModelThinking = "least" | "medium" | "high" | "model";

export interface AgentModel {
  wireProtocol?: "chat" | "responses" | "anthropic" | "gemini";
  provider: string;
  providerAlias?: string;
  modelId: string;
  prepareTextRequest?(signal?: AbortSignal): Promise<AgentModel>;
  /** `default` 使用型号自己的默认强度，不跟随聊天里选的强度。 */
  resolveTextReasoning?(requested: NonNullable<ModelStreamOptions["reasoning"]> | "default"): Pick<ModelStreamOptions, "reasoning" | "providerOptions">;
  /** 作为工具模型使用时的思考强度，覆盖各后台任务自带的设置。 */
  auxiliaryThinking?: ToolModelThinking;
  vercelModel?: LanguageModelV4;
  vercelOptions?: {
    providerOptions?: Record<string, unknown>;
    maxOutputTokens?: number;
    timeoutMs?: number;
    maxRetries?: number;
  };
  runtime?: ActivityModelRuntime;
  dataResidency?: ActivityDataResidency;
  supportsTools?: boolean;
  supportsVision?: boolean;
  serviceTiers?: Array<"priority">;

}

export type ModelStreamEvent =
  | { type: "start" }
  | { type: "text-delta"; text: string }
  | { type: "reasoning-start"; id: string; providerMetadata?: Record<string, unknown> }
  | { type: "reasoning-delta"; id: string; text: string; providerMetadata?: Record<string, unknown> }
  | { type: "reasoning-end"; id: string; providerMetadata?: Record<string, unknown> }
  | { type: "tool-input-start"; id: string; toolName: string }
  | { type: "tool-input-delta"; id: string; delta: string }
  | { type: "tool-input-preview"; id: string; name: string; arguments: Record<string, unknown> }
  | { type: "tool-call"; id: string; name: string; arguments: Record<string, unknown>; invalid?: boolean }
  | { type: "finish"; reason: AgentStopReason; usage?: AgentUsage }
  | { type: "error"; error: unknown };

export type AgentEvent =
  | { type: "agent_start" }
  | { type: "agent_end"; messages: AgentMessage[]; contextMessages: AgentMessage[] }
  | { type: "turn_start" }
  | { type: "turn_end"; message: AgentAssistantMessage; toolResults: AgentToolResultMessage[]; messages: AgentMessage[] }
  | { type: "message_start"; message: AgentMessage }
  | { type: "message_update"; message: AgentAssistantMessage; event: ModelStreamEvent }
  | { type: "message_end"; message: AgentMessage }
  | { type: "tool_execution_start"; toolCallId: string; toolName: string; args: Record<string, unknown> }
  | { type: "tool_execution_update"; toolCallId: string; toolName: string; update: AgentToolResult }
  | { type: "tool_execution_end"; toolCallId: string; toolName: string; result: AgentToolResult }
  /** 请求失败，正在等待第 attempt 次尝试。 */
  | { type: "provider_retry"; attempt: number; maxAttempts: number }
  | { type: "model_retry"; reason: string; attempt: number; compactedMessages: number }
  | { type: "error"; error: string; fatal: boolean; reason?: "step_limit" };

export interface AgentLoopTurnContext {
  requestId?: string;
  message: AgentAssistantMessage;
  toolResults: AgentToolResultMessage[];
  context: AgentContext;
  newMessages: AgentMessage[];
}

export interface AgentLoopNextTurnSnapshot {
  context?: AgentContext;
  model?: AgentModel;
  vercelModel?: LanguageModelV4;
  maxRetries?: number;
  modelOptions?: ModelStreamOptions;
  tools?: AgentTool[];
}

export interface AgentLoopConfig {
  model: AgentModel;
  vercelModel?: LanguageModelV4;
  maxRetries?: number;
  tools: AgentTool[];
  modelOptions?: ModelStreamOptions;
  resolveToolSearchTools?: (names: readonly string[]) => AgentTool[];
  maxSteps?: number;
  onRequestContext?: (context: ModelStreamContext) => Promise<void> | void;
  beforeToolExecution?: (message: AgentAssistantMessage) => Promise<void> | void;
  transformContext?: (messages: AgentMessage[], signal?: AbortSignal) => Promise<AgentMessage[]>;
  getSteeringMessages?: () => Promise<AgentMessage[]>;
  getQueuedMessages?: () => Promise<AgentMessage[]>;
  persistStep?: (context: AgentLoopTurnContext) => Promise<void>;
  shouldStopAfterTurn?: (context: AgentLoopTurnContext) => boolean | Promise<boolean>;
  prepareNextTurn?: (context: AgentLoopTurnContext) => Promise<AgentLoopNextTurnSnapshot | undefined>;
  recoverFromModelError?: (
    error: string,
    context: AgentContext,
    signal?: AbortSignal,
    status?: number
  ) => Promise<{ reason: string; attempt: number; compactedMessages: number } | undefined>;
  toolExecution?: "parallel" | "sequential";
}
