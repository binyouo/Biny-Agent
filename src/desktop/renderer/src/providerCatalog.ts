import { lookupModelMetadata } from "../../../ai/modelMetadata.js";
import { providerDefinition } from "../../../ai/provider.js";
import { accessConnectionAlias, providerAccessPath } from "../../../ai/providerAccess.js";
import { endpointIdentity } from "../../../ai/providerRules.js";
import { resolveProviderRequestRoute } from "../../../llm/providerRequest.js";
import type { ModelProvider } from "../../../config/schema.js";
import type { DesktopModelConfigurationInput, DesktopModelLoginProvider } from "../../protocol.js";
import { openAiCodexCatalogModels } from "../../../ai/codexModels.js";
import type { ModelLimits } from "../../../config/schema.js";
import type { ModelChoice } from "../../../llm/ModelManager.js";

export interface CatalogModel {
  id: string;
  displayName: string;
  supportsThinking: boolean;
  supportsTools?: boolean;
  parallelToolCalls?: boolean;
  reasoningStream?: boolean;
  reasoningSummary?: boolean;
  supportsVision?: boolean;
  supportsAudio?: boolean;
  contextWindow?: number;
  contextWindowIsFallback?: boolean;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  limits?: ModelLimits;
  thinkingLevelMap?: DesktopModelConfigurationInput["thinkingLevelMap"];
  apiBackend?: DesktopModelConfigurationInput["apiBackend"];
  isManual?: boolean;
}

export interface AcpSetup {
  installCommand?: string;
  loginCommand: string;
  docsUrl: string;
  /** 没有安装时，Biny 会用 npx 启动，不必先安装。 */
  npx?: boolean;
}

export interface ProviderCatalogItem {
  id: string;
  value: DesktopModelConfigurationInput["providerType"];
  label: string;
  description: string;
  badge?: string;
  connectionMode: "api" | "login" | "acp";
  acpCommand?: string;
  acpArgs?: string[];
  acpSetup?: AcpSetup;
  loginProvider?: DesktopModelLoginProvider;
  baseUrl: string;
  requiresApiKey: boolean;
  modelsRequiresApiKey?: boolean;
  models: CatalogModel[];
  protocol?: DesktopModelConfigurationInput["protocol"];
  iconTone: string;
  apiKeyUrl?: string;
}

interface ApiProviderDefinition {
  id: string;
  description: string;
  badge?: string;
  modelsRequiresApiKey?: boolean;
  iconTone: string;
  modelId: string;
  modelDisplayName: string;
  supportsThinking: boolean;
  supportsVision?: boolean;
  supportsAudio?: boolean;
  contextWindow?: number;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  thinkingLevelMap?: DesktopModelConfigurationInput["thinkingLevelMap"];
}

function apiProvider(definition: ApiProviderDefinition): ProviderCatalogItem {
  const { modelId, modelDisplayName, supportsThinking, supportsVision, supportsAudio, contextWindow, maxInputTokens, maxOutputTokens, thinkingLevelMap, id, ...provider } = definition;
  const access = providerAccessPath(id);
  if (!access) throw new Error(`Provider catalog entry ${id} has no access path.`);
  const metadata = modelId ? lookupModelMetadata(access.type, modelId, access.baseUrl) : undefined;
  const resolvedContextWindow = metadata?.contextWindow ?? contextWindow;
  return {
    ...provider,
    id,
    value: access.type,
    label: access.label,
    baseUrl: access.baseUrl,
    protocol: access.protocol,
    requiresApiKey: access.requiresApiKey,
    connectionMode: "api",
    models: modelId ? [{
      id: modelId,
      displayName: modelDisplayName,
      supportsThinking: metadata?.capabilities.reasoning ?? supportsThinking,
      supportsVision: metadata?.capabilities.vision ?? supportsVision,
      supportsAudio,
      contextWindow: resolvedContextWindow,
      contextWindowIsFallback: resolvedContextWindow === undefined,
      maxInputTokens: metadata?.maxInputTokens ?? maxInputTokens,
      maxOutputTokens: metadata?.maxOutputTokens ?? maxOutputTokens,
      thinkingLevelMap: thinkingLevelMap ?? metadata?.thinkingLevelMap
    }] : [],
    apiKeyUrl: access.apiKeyUrl
  };
}

function accessFacts(id: string): { value: string; label: string; baseUrl: string; requiresApiKey: boolean } {
  const access = providerAccessPath(id);
  if (!access) throw new Error(`Provider catalog entry ${id} has no access path.`);
  return { value: access.type, label: access.label, baseUrl: access.baseUrl, requiresApiKey: access.requiresApiKey };
}

