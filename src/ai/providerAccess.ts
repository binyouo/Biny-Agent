/**
 * 内置服务商的接入入口：一个类型可以有多个入口（官方 API、编程套餐、国内/国际站）。
 *
 * 这是入口事实的唯一来源：后端定义的默认端点、桌面目录、连接名、图标和标签都从这里派生。
 * 入口 id 标识入口本身；类型决定协议定义。每个类型第一个入口是主入口，它的端点就是该类型的默认端点。
 */
export interface ProviderAccessPath {
  id: string;
  type: string;
  label: string;
  baseUrl: string;
  /** 只有与类型默认协议不同的入口才声明。 */
  protocol?: "anthropic" | "openai-compatible";
  requiresApiKey: boolean;
  apiKeyUrl?: string;
  /** `assets/provider-icon-data` 中的图标 id，大小写敏感。 */
  iconId?: string;
  connectionMode: "api" | "login";
}

export const PROVIDER_ACCESS_PATHS: readonly ProviderAccessPath[] = [
  { id: "claude-code", type: "claude-subscription", label: "Claude Code", baseUrl: "https://api.anthropic.com", requiresApiKey: false, iconId: "Claude", connectionMode: "login" },
  { id: "openai-codex", type: "openai-codex", label: "OpenAI Codex", baseUrl: "https://chatgpt.com/backend-api/codex", requiresApiKey: false, iconId: "OpenAI", connectionMode: "login" },
  { id: "anthropic", type: "anthropic", label: "Anthropic", baseUrl: "https://api.anthropic.com", requiresApiKey: true, apiKeyUrl: "https://platform.claude.com/settings/keys", iconId: "Anthropic", connectionMode: "api" },
  { id: "openai", type: "openai", label: "OpenAI", baseUrl: "https://api.openai.com/v1", requiresApiKey: true, apiKeyUrl: "https://platform.openai.com/api-keys", iconId: "OpenAI", connectionMode: "api" },
  { id: "google", type: "gemini", label: "Google Gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", requiresApiKey: true, apiKeyUrl: "https://aistudio.google.com/app/apikey", iconId: "Gemini", connectionMode: "api" },
  { id: "deepseek", type: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com", requiresApiKey: true, apiKeyUrl: "https://platform.deepseek.com/api_keys", iconId: "DeepSeek", connectionMode: "api" },
  { id: "moonshot", type: "kimi", label: "Moonshot", baseUrl: "https://api.moonshot.ai/v1", requiresApiKey: true, apiKeyUrl: "https://platform.moonshot.ai/console/api-keys", iconId: "Moonshot", connectionMode: "api" },
  { id: "kimi-coding-plan", type: "kimi", label: "Kimi Coding Plan", baseUrl: "https://api.kimi.com/coding/", protocol: "anthropic", requiresApiKey: true, iconId: "Kimi", connectionMode: "api" },
  { id: "zai", type: "zai", label: "Z.AI（国际）", baseUrl: "https://api.z.ai/api/paas/v4", requiresApiKey: true, iconId: "ZAI", connectionMode: "api" },
  { id: "zai-coding-plan", type: "zai", label: "Z.AI Coding Plan（国际）", baseUrl: "https://api.z.ai/api/coding/paas/v4", requiresApiKey: true, iconId: "ZAI", connectionMode: "api" },
  { id: "zhipu", type: "zai", label: "智谱（国内）", baseUrl: "https://open.bigmodel.cn/api/paas/v4", requiresApiKey: true, iconId: "Zhipu", connectionMode: "api" },
  { id: "zhipu-coding-plan", type: "zai", label: "智谱 Coding Plan（国内）", baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4", requiresApiKey: true, iconId: "Zhipu", connectionMode: "api" },
  { id: "qwen", type: "qwen", label: "Qwen", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", requiresApiKey: true, apiKeyUrl: "https://bailian.console.aliyun.com/?tab=model#/api-key", iconId: "Qwen", connectionMode: "api" },
  { id: "openrouter", type: "openrouter", label: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", requiresApiKey: true, apiKeyUrl: "https://openrouter.ai/settings/keys", iconId: "OpenRouter", connectionMode: "api" },
  { id: "ollama", type: "ollama", label: "Ollama", baseUrl: "http://127.0.0.1:11434/v1", requiresApiKey: false, iconId: "Ollama", connectionMode: "api" }
];

export function providerAccessPath(id: string): ProviderAccessPath | undefined {
  return PROVIDER_ACCESS_PATHS.find((path) => path.id === id);
}

/** 类型的主入口：同类型第一个入口，它的端点是该类型的默认端点。 */
export function primaryAccessPath(type: string): ProviderAccessPath | undefined {
  return PROVIDER_ACCESS_PATHS.find((path) => path.type === type);
}

/**
 * 入口保存成连接时使用的连接名：主入口沿用类型名（与已有配置一致），其余入口用入口 id，
 * 同一类型的多个入口因此不会保存到同一个连接上互相覆盖。
 */
export function accessConnectionAlias(path: ProviderAccessPath): string {
  return primaryAccessPath(path.type)?.id === path.id ? path.type : path.id;
}

/** 连接所属类型的展示名：取主入口名称，未知类型返回 undefined。 */
export function providerTypeLabel(type: string): string | undefined {
  return primaryAccessPath(type)?.label;
}
