import { anthropicVersionedBaseUrl, mergeProviderHeaders, normalizeBaseUrl, providerAuthHeaders } from "../ai/providerRules.js";
import type { AgentModel, ToolModelThinking } from "../agent/core/types.js";
import type { AgentConfig, ModelAliasConfig } from "../config/schema.js";
import type { AgentConfigStore } from "../config/store.js";
import { createHash } from "node:crypto";
import { createProviderCredentialPersistence } from "./modelFactory.js";
import { ModelRegistry } from "./ModelRegistry.js";
import { ProviderRegistry, type ProviderCredentialPersistence, type ProviderRuntime } from "./ProviderRuntime.js";
import { resolveProviderRequestRoute } from "./providerRequest.js";
import { openAiCodexHeaders } from "./subscriptionAuth.js";

const toolModelPreferences: Record<string, readonly string[]> = {
  openai: ["gpt-4o-mini", "gpt-4o-mini-2024-07-18", "gpt-4o", "gpt-4o-2024-11-20"],
  anthropic: ["claude-haiku-4-5-20251001", "claude-3-5-haiku-20241022", "claude-3-haiku-20240307"],
  gemini: ["gemini-2.5-flash", "gemini-2.0-flash", "gemini-2.0-flash-exp", "gemini-1.5-flash"],
  "claude-subscription": ["claude-haiku-4-5-20251001", "claude-3-5-haiku-20241022"],
  deepseek: ["deepseek-chat"],
  openrouter: [],
  custom: [],
  plugin: []
};
const transportHeaders = new Set(["user-agent", "accept", "accept-encoding", "content-type", "connection", "cache-control", "pragma", "openai-beta"]);

/** 复制一份带强度的模型：同一个对象也可能正用于聊天，不能直接改。 */
export function withToolModelThinking(model: AgentModel, thinking: ToolModelThinking | undefined): AgentModel {
  return { ...model, auxiliaryThinking: thinking ?? "least" };
}

export type MemoryModelField = "memoryModel" | "rewriteModel" | "extractModel";

export interface ToolModelCandidate {
  model: AgentModel;
  failureDomain: string;
}

export interface ToolModelReference {
  provider: ProviderRuntime;
  model: ModelAliasConfig;
}

export function resolveToolModelReference(registry: ProviderRegistry, config: AgentConfig, ref: string): ToolModelReference | undefined {
  if (config.models[ref]) return registry.forModel(ref);
  const slash = ref.indexOf("/");
  if (slash <= 0) return undefined;
  const providerAlias = ref.slice(0, slash);
  const provider = registry.get(providerAlias);
  if (!provider) return undefined;
  return { provider, model: provider.resolveModel({ provider: providerAlias, model: ref.slice(slash + 1) }) };
}

export function resolveToolModelCandidates(config: AgentConfig, credentials?: ProviderCredentialPersistence): readonly ToolModelCandidate[] {
  const providers = new ProviderRegistry(config, [], undefined, undefined, undefined, credentials);
  return toolModelAliases(config).flatMap((ref) => {
    try {
      const resolved = resolveToolModelReference(providers, config, ref);
      if (!resolved) return [];
      const { provider, model } = resolved;
      const apiKey = provider.config.apiKey
        ?? process.env[provider.config.apiKeyEnv ?? provider.definition.apiKeyEnv ?? ""];
      const { wire } = resolveProviderRequestRoute(model, provider.config, provider.definition);
      const headers = new Headers({
        ...(provider.config.type === "openai-codex" ? openAiCodexHeaders(apiKey) : {}),
        ...mergeProviderHeaders([provider.config.headers, model.headers], providerAuthHeaders(wire, provider.config.authMode, apiKey))
      });
      const baseUrl = normalizeBaseUrl(model.baseUrl ?? provider.config.baseUrl ?? provider.definition.baseUrl!);
      const endpoint = new URL(wire === "anthropic" ? anthropicVersionedBaseUrl(baseUrl) : baseUrl);
      endpoint.hash = "";
      const failureDomain = createHash("sha256").update(JSON.stringify({
        endpoint: endpoint.toString(),
        oauthRefreshToken: provider.config.authMode === "oauth-bearer" ? provider.config.oauth?.refreshToken : undefined,
        headers: [...headers].filter(([name]) => !transportHeaders.has(name)).sort(([left], [right]) => left.localeCompare(right))
      })).digest("hex");
      return [{ model: withToolModelThinking(provider.createModelSettings(config, model).model, config.toolModelThinking), failureDomain }];
    } catch {
      return [];
    }
  });
}

