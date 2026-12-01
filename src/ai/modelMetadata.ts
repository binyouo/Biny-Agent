import {
  GENERATED_MODELS_DEV_CATALOG_PROVIDERS,
  GENERATED_MODELS_DEV_METADATA,
  GENERATED_MODELS_DEV_METADATA_ENDPOINTS,
  GENERATED_MODELS_DEV_PROVIDER_ALIASES
} from "./modelMetadata.generated.js";
import { completeThinkingLevelMap, inferReasoningEfforts, supportsThinkingOff, projectThinkingLevelMap, thinkingLevelMapForModel } from "./capabilities.js";
import { openAiCodexThinkingLevelMaps } from "./codexModels.js";
import type { ModelCapabilities, ModelCatalogEntry } from "./types.js";
import type { ModelPricing, ReasoningEffort, ThinkingLevelMap } from "../config/schema.js";

export interface ModelMetadata {
  displayName: string;
  description?: string;
  contextWindow: number;
  maxInputTokens?: number;
  maxOutputTokens: number;
  capabilities: Partial<ModelCapabilities>;
  reasoningEfforts: ReasoningEffort[];
  thinkingLevelMap?: ThinkingLevelMap;
  knowledgeCutoff?: string;
  structuredOutput?: boolean;
  lastUpdated?: string;
  modalities?: {
    input: string[];
    output: string[];
  };
  pricing?: ModelPricing;
}

export const generatedModelProviderTypes = [...GENERATED_MODELS_DEV_CATALOG_PROVIDERS];

export function accessPathThinkingLevelMap(providerType: string, modelId: string): ThinkingLevelMap | undefined {
  const map = providerType === "openai-codex" ? openAiCodexThinkingLevelMaps[modelId] : undefined;
  return map ? { ...map } : undefined;
}

const openAiCodexContextWindows: Record<string, number> = {
  "gpt-5.6-sol": 372_000,
  "gpt-5.5": 272_000,
  "gpt-5.4": 272_000,
  "gpt-5.4-mini": 272_000
};

export function lookupModelMetadata(
  providerType: string,
  modelId: string,
  baseUrl?: string
): ModelMetadata | undefined {
  const accessPath = baseUrl ? metadataProviderForEndpoint(baseUrl) ?? providerType : providerType;
  const provider = generatedProviderType(accessPath);
  const metadata = GENERATED_MODELS_DEV_METADATA[provider]?.[modelId.trim()]
    ?? openCodeKnownModelMetadata(baseUrl, modelId);
  if (!metadata || accessPath !== "openai-codex") return metadata;
  const contextWindow = openAiCodexContextWindows[modelId.trim()];
  return contextWindow === undefined ? metadata : { ...metadata, contextWindow };
}

export function metadataProviderForEndpoint(baseUrl: string): string | undefined {
  try {
    const url = new URL(baseUrl.trim());
    if (url.username || url.password || url.search || url.hash) return undefined;
    return GENERATED_MODELS_DEV_METADATA_ENDPOINTS[`${url.origin}${url.pathname.replace(/\/+$/u, "")}`];
  } catch {
    return undefined;
  }
}

export function isOpenCodeModelEndpoint(baseUrl: string | undefined): boolean {
  return Boolean(baseUrl && /^https:\/\/opencode\.ai\/zen(?:\/go)?\/v1\/?$/u.test(baseUrl.trim()));
}

export function inferThinkingLevelMap(
  modelId: string,
  generatedThinkingLevelMap?: ThinkingLevelMap
): ThinkingLevelMap | undefined {
  const declared = hasThinkingLevels(generatedThinkingLevelMap) ? generatedThinkingLevelMap : vendorThinkingLevelMap(modelId);
  if (declared && hasThinkingLevels(declared)) return completeThinkingLevelMap(declared, supportsThinkingOff(modelId));
  const efforts = inferReasoningEfforts(modelId);
  return efforts.length ? thinkingLevelMapForModel(modelId, true, efforts) : undefined;
}

