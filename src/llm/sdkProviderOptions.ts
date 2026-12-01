import { REASONING_NAMESPACES } from "../ai/providerRules.js";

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