export function resolveMemoryModelAlias(config: AgentConfig, field: MemoryModelField = "memoryModel"): string | undefined {
  return resolveToolModelAlias({
    ...config,
    toolModel: config.context.memory[field] ?? config.context.memory.memoryModel ?? config.toolModel
  });
}

/** 没有单独指定记忆模型时用的就是工具模型，思考强度也跟着它。 */
export function memoryUsesToolModel(config: AgentConfig, field: MemoryModelField = "memoryModel"): boolean {
  return config.context.memory[field] === undefined && config.context.memory.memoryModel === undefined;
}

export function resolveToolModelAlias(config: AgentConfig): string | undefined {
  return toolModelAliases(config)[0];
}

function toolModelAliases(config: AgentConfig): string[] {
  const providers = new ProviderRegistry(config);
  const registry = new ModelRegistry(config, providers);
  if (config.toolModel) {
    const selected = registry.resolve(config.toolModel);
    return selected?.source === "configured" && config.providers[selected.providerAlias]?.type !== "acp" && registry.isAvailable(selected) ? [selected.alias] : [];
  }
  const providerOrder = Object.keys(toolModelPreferences);
  const typeIndex = (provider: string): number => {
    const index = providerOrder.indexOf(config.providers[provider]?.type ?? "custom");
    return index < 0 ? providerOrder.length : index;
  };
  const providerAliases = Object.keys(config.providers).sort((left, right) => typeIndex(left) - typeIndex(right));
  const dynamic = providerAliases.flatMap((providerAlias) => {
    const type = config.providers[providerAlias]?.type ?? "custom";
    const provider = providers.get(providerAlias);
    // 第三方地址不一定提供官方的小模型，只用用户在这个连接里添加过的型号。
    if (type === "acp" || !provider || !usesOfficialEndpoint(provider)) return [];
    return (toolModelPreferences[type] ?? [])
      .filter((modelId) => provider.isConfigured({ provider: providerAlias, model: modelId }))
      .map((modelId) => `${providerAlias}/${modelId}`);
  });
  const dynamicSet = new Set(dynamic);
  const priority = (provider: string, model: string): [number, number, number] => {
    const type = config.providers[provider]?.type ?? "custom";
    const providerIndex = providerOrder.indexOf(type);
    const modelIndex = Object.hasOwn(toolModelPreferences, type) ? toolModelPreferences[type]!.indexOf(model) : -1;
    return [modelIndex < 0 ? 1 : 0, providerIndex < 0 ? providerOrder.length : providerIndex, modelIndex < 0 ? Number.MAX_SAFE_INTEGER : modelIndex];
  };
  const candidates = Object.keys(config.models).flatMap((alias) => {
    const model = registry.resolve(alias);
    return model && config.providers[model.providerAlias]?.type !== "acp" && registry.isAvailable(model) ? [model] : [];
  });
  const configured = candidates.filter((candidate) => !dynamicSet.has(`${candidate.providerAlias}/${candidate.model.model}`));
  const defaultAlias = registry.resolve(config.defaultModel)?.alias;
  configured.sort((left, right) => {
    const a = priority(left.providerAlias, left.model.model);
    const b = priority(right.providerAlias, right.model.model);
    return a[0] - b[0]
      || (a[0] === 1 ? Number(right.alias === defaultAlias) - Number(left.alias === defaultAlias) : 0)
      || a[1] - b[1] || a[2] - b[2];
  });
  return [...dynamic, ...configured.map((candidate) => candidate.alias)];
}

function usesOfficialEndpoint(provider: ProviderRuntime): boolean {
  const { baseUrl } = provider.config;
  if (!baseUrl) return true;
  try {
    return new URL(baseUrl).host === new URL(provider.definition.baseUrl ?? "").host;
  } catch {
    return false;
  }
}

/** 读取配置并解析工具模型。 */
export async function loadToolModel(store: AgentConfigStore, workspaceRoot?: string): Promise<AgentModel | undefined> {
  return resolveToolModel(await store.load(workspaceRoot), createProviderCredentialPersistence(store, workspaceRoot));
}

/** 账号登录会在请求时续期并换发凭据，`credentials` 负责保存；不保存会让已有的登录失效。 */
export function resolveToolModel(config: AgentConfig, credentials: ProviderCredentialPersistence): AgentModel | undefined {
  const ref = resolveToolModelAlias(config);
  if (!ref) return undefined;
  try {
    const registry = new ProviderRegistry(config, [], undefined, undefined, undefined, credentials);
    const resolved = resolveToolModelReference(registry, config, ref);
    return resolved ? withToolModelThinking(resolved.provider.createModelSettings(config, resolved.model).model, config.toolModelThinking) : undefined;
  } catch {
    return undefined;
  }
}
