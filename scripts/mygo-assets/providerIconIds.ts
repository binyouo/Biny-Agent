import { PROVIDER_ACCESS_PATHS } from "../../src/ai/providerAccess.js";

export const PROVIDER_CATALOG_ICON_IDS: Record<string, string> = Object.fromEntries(
  PROVIDER_ACCESS_PATHS.flatMap((path) => path.iconId ? [[path.id, path.iconId]] : [])
);

export function hasBuiltInProviderIcon(catalogId: string | undefined): boolean {
  return catalogId !== undefined && Object.hasOwn(PROVIDER_CATALOG_ICON_IDS, catalogId);
}

const MODEL_FAMILY_ICON_IDS: Array<[RegExp, string]> = [
  [/deepseek/, "DeepSeek"],
  [/claude/, "Claude"],
  [/^(gpt|chatgpt|codex|o\d)(\b|-|$)/, "OpenAI"],
  [/gemma/, "Gemma"],
  [/gemini/, "Gemini"],
  [/qwen|qwq/, "Qwen"],
  [/glm/, "ChatGLM"],
  [/kimi|moonshot/, "Kimi"],
  [/grok/, "Grok"],
  [/mistral|mixtral|codestral|devstral|magistral/, "Mistral"],
  [/llama/, "Meta"],
  [/minimax/, "Minimax"],
  [/doubao/, "Doubao"],
  [/hunyuan/, "Hunyuan"],
  [/ernie/, "Wenxin"]
];

export function modelFamilyIconId(model: string): string | undefined {
  const name = model.toLowerCase().split("/").pop() ?? "";
  return MODEL_FAMILY_ICON_IDS.find(([pattern]) => pattern.test(name))?.[1];
}

/**
 * 自定义连接的名字（别名或显示名）带出的品牌：本机网关、聚合服务这类走 OpenAI 兼容接口、
 * 不在内置目录里的服务商，按名字认出品牌；认不出返回 undefined。
 */
const PROVIDER_NAME_ICON_IDS: Array<[RegExp, string]> = [
  [/magpie/, "Magpie"],
  [/opencode/, "OpenCode"]
];

export function providerNameIconId(name: string | undefined): string | undefined {
  const value = name?.toLowerCase() ?? "";
  return PROVIDER_NAME_ICON_IDS.find(([pattern]) => pattern.test(value))?.[1];
}

export function resolveProviderIconId(icon: string | undefined, catalogId: string | undefined, name?: string): string | undefined {
  const builtIn = catalogId ? PROVIDER_CATALOG_ICON_IDS[catalogId] : undefined;
  return builtIn ?? icon ?? providerNameIconId(name);
}
