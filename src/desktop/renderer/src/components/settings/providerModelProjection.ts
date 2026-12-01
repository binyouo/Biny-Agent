import type { ModelProfile, ThinkingLevelMap } from "../../../../../config/schema.js";
import type { ModelChoice } from "../../../../../llm/ModelManager.js";
import { modelCapabilities, thinkingLevelMapForModel } from "../../../../../ai/capabilities.js";
import type { DesktopModelConnection, DesktopModelConfigurationInput } from "../../../../protocol.js";

export interface ConnectionGroup {
  provider: string;
  providerType: string;
  displayName?: string;
  enabled?: boolean;
  models: ModelChoice[];
  defaultModel?: ModelChoice;
}

export function connectionLabel(models: ModelChoice[], connections: DesktopModelConnection[] = []): ConnectionGroup[] {
  const groups = new Map<string, ConnectionGroup>();
  for (const connection of connections) {
    groups.set(connection.providerAlias, {
      provider: connection.providerAlias,
      providerType: connection.providerType,
      displayName: connection.displayName,
      enabled: connection.enabled ?? true,
      models: []
    });
  }
  for (const model of models) {
    const current = groups.get(model.provider) ?? {
      provider: model.provider,
      providerType: model.providerType,
      models: []
    };
    current.models.push(model);
    if (!current.defaultModel) current.defaultModel = model;
    groups.set(model.provider, current);
  }
  return [...groups.values()];
}

export function stagedModelChoices(
  saved: ModelChoice[],
  upserts: DesktopModelConfigurationInput[],
  removeAliases: string[],
  modelProfiles: Record<string, Record<string, ModelProfile>>
): ModelChoice[] {
  const choices = new Map(saved.map((model) => [model.alias, model] as const));
  for (const alias of removeAliases) choices.delete(alias);
  for (const [alias, model] of choices) {
    const profile = modelProfiles[model.provider]?.[model.model];
    if (profile !== undefined) {
      choices.set(alias, applyModelProfileToChoice(model, profile));
    }
  }
  for (const input of upserts) {
    const existing = choices.get(input.alias);
    const profile = modelProfiles[input.providerAlias]?.[input.model];
    const previousContext = existing?.model === input.model && existing.provider === input.providerAlias
      && (input.baseUrl === undefined || input.baseUrl === existing.baseUrl) ? existing : undefined;
    const profileThinkingLevelMap = profile?.thinkingLevelMap;
    const inputThinkingLevelMap = input.thinkingLevelMap
      ?? (input.supportsThinking === true ? thinkingLevelMapForModel(input.model, true) : undefined);
    const inputEfforts = inputThinkingLevelMap
      ? Object.keys(inputThinkingLevelMap).filter((level): level is ModelChoice["efforts"][number] => level !== "off" && inputThinkingLevelMap[level] !== null)
      : [];
    choices.set(input.alias, {
      alias: input.alias,
      displayName: input.displayName,
      provider: input.providerAlias,
      providerType: input.providerType,
      model: input.model,
      modelKey: `${input.providerAlias}\u0000${input.model}`,
      supportsTools: input.supportsTools,
      capabilities: existing?.capabilities ?? {
        tools: input.supportsTools,
        parallelToolCalls: input.parallelToolCalls ?? false,
        reasoning: input.supportsThinking ?? false,
        reasoningStream: input.reasoningStream ?? false,
        reasoningSummary: input.reasoningSummary ?? false,
        vision: input.supportsVision,
        audio: input.supportsAudio ?? false,
        streaming: true
      },
      contextWindow: profile?.contextWindow ?? input.contextWindow ?? previousContext?.contextWindow,
      contextWindowIsFallback: profile?.contextWindow !== undefined || input.contextWindow !== undefined
        ? false
        : previousContext?.contextWindowIsFallback ?? true,
      maxInputTokens: profile?.maxInputTokens ?? input.maxInputTokens,
      maxOutputTokens: profile?.maxOutputTokens ?? input.maxOutputTokens ?? existing?.maxOutputTokens,
      limits: input.limits,
      efforts: profileThinkingLevelMap
        ? Object.keys(profileThinkingLevelMap).filter((level): level is ModelChoice["efforts"][number] => level !== "off" && profileThinkingLevelMap[level] !== null)
        : existing?.efforts ?? inputEfforts,
      defaultThinking: profileThinkingLevelMap
        ? (Object.keys(profileThinkingLevelMap).find((level) => level !== "off" && profileThinkingLevelMap[level] !== null) as ModelChoice["defaultThinking"] | undefined) ?? "off"
        : existing?.defaultThinking ?? (inputEfforts.includes("high") ? "high" : inputEfforts[0] ?? "off"),
      thinkingLevelMap: profileThinkingLevelMap ?? inputThinkingLevelMap ?? existing?.thinkingLevelMap ?? {},
      apiBackend: input.apiBackend,
      baseUrl: input.baseUrl,
      headers: input.headers ?? existing?.headers,
      compatibility: input.compatibility,
      showInPicker: profile?.showInPicker ?? existing?.showInPicker ?? true,
      available: previousContext?.available ?? false,
      source: "configured"
    });
  }
  return [...choices.values()];
}