export const providerCatalog: ProviderCatalogItem[] = [
  ...[
    { id: "claude-code-acp", label: "Claude Code（ACP）", acpCommand: "claude-agent-acp", iconTone: "anthropic", acpSetup: {
      installCommand: "npm install -g @agentclientprotocol/claude-agent-acp", npx: true,
      loginCommand: "claude-agent-acp --cli auth login", docsUrl: "https://github.com/agentclientprotocol/claude-agent-acp"
    } },
    { id: "codex-acp", label: "Codex（ACP）", acpCommand: "codex-acp", iconTone: "openai", acpSetup: {
      installCommand: "npm install -g @agentclientprotocol/codex-acp", npx: true,
      loginCommand: "codex-acp cli login", docsUrl: "https://github.com/agentclientprotocol/codex-acp"
    } },
    { id: "gemini-acp", label: "Gemini CLI（ACP）", acpCommand: "gemini", acpArgs: ["--acp"], iconTone: "gemini", acpSetup: {
      installCommand: "npm install -g @google/gemini-cli", npx: true,
      loginCommand: "gemini", docsUrl: "https://geminicli.com/docs/cli/acp-mode/"
    } },
    { id: "antigravity-acp", label: "Antigravity CLI（ACP）", acpCommand: "agy", acpArgs: ["acp"], iconTone: "gemini", acpSetup: {
      loginCommand: "agy acp --login", docsUrl: "https://antigravity.google/docs/cli/acp/"
    } },
    { id: "cursor-acp", label: "Cursor（ACP）", acpCommand: "cursor-agent", acpArgs: ["acp"], acpSetup: {
      loginCommand: "cursor-agent login", docsUrl: "https://zed.dev/acp/agent/cursor"
    } },
    { id: "pi-acp", label: "Pi（ACP）", acpCommand: "pi-acp", acpSetup: {
      installCommand: "npm install -g pi-acp", npx: true, loginCommand: "pi", docsUrl: "https://github.com/svkozak/pi-acp"
    } },
    { id: "command-code-acp", label: "Command Code（ACP）", acpCommand: "commandcode", acpArgs: ["acp"], acpSetup: {
      installCommand: "npm install -g command-code", npx: true, loginCommand: "commandcode login", docsUrl: "https://commandcode.ai/docs/acp"
    } },
    { id: "deepseek-harness-acp", label: "DeepSeek Harness（ACP）", acpCommand: "dsh", acpArgs: ["--profile", "acp"], iconTone: "deepseek", acpSetup: {
      installCommand: "npm install -g @deepseek-ai/dsh", npx: true, loginCommand: "dsh web", docsUrl: "https://github.com/deepseek-ai/deepseek-harness"
    } },
    { id: "custom-acp", label: "自定义 ACP", acpCommand: "" }
  ].map((entry): ProviderCatalogItem => ({ iconTone: "compatible", ...entry, value: "acp", description: "本地外部 Agent", badge: "ACP",
    connectionMode: "acp", baseUrl: "", requiresApiKey: false, models: [] })),
  {
    id: "claude-code",
    ...accessFacts("claude-code"),
    description: "Claude Pro / Max 订阅账号登录。",
    badge: "账号",
    connectionMode: "login",
    loginProvider: "claude-code",
    iconTone: "anthropic",
    models: []
  },
  {
    id: "openai-codex",
    ...accessFacts("openai-codex"),
    description: "ChatGPT Plus / Pro 订阅账号登录。",
    badge: "账号",
    connectionMode: "login",
    loginProvider: "openai-codex",
    iconTone: "openai",
    models: openAiCodexCatalogModels.map((model) => ({
      id: model.id,
      displayName: model.displayName,
      supportsThinking: true,
      supportsVision: true,
      contextWindow: model.contextWindow,
      contextWindowIsFallback: model.contextWindow === undefined
    }))
  },
  apiProvider({ id: "anthropic", description: "Anthropic 官方接入，Claude 系列模型。", iconTone: "anthropic", modelId: "claude-sonnet-4-5", modelDisplayName: "Claude Sonnet 4.5", supportsThinking: true, supportsVision: true }),
  apiProvider({ id: "openai", description: "OpenAI 官方接入，GPT 系列模型。", iconTone: "openai", modelId: "gpt-5.2", modelDisplayName: "GPT-5.2", supportsThinking: true, supportsVision: true }),
  apiProvider({ id: "google", description: "Google AI Studio 接入，Gemini 系列模型。", iconTone: "gemini", modelId: "gemini-3.5-flash", modelDisplayName: "Gemini 3.5 Flash", supportsThinking: false, supportsVision: true }),
  apiProvider({ id: "deepseek", description: "DeepSeek 官方接入。", iconTone: "deepseek", modelId: "deepseek-v4-flash", modelDisplayName: "DeepSeek V4 Flash", supportsThinking: true, contextWindow: 1_000_000, thinkingLevelMap: { off: "none", high: "high", max: "max" } }),
  apiProvider({ id: "moonshot", description: "月之暗面官方接入，Kimi 系列模型。", iconTone: "moonshot", modelId: "kimi-k3", modelDisplayName: "Kimi K3", supportsThinking: true }),
  apiProvider({ id: "kimi-coding-plan", description: "Kimi For Coding 订阅 · Anthropic 兼容。", badge: "订阅", iconTone: "moonshot", modelId: "k3-256k", modelDisplayName: "Kimi K3 256K", supportsThinking: true }),
  apiProvider({ id: "zhipu", description: "智谱开放平台普通 API · open.bigmodel.cn。", iconTone: "zai", modelId: "glm-5.2", modelDisplayName: "GLM-5.2", supportsThinking: true }),
  apiProvider({ id: "zhipu-coding-plan", description: "智谱国内编程套餐专用接口 · open.bigmodel.cn。", badge: "订阅", iconTone: "zai", modelId: "glm-5.2", modelDisplayName: "GLM-5.2", supportsThinking: true }),
  apiProvider({ id: "zai", description: "智谱国际站普通 API · api.z.ai。", iconTone: "zai", modelId: "glm-5.2", modelDisplayName: "GLM-5.2", supportsThinking: true }),
  apiProvider({ id: "zai-coding-plan", description: "智谱国际站编程套餐专用接口 · api.z.ai。", badge: "订阅", iconTone: "zai", modelId: "glm-5.2", modelDisplayName: "GLM-5.2", supportsThinking: true }),
  apiProvider({ id: "qwen", description: "阿里云百炼接入，通义千问系列模型。", iconTone: "qwen", modelId: "qwen3.5-plus", modelDisplayName: "Qwen 3.5 Plus", supportsThinking: true }),
  apiProvider({ id: "openrouter", description: "一个密钥接入各大模型厂商。", badge: "聚合", iconTone: "openrouter", modelId: "openrouter/auto", modelDisplayName: "OpenRouter Auto", supportsThinking: true }),
  apiProvider({ id: "ollama", description: "本机运行 · 离线可用。", badge: "本地", iconTone: "ollama", modelId: "llama3.2", modelDisplayName: "Llama 3.2", supportsThinking: false }),
  { id: "openai-compatible", value: "openai-compatible", label: "自定义 OpenAI 兼容接口", description: "中转站、代理服务或自部署网关。", badge: "自定义", connectionMode: "api", baseUrl: "", requiresApiKey: true, iconTone: "compatible", models: [] }
];

