import type { ReasoningNamespace } from "./providerRules.js";
import type { ModelApiBackend, ModelCompatibility, ModelPricing, ModelProvider, ProviderConfig, ReasoningEffort, ThinkingLevelMap } from "../config/schema.js";

export type AiProtocol = "anthropic" | "openai-compatible";
export type AiAuthMode = "api-key" | "bearer" | "oauth-bearer";
export type ProviderEmbeddingWire = "openai-compatible" | "google-generative-ai";

export interface ProviderEmbeddingModelDefinition {
  id: string;
  displayName: string;
  description?: string;
  dimensions?: number;
  recommendedThreshold: number;
}

export interface ProviderEmbeddingDefinition {
  wire: ProviderEmbeddingWire;
  models: readonly ProviderEmbeddingModelDefinition[];
}

export interface ModelCapabilities {
  tools: boolean;
  parallelToolCalls: boolean;
  reasoning: boolean;
  reasoningStream: boolean;
  reasoningSummary: boolean;
  vision?: boolean;
  audio: boolean;
  streaming: boolean;
  serviceTiers?: Array<"priority">;
}

export interface ModelLimits {
  maxInputTokens?: number;
  reasoningReserveTokens?: number;
  toolSchemaReserveTokens?: number;
  systemPromptReserveTokens?: number;
  protocolSafetyMarginTokens?: number;
}

export interface ModelContextBudget {
  modelAlias?: string;
  contextWindow: number;
  contextWindowIsFallback: boolean;
  effectiveContextWindow?: number;
  effectiveContextWindowPercent?: number;
  contextReserveTokens?: number;
  autoCompactTokenLimit?: number;
  maxInputTokens: number;
  maxOutputTokens: number | undefined;
  outputReserveTokens?: number;
  reasoningReserveTokens?: number;
  toolSchemaReserveTokens?: number;
  systemPromptReserveTokens?: number;
  protocolSafetyMarginTokens?: number;
}

export interface ProviderModelDefaults {
  capabilities: Partial<ModelCapabilities>;
  contextWindow?: number;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  limits?: ModelLimits;
  reasoningEfforts?: ReasoningEffort[];
  thinkingLevelMap?: ThinkingLevelMap;
  inferReasoningFromId?: boolean;
}

export interface ProviderDefinition {
  type: ModelProvider;
  name?: string;
  protocol: AiProtocol;
  api?: ModelApiBackend;
  baseUrl?: string;
  apiKeyEnv?: string;
  requiresApiKey: boolean;
  modelsRequiresApiKey?: boolean;
  authModes: AiAuthMode[];
  reasoningProtocol?: ReasoningNamespace;
  embedding?: ProviderEmbeddingDefinition;
  modelDefaults?: ProviderModelDefaults;
  fetchModels?: (context: {
    providerAlias: string;
    config: ProviderConfig;
    signal?: AbortSignal;
    fetcher?: typeof globalThis.fetch;
  }) => Promise<readonly ModelCatalogEntry[]>;
  filterModels?: (
    models: readonly ModelCatalogEntry[],
    context: { configured: boolean; authMode: AiAuthMode | undefined }
  ) => readonly ModelCatalogEntry[];
}

export interface ModelCatalogEntry {
  id: string;
  displayName: string;
  provider: string;
  embedding?: boolean;
  description?: string;
  showInPicker?: boolean;
  contextWindow: number | undefined;
  maxInputTokens?: number;
  maxOutputTokens: number | undefined;
  limits?: ModelLimits;
  capabilities: Partial<ModelCapabilities>;
  reasoningEfforts: ReasoningEffort[];
  reasoningEffortsSource?: "declared" | "inferred";
  thinkingLevelMap?: ThinkingLevelMap;
  apiBackend?: ModelApiBackend;
  baseUrl?: string;
  headers?: Record<string, string>;
  compatibility?: ModelCompatibility;
  pricing?: ModelPricing;
}

export interface CatalogProviderRequest {
  alias: string;
  config: ProviderConfig;
  definition: ProviderDefinition;
}
