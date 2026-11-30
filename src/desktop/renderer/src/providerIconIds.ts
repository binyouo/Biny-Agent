/**
 * 内置目录服务商 → 品牌图标 id 对照表。
 *
 * 键是入口 id，值是 assets/provider-icon-data 中真实存在的图标 id（大小写敏感），
 * 两者都取自共享入口表 ai/providerAccess.ts，这里只做投影。
 * 这里查不到的（custom / openai-compatible 这类没有品牌的服务商）返回 undefined，
 * 交给 ProviderBrandGlyph 的手写字形兜底。
 */
import { PROVIDER_ACCESS_PATHS } from "../../../ai/providerAccess.js";

export const PROVIDER_CATALOG_ICON_IDS: Record<string, string> = Object.fromEntries(
  PROVIDER_ACCESS_PATHS.flatMap((path) => path.iconId ? [[path.id, path.iconId]] : [])
);

/**
 * 这个服务商是不是自带品牌图标。
 *
 * 自带图标的是内置目录服务商（DeepSeek、OpenAI、Anthropic…）——图标是它的**品牌标识**，
 * 不是用户的偏好，所以界面不给选择入口，解析时也一律用自带的那个。
 */
export function hasBuiltInProviderIcon(catalogId: string | undefined): boolean {
  return catalogId !== undefined && Object.hasOwn(PROVIDER_CATALOG_ICON_IDS, catalogId);
}

/**
 * 解析一个服务商该显示哪个品牌图标。
 *
 * 顺序**不是**"用户选的优先"：自带图标的一律用自带的（biny：「DeepSeek 他都是用他自带的」），
 * 只有没有自带图标的自定义服务商，才用配置里存下来的那个。
 * 两者都没有 → undefined，渲染层退回 ProviderBrandGlyph 的手写字形。
 */
/**
 * 按模型 id 识别模型家族的品牌图标。
 *
 * 用于中转站、自建网关这类认不出服务商的连接：服务商没有品牌时，展示模型本身的品牌。
 * 只看 id 最后一段（`deepseek/deepseek-v4` 取 `deepseek-v4`），认不出返回 undefined。
 */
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

export function resolveProviderIconId(icon: string | undefined, catalogId: string | undefined): string | undefined {
  const builtIn = catalogId ? PROVIDER_CATALOG_ICON_IDS[catalogId] : undefined;
  return builtIn ?? icon;
}