type ProviderOption = ProviderCatalogItem;

export type ConnectionApiFormat = ApiFormatId | "auto";

export type ApiFormatId = "chat_completions" | "responses" | "anthropic_messages" | "google_generative_ai";

export interface ApiFormatOption {
  id: ApiFormatId;
  label: string;
  description: string;
  protocol: NonNullable<DesktopModelConfigurationInput["protocol"]>;
  apiBackend: NonNullable<DesktopModelConfigurationInput["apiBackend"]>;
  baseUrlPlaceholder: string;
  defaultBaseUrl?: string;
}

const chatCompletionsFormat: ApiFormatOption = {
  id: "chat_completions",
  label: "OpenAI Chat Completions",
  description: "最常见的兼容格式，中转站与聚合服务默认支持",
  protocol: "openai-compatible",
  apiBackend: "chat_completions",
  baseUrlPlaceholder: "https://api.example.com/v1"
};

export const apiFormatOptions: ApiFormatOption[] = [
  chatCompletionsFormat,
  {
    id: "responses",
    label: "OpenAI Responses",
    description: "OpenAI 新一代接口，部分网关仅提供该格式",
    protocol: "openai-compatible",
    apiBackend: "responses",
    baseUrlPlaceholder: "https://api.example.com/v1"
  },
  {
    id: "anthropic_messages",
    label: "Anthropic Messages",
    description: "Claude 原生协议，Claude 中转站常用",
    protocol: "anthropic",
    apiBackend: "anthropic_messages",
    baseUrlPlaceholder: "https://api.example.com"
  },
  {
    id: "google_generative_ai",
    label: "Google Gemini",
    description: "Gemini 原生 generateContent 协议",
    protocol: "openai-compatible",
    apiBackend: "google_generative_ai",
    baseUrlPlaceholder: "https://generativelanguage.googleapis.com/v1beta",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta"
  }
];

export function apiFormatOption(id: ApiFormatId): ApiFormatOption {
  return apiFormatOptions.find((option) => option.id === id) ?? chatCompletionsFormat;
}

