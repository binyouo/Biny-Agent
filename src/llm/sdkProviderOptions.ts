/**
 * Biny 按推理协议名（deepseek、openai、alibaba…）生成 provider options，
 * 但 AI SDK 的 openai-compatible provider 只按连接名（createOpenAICompatible 的 name）读取，
 * 其他命名空间会被整体忽略。这里在连接名下补一份同样的选项，主循环与辅助调用共用。
 */
import { REASONING_NAMESPACES } from "../ai/providerRules.js";

/** Anthropic SDK 固定读取 anthropic 命名空间，不需要复制。 */
const COPYABLE_NAMESPACES = REASONING_NAMESPACES.filter((namespace) => namespace !== "anthropic");

export function sdkProviderOptionsKey(sdkProvider: string | undefined): string | undefined {
  const key = sdkProvider?.split(".", 1)[0]?.trim();
  return key || undefined;
}

export function providerOptionsForSdk<T extends Record<string, unknown> | undefined>(
  providerOptions: T,
  sdkProvider: string | undefined,
  connectionType?: string
): T {
  const key = sdkProviderOptionsKey(sdkProvider);
  if (!providerOptions || !key || providerOptions[key] !== undefined) return providerOptions;
  const source = connectionType !== undefined && providerOptions[connectionType] !== undefined
    ? connectionType
    : COPYABLE_NAMESPACES.find((namespace) => providerOptions[namespace] !== undefined);
  return source === undefined ? providerOptions : { ...providerOptions, [key]: providerOptions[source] };
}
