import type { ModelProvider, ProviderConfig } from "../config/schema.js";
import { builtinProviderModels } from "./builtinModels.js";
import { primaryAccessPath } from "./providerAccess.js";
import { canonicalProviderType } from "./providerRules.js";
import type { ModelCatalogEntry, ProviderDefinition, ProviderModelDefaults } from "./types.js";

export interface ProviderRegistration {
  definition: ProviderDefinition;
  models: ModelCatalogEntry[];
}

export class ProviderDefinitionRegistry {
  private readonly registrations = new Map<string, ProviderRegistration>();

  constructor(registrations: readonly ProviderRegistration[] = []) {
    for (const registration of registrations) this.register(registration.definition, registration.models);
  }

  register(definition: ProviderDefinition, models: readonly ModelCatalogEntry[] = []): void {
    this.registrations.set(definition.type, {
      definition,
      models: models.map((model) => ({ ...model }))
    });
  }

  get(type: string): ProviderRegistration | undefined {
    const registration = this.registrations.get(type);
    return registration
      ? { definition: registration.definition, models: registration.models.map((model) => ({ ...model })) }
      : undefined;
  }

  list(): ProviderRegistration[] {
    return [...this.registrations.values()].map((registration) => ({
      definition: registration.definition,
      models: registration.models.map((model) => ({ ...model }))
    }));
  }

  clone(): ProviderDefinitionRegistry {
    return new ProviderDefinitionRegistry(this.list());
  }
}

const definitions: ProviderDefinition[] = [
  definition("acp", undefined, undefined, { requiresApiKey: false, modelDefaults: { capabilities: { tools: true, streaming: true } } }),
  definition("anthropic", accessBaseUrl("anthropic"), "ANTHROPIC_API_KEY", { protocol: "anthropic", api: "anthropic_messages", reasoningProtocol: "anthropic", modelDefaults: reasoningProviderDefaults() }),
  definition("claude-subscription", accessBaseUrl("claude-subscription"), undefined, { protocol: "anthropic", api: "anthropic_messages", authModes: ["oauth-bearer"], reasoningProtocol: "anthropic", modelDefaults: reasoningProviderDefaults() }),
  definition("openai-codex", accessBaseUrl("openai-codex"), undefined, { api: "responses", authModes: ["oauth-bearer"], reasoningProtocol: "openai", modelDefaults: responseReasoningProviderDefaults() }),
  definition("openai", accessBaseUrl("openai"), "OPENAI_API_KEY", {
    reasoningProtocol: "openai",
    embedding: openAiEmbeddingDefinition(),
    modelDefaults: reasoningProviderDefaults()
  }),
  definition("gemini", accessBaseUrl("gemini"), "GEMINI_API_KEY", {
    reasoningProtocol: "google",
    embedding: geminiOpenAiEmbeddingDefinition(),
    modelDefaults: reasoningProviderDefaults()
  }),
  definition("deepseek", accessBaseUrl("deepseek"), "DEEPSEEK_API_KEY", { reasoningProtocol: "deepseek", modelDefaults: reasoningProviderDefaults() }),
  definition("kimi", accessBaseUrl("kimi"), "MOONSHOT_API_KEY", { reasoningProtocol: "moonshotai", modelDefaults: reasoningProviderDefaults() }),
  definition("qwen", accessBaseUrl("qwen"), "DASHSCOPE_API_KEY", { reasoningProtocol: "alibaba", modelDefaults: reasoningProviderDefaults() }),
  definition("zai", accessBaseUrl("zai"), "ZAI_API_KEY", { modelDefaults: reasoningProviderDefaults() }),
  definition("openrouter", accessBaseUrl("openrouter"), "OPENROUTER_API_KEY", { embedding: openRouterEmbeddingDefinition() }),
  definition("ollama", accessBaseUrl("ollama"), undefined, { requiresApiKey: false }),
  definition("openai-compatible", undefined, undefined, {
    embedding: { wire: "openai-compatible", models: [] },
    modelDefaults: reasoningProviderDefaults()
  })
];

export function createBuiltinProviderRegistry(): ProviderDefinitionRegistry {
  return new ProviderDefinitionRegistry(definitions.map((item) => ({
    definition: item,
    models: builtinProviderModels[item.type] ?? []
  })));
}

const defaultRegistry = createBuiltinProviderRegistry();