export function apiFormatOptionsForConnection(
  providerType: string,
  protocol?: string,
  baseUrl?: string
): ApiFormatOption[] {
  if (providerType === "anthropic" || providerType === "claude-subscription") return [apiFormatOption("anthropic_messages")];
  if (providerType === "openai-codex") return [apiFormatOption("responses")];
  if (providerType === "gemini") return [chatCompletionsFormat, apiFormatOption("google_generative_ai")];
  if (providerType === "openai-compatible" && !baseUrl) return apiFormatOptions;
  if (protocol === "anthropic") return [apiFormatOption("anthropic_messages"), chatCompletionsFormat, apiFormatOption("responses")];
  if (providerType === "openai" || providerType === "openai-compatible") return [chatCompletionsFormat, apiFormatOption("responses")];
  return [chatCompletionsFormat];
}

export function apiFormatForConnection(protocol?: string, apiBackend?: string): ApiFormatId {
  if (apiBackend === "responses") return "responses";
  if (apiBackend === "google_generative_ai") return "google_generative_ai";
  if (apiBackend === "anthropic_messages" || protocol === "anthropic") return "anthropic_messages";
  return "chat_completions";
}

export function recommendedApiFormat(providerType: ModelProvider, protocol?: "anthropic" | "openai-compatible"): ApiFormatId {
  const route = resolveProviderRequestRoute(undefined, { type: providerType, protocol }, providerDefinition(providerType));
  return apiFormatForConnection(route.protocol, route.apiBackend);
}

export function providerAliasFor(option: ProviderOption, baseUrl: string): string {
  if (option.value === "acp") return option.id ?? "custom-acp";
  const access = providerAccessPath(option.id);
  if (access) return accessConnectionAlias(access);
  if (option.value !== "openai-compatible") return option.value;
  try {
    const hostname = new URL(baseUrl).hostname.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "");
    return hostname || "custom";
  } catch {
    return "custom";
  }
}

export function modelAliasFor(providerAlias: string, model: string): string {
  const normalizedProvider = providerAlias.toLowerCase();
  const normalizedModel = model.toLowerCase();
  const alias = normalizedModel === normalizedProvider || normalizedModel.startsWith(`${normalizedProvider}-`)
    ? model
    : `${providerAlias}-${model}`;
  return alias.replace(/[^a-z0-9.-]+/gi, "-");
}

function normalizedEndpoint(url: string | undefined): string {
  return endpointIdentity(url);
}

export function catalogForConnection(
  connection: { provider: string; providerType: string },
  baseUrl?: string
): ProviderCatalogItem | undefined {
  const sameType = providerCatalog.filter((item) => item.value === connection.providerType);
  if (baseUrl) {
    return providerCatalog.find((item) =>
      (item.value === connection.providerType || connection.providerType === "openai-compatible" && item.connectionMode === "api")
      && normalizedEndpoint(item.baseUrl) === normalizedEndpoint(baseUrl));
  }
  const byAlias = sameType.filter((item) => providerAliasFor(item, item.baseUrl) === connection.provider);
  if (byAlias.length === 1) return byAlias[0];
  const identities = sameType.filter((item) => item.id !== "openai-compatible");
  return identities.length === 1 ? identities[0] : undefined;
}

export function customCatalogEntry(
  connection: { provider: string; providerType: string; displayName?: string; models: ModelChoice[] },
  baseUrl: string | undefined
): ProviderCatalogItem {
  return {
    id: "custom",
    value: connection.providerType as ProviderCatalogItem["value"],
    protocol: undefined,
    label: connection.displayName ?? endpointLabel(baseUrl) ?? connection.provider,
    description: baseUrl ?? connection.providerType,
    badge: connection.providerType === "acp" ? "ACP" : "自定义",
    connectionMode: connection.providerType === "acp" ? "acp" : "api",
    baseUrl: baseUrl ?? "",
    requiresApiKey: true,
    iconTone: "compatible",
    models: connection.models.map((model) => ({
      id: model.model,
      displayName: model.displayName,
      supportsThinking: model.efforts.length > 0,
      parallelToolCalls: model.capabilities?.parallelToolCalls,
      reasoningStream: model.capabilities?.reasoningStream,
      reasoningSummary: model.capabilities?.reasoningSummary,
      supportsVision: model.capabilities?.vision,
      supportsAudio: model.capabilities?.audio,
      contextWindow: model.contextWindow,
      contextWindowIsFallback: model.contextWindowIsFallback,
      maxInputTokens: model.maxInputTokens,
      maxOutputTokens: model.maxOutputTokens,
      limits: model.limits
    }))
  };
}

function endpointLabel(baseUrl: string | undefined): string | undefined {
  if (!baseUrl) return undefined;
  try {
    return new URL(baseUrl).hostname;
  } catch {
    return undefined;
  }
}