function hasThinkingLevels(map: ThinkingLevelMap | undefined): map is ThinkingLevelMap {
  return Boolean(map && Object.entries(map).some(([level, native]) => level !== "off" && native !== null));
}

const vendorMetadataProviders: ReadonlyArray<readonly [RegExp, string]> = [
  [/^claude-/u, "anthropic"],
  [/^(?:gpt-|o[1-9](?:$|-)|codex-)/u, "openai"],
  [/^gemini-/u, "gemini"],
  [/^deepseek-/u, "deepseek"],
  [/^kimi-/u, "kimi"],
  [/^glm-/u, "zai"],
  [/^qw[eq]n/u, "qwen"]
];

export function vendorThinkingLevelMap(modelId: string): ThinkingLevelMap | undefined {
  const id = (modelId.trim().split("/").pop() ?? "").toLowerCase();
  const provider = vendorMetadataProviders.find(([pattern]) => pattern.test(id))?.[1];
  const metadata = provider ? GENERATED_MODELS_DEV_METADATA[provider]?.[id] : undefined;
  if (!metadata) return undefined;
  if (metadata.thinkingLevelMap) return { ...metadata.thinkingLevelMap };
  return metadata.reasoningEfforts.length ? thinkingLevelMapForModel(id, true, metadata.reasoningEfforts) : undefined;
}

function openCodeKnownModelMetadata(baseUrl: string | undefined, modelId: string): ModelMetadata | undefined {
  if (!isOpenCodeModelEndpoint(baseUrl)) return undefined;
  const normalized = modelId.trim();
  if (normalized === "deepseek-v4-flash" || normalized === "deepseek-v4-pro") {
    return GENERATED_MODELS_DEV_METADATA.deepseek?.[normalized];
  }
  if (normalized === "minimax-m3") {
    return GENERATED_MODELS_DEV_METADATA.openrouter?.["minimax/minimax-m3"];
  }
  return undefined;
}

export function generatedProviderModels(providerType: string): ModelCatalogEntry[] {
  if (!GENERATED_MODELS_DEV_METADATA[providerType]) return [];
  const provider = generatedProviderType(providerType);
  return Object.entries(GENERATED_MODELS_DEV_METADATA[provider] ?? {})
    .filter(([, metadata]) => metadata.capabilities.tools === true)
    .map(([id, metadata]) => metadataToCatalogEntry(id, metadata, providerType));
}

function generatedProviderType(providerType: string): string {
  let current = providerType;
  const visited = new Set<string>();
  while (GENERATED_MODELS_DEV_PROVIDER_ALIASES[current] && !visited.has(current)) {
    visited.add(current);
    current = GENERATED_MODELS_DEV_PROVIDER_ALIASES[current]!;
  }
  return current;
}

function metadataToCatalogEntry(id: string, metadata: ModelMetadata, provider: string): ModelCatalogEntry {
  return {
    id,
    displayName: metadata.displayName,
    provider,
    description: metadata.description,
    contextWindow: metadata.contextWindow,
    maxInputTokens: metadata.maxInputTokens,
    maxOutputTokens: metadata.maxOutputTokens,
    capabilities: { ...metadata.capabilities },
    reasoningEfforts: [...metadata.reasoningEfforts],
    reasoningEffortsSource: metadata.reasoningEfforts.length ? "declared" : undefined,
    thinkingLevelMap: metadata.thinkingLevelMap
      ? completeThinkingLevelMap(metadata.thinkingLevelMap, supportsThinkingOff(id))
      : metadata.reasoningEfforts.length ? thinkingLevelMapForModel(id, true, metadata.reasoningEfforts) : undefined,
    pricing: metadata.pricing ? { ...metadata.pricing } : undefined
  };
}

export function thinkingLevelMapForEfforts(efforts: readonly ReasoningEffort[]): ThinkingLevelMap {
  return projectThinkingLevelMap(efforts, true);
}