function applyModelProfileToChoice(choice: ModelChoice, profile: ModelProfile): ModelChoice {
  const capabilities = modelCapabilities({
    provider: choice.provider,
    model: choice.model,
    capabilities: {
      ...choice.capabilities,
      ...Object.fromEntries(Object.entries(profile.capabilities ?? {}).filter(([, value]) => value !== undefined))
    }
  });
  choice = {
    ...choice,
    capabilities,
    supportsTools: capabilities.tools,
    efforts: capabilities.reasoning ? choice.efforts : [],
    defaultThinking: capabilities.reasoning ? choice.defaultThinking : "off",
    showInPicker: profile.showInPicker ?? choice.showInPicker
  };
  const thinkingLevelMap = profile.thinkingLevelMap;
  if (thinkingLevelMap === undefined || profile.capabilities?.reasoning === false) {
    return {
      ...choice,
      contextWindow: profile.contextWindow ?? choice.contextWindow,
      contextWindowIsFallback: profile.contextWindow === undefined ? choice.contextWindowIsFallback : false,
      maxInputTokens: profile.maxInputTokens ?? choice.maxInputTokens,
      maxOutputTokens: profile.maxOutputTokens ?? choice.maxOutputTokens
    };
  }
  return {
    ...applyThinkingLevelMapToChoice(choice, thinkingLevelMap),
    contextWindow: profile.contextWindow ?? choice.contextWindow,
    contextWindowIsFallback: profile.contextWindow === undefined ? choice.contextWindowIsFallback : false,
    maxInputTokens: profile.maxInputTokens ?? choice.maxInputTokens,
    maxOutputTokens: profile.maxOutputTokens ?? choice.maxOutputTokens
  };
}

function applyThinkingLevelMapToChoice(choice: ModelChoice, thinkingLevelMap: ThinkingLevelMap): ModelChoice {
  const efforts = Object.keys(thinkingLevelMap)
    .filter((level): level is ModelChoice["efforts"][number] => level !== "off" && thinkingLevelMap[level] !== null);
  const defaultThinking = efforts.includes(choice.defaultThinking as ModelChoice["efforts"][number])
    ? choice.defaultThinking
    : efforts.includes("high") ? "high" : efforts[0] ?? "off";
  const reasoning = efforts.length > 0;
  return {
    ...choice,
    capabilities: {
      ...choice.capabilities,
      tools: choice.capabilities?.tools ?? choice.supportsTools ?? false,
      parallelToolCalls: choice.capabilities?.parallelToolCalls ?? false,
      reasoning,
      reasoningStream: reasoning && choice.capabilities?.reasoningStream !== false,
      reasoningSummary: reasoning && choice.capabilities?.reasoningSummary === true,
      vision: choice.capabilities?.vision,
      audio: choice.capabilities?.audio ?? false,
      streaming: choice.capabilities?.streaming ?? true
    },
    efforts,
    defaultThinking,
    thinkingLevelMap
  };
}