export function providerDefinition(type: ModelProvider, registry: ProviderDefinitionRegistry = defaultRegistry): ProviderDefinition {
  const canonical = canonicalProviderType(type);
  return registry.get(canonical)?.definition ?? definition(canonical, undefined, undefined);
}

function accessBaseUrl(type: string): string {
  const baseUrl = primaryAccessPath(type)?.baseUrl;
  if (!baseUrl) throw new Error(`Built-in provider ${type} has no primary access path.`);
  return baseUrl;
}

export function providerApiBackend(config: ProviderConfig, provider: ProviderDefinition): ProviderDefinition["api"] {
  if (config.apiBackend) return config.apiBackend;
  if (config.protocol === "anthropic") return "anthropic_messages";
  if (config.protocol === "openai-compatible" && provider.api === "anthropic_messages") return "chat_completions";
  return provider.api;
}

export function providerProtocol(config: ProviderConfig, provider: ProviderDefinition): ProviderDefinition["protocol"] {
  const apiBackend = providerApiBackend(config, provider);
  if (apiBackend === "anthropic_messages") return "anthropic";
  if (apiBackend === "chat_completions" || apiBackend === "responses" || apiBackend === "google_generative_ai") return "openai-compatible";
  return config.protocol ?? provider.protocol;
}

function definition(
  type: string,
  baseUrl: string | undefined,
  apiKeyEnv: string | undefined,
  overrides: Partial<ProviderDefinition> = {}
): ProviderDefinition {
  return {
    type,
    name: overrides.name ?? primaryAccessPath(type)?.label,
    protocol: overrides.protocol ?? "openai-compatible",
    api: overrides.api ?? (overrides.protocol === "anthropic" ? "anthropic_messages" : "chat_completions"),
    baseUrl,
    apiKeyEnv,
    requiresApiKey: overrides.requiresApiKey ?? true,
    modelsRequiresApiKey: overrides.modelsRequiresApiKey,
    authModes: overrides.authModes ?? ["api-key"],
    reasoningProtocol: overrides.reasoningProtocol,
    embedding: overrides.embedding,
    modelDefaults: {
      capabilities: {
        tools: true,
        streaming: true,
        ...overrides.modelDefaults?.capabilities
      },
      contextWindow: overrides.modelDefaults?.contextWindow,
      maxInputTokens: overrides.modelDefaults?.maxInputTokens,
      maxOutputTokens: overrides.modelDefaults?.maxOutputTokens,
      limits: overrides.modelDefaults?.limits,
      reasoningEfforts: overrides.modelDefaults?.reasoningEfforts,
      thinkingLevelMap: overrides.modelDefaults?.thinkingLevelMap,
      inferReasoningFromId: overrides.modelDefaults?.inferReasoningFromId
    },
    fetchModels: overrides.fetchModels,
    filterModels: overrides.filterModels
  };
}

function openAiEmbeddingDefinition(): NonNullable<ProviderDefinition["embedding"]> {
  return {
    wire: "openai-compatible",
    models: [
      {
        id: "text-embedding-3-small",
        displayName: "text-embedding-3-small",
        dimensions: 1_536,
        recommendedThreshold: 0.3
      },
      {
        id: "text-embedding-3-large",
        displayName: "text-embedding-3-large",
        dimensions: 3_072,
        recommendedThreshold: 0.3
      }
    ]
  };
}

function openRouterEmbeddingDefinition(): NonNullable<ProviderDefinition["embedding"]> {
  return {
    wire: "openai-compatible",
    models: openAiEmbeddingDefinition().models.map((model) => ({
      ...model,
      id: `openai/${model.id}`
    }))
  };
}

function geminiOpenAiEmbeddingDefinition(): NonNullable<ProviderDefinition["embedding"]> {
  return {
    wire: "openai-compatible",
    models: [{
      id: "gemini-embedding-001",
      displayName: "Gemini Embedding 001",
      dimensions: 3_072,
      recommendedThreshold: 0.35
    }]
  };
}

function reasoningProviderDefaults(): ProviderModelDefaults {
  return {
    capabilities: {
      parallelToolCalls: true,
      reasoningStream: true
    },
    reasoningEfforts: ["high", "max"],
    inferReasoningFromId: true
  };
}

function responseReasoningProviderDefaults(): ProviderModelDefaults {
  return {
    ...reasoningProviderDefaults(),
    capabilities: {
      ...reasoningProviderDefaults().capabilities,
      reasoningSummary: true
    }
  };
}
