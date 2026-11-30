export interface ProviderAccessPath {
  id: string;
  type: string;
  label: string;
  baseUrl: string;
  protocol?: "anthropic" | "openai-compatible";
  requiresApiKey: boolean;
  apiKeyUrl?: string;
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

export function primaryAccessPath(type: string): ProviderAccessPath | undefined {
  return PROVIDER_ACCESS_PATHS.find((path) => path.type === type);
}

export function accessConnectionAlias(path: ProviderAccessPath): string {
  return primaryAccessPath(path.type)?.id === path.id ? path.type : path.id;
}

export function providerTypeLabel(type: string): string | undefined {
  return primaryAccessPath(type)?.label;
}
