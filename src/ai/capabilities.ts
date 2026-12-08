import type { ModelAliasConfig, ModelThinkingConfig, ReasoningEffort, ThinkingLevelMap } from "../config/schema.js";
import type { ModelCapabilities, ModelContextBudget, ModelLimits, ProviderModelDefaults } from "./types.js";

export const defaultModelContextWindow = 32_768;
export const defaultModelOutputTokens = 8_192;
export const defaultEffectiveContextWindowPercent = 95;
/** 默认在原始窗口达到 80% 时触发自动压缩，给单轮输出留出余量；设置页未配置时也按 80% 展示。 */
export const defaultAutoCompactContextWindowPercent = 80;
const defaultToolSchemaReserveTokens = 1_024;
const defaultSystemPromptReserveTokens = 1_024;
const defaultProtocolSafetyMarginTokens = 512;
const minimumUsableInputTokens = 2_048;
const canonicalReasoningEfforts: readonly ReasoningEffort[] = ["minimal", "low", "medium", "high", "xhigh", "max"];

export function modelThinkingLevelMap(model: ModelAliasConfig): ThinkingLevelMap {
  if (model.thinkingLevelMap) return snapCanonicalNatives({ ...model.thinkingLevelMap });
  const reasoning = model.reasoning;
  if (!reasoning) return {};
  if (isKimiK27CodeModel(model.model)) return projectThinkingLevelMap(["enabled"], false);
  const map: ThinkingLevelMap = supportsThinkingOff(model.model) ? { off: "none" } : {};
  for (const effort of reasoning.efforts) map[effort] = reasoning.mapping?.[effort] ?? effort;
  return completeThinkingLevelMap(map, supportsThinkingOff(model.model));
}

export function modelReasoningConfig(model: ModelAliasConfig): ModelThinkingConfig | undefined {
  if (model.capabilities?.reasoning === false || model.compatibility?.supportsReasoning === false) return undefined;
  const map = modelThinkingLevelMap(model);
  const efforts = distinctReasoningEfforts(map);
  if (!efforts.length) return undefined;

  const reasoning = model.reasoning;
  const defaultEffort = reasoning?.defaultEffort && efforts.includes(reasoning.defaultEffort)
    ? reasoning.defaultEffort
    : preferredDefaultEffort(model.model, efforts)!;
  const mapping: Partial<Record<ReasoningEffort, string>> = {};
  for (const effort of efforts) mapping[effort] = map[effort] ?? effort;
  return {
    efforts,
    defaultEffort,
    mapping,
    budgetTokens: reasoning?.budgetTokens
  };
}

export function effectiveThinkingSelection(
  model: ModelAliasConfig,
  thinking: { enabled: boolean; effort: ReasoningEffort }
): "off" | ReasoningEffort {
  const reasoning = modelReasoningConfig(model);
  if (!reasoning) return "off";
  if (thinking.enabled && reasoning.efforts.includes(thinking.effort)) return thinking.effort;
  if (thinking.enabled) {
    const equivalent = projectThinkingSelectionToModel(modelThinkingLevelMap(model), reasoning.efforts, thinking.effort);
    if (equivalent) return equivalent;
  }
  const off = modelThinkingLevelMap(model).off;
  return off !== undefined && off !== null ? "off" : reasoning.defaultEffort;
}

const reasoningModelPatterns: RegExp[] = [
  /^o[1341](?![a-z0-9])/iu,
  /\bgpt-5/iu,
  /\bgrok-(?:3-mini|[4-9])/iu,
  /\bclaude-(?:sonnet-|opus-|haiku-)?(?:[4-9]|3[.-]7)/iu,
  /\bdeepseek-(?:r1|reasoner)/iu,
  /\bdeepseek-v(?:[4-9]|3[.-][1-9])/iu,
  /\bqw[qe]n?3/iu,
  /\bkimi-k(?:[2-9]|1[.-]5)/iu,
  /\bminimax-m[1-9]/iu,
  /\bgemini-(?:[3-9]|2[.-]5)/iu,
  /\bhunyuan-t[1-9]|\bhy[1-9]|\btc-code/iu,
  /\bstep-[3-9]/iu,
  /\bmimo-v?[2-9]/iu,
  /\bernie-x[1-9]/iu,
  /\bnemotron/iu,
  /\bgpt-oss/iu,
  /(?:^|[-/])(?:thinking|reasoner|reasoning)(?:$|[-.])/iu
];

function modelIdentifier(modelId: string): string {
  const normalized = modelId.trim();
  return normalized.split("/").pop() ?? normalized;
}

export function isKimiK3Model(modelId: string): boolean {
  return /^kimi-k3(?:$|[-.])/iu.test(modelIdentifier(modelId));
}

export function isKimiAlwaysThinkingModel(modelId: string): boolean {
  const identifier = modelIdentifier(modelId);
  return isKimiK3Model(identifier) || isKimiK27CodeModel(identifier);
}

export type ClaudeThinkingMode = "budget" | "adaptive" | "adaptive-always-on";

export function claudeThinkingMode(modelId: string): ClaudeThinkingMode {
  const id = modelIdentifier(modelId).toLowerCase();
  if (/claude-(?:fable|mythos)-\d/u.test(id) || /claude-(?:opus|sonnet)-5[-.]5/u.test(id)) return "adaptive-always-on";
  if (/claude-(?:opus|sonnet)-4[-.][6-9]/u.test(id) || /claude-(?:opus|sonnet|haiku)-5/u.test(id)) return "adaptive";
  return "budget";
}

function preferredDefaultEffort(modelId: string, efforts: readonly ReasoningEffort[]): ReasoningEffort | undefined {
  const id = modelIdentifier(modelId).toLowerCase();
  const vendorDefault: ReasoningEffort | undefined = /claude-(?:opus|sonnet|haiku)-5[-.]5/u.test(id)
    ? "medium"
    : /claude-opus-4[-.]7/u.test(id) ? "xhigh" : undefined;
  if (vendorDefault && efforts.includes(vendorDefault)) return vendorDefault;
  return efforts.includes("high") ? "high" : efforts[0];
}

export function supportsThinkingOff(modelId: string): boolean {
  return !isKimiAlwaysThinkingModel(modelId) && claudeThinkingMode(modelId) !== "adaptive-always-on";
}

function isKimiK27CodeModel(modelId: string): boolean {
  return /^kimi-k2\.7-code(?:$|[-.])/iu.test(modelIdentifier(modelId));
}

export function inferReasoningEfforts(modelId: string): ReasoningEffort[] {
  const identifier = modelIdentifier(modelId);
  if (!identifier) return [];
  if (/^deepseek-v4-(?:flash|pro)$/iu.test(identifier)) return ["high", "max"];
  if (/^glm-(?:[5-9]|4[.-][5-9]|z1)/iu.test(identifier)) return ["low", "medium", "high", "max"];
  if (isKimiK3Model(identifier)) return ["low", "high", "max"];
  if (isKimiK27CodeModel(identifier)) return ["high"];
  const claudeMode = claudeThinkingMode(identifier);
  if (claudeMode !== "budget") {
    return /claude-(?:opus|sonnet)-4[-.]6/iu.test(identifier)
      ? ["low", "medium", "high", "max"]
      : ["low", "medium", "high", "xhigh", "max"];
  }
  return reasoningModelPatterns.some((pattern) => pattern.test(identifier)) ? ["high", "max"] : [];
}

export function thinkingLevelMapForModel(
  modelId: string,
  supportsThinking = true,
  declaredEfforts: ReasoningEffort[] = []
): ThinkingLevelMap {
  if (!supportsThinking) {
    return { off: "none" };
  }
  if (isKimiK3Model(modelId)) {
    return projectThinkingLevelMap(["low", "high", "max"], false);
  }
  if (isKimiK27CodeModel(modelId)) {
    return projectThinkingLevelMap(["enabled"], false);
  }
  const efforts = declaredEfforts.length ? declaredEfforts : inferReasoningEfforts(modelId);
  const resolved = efforts.length ? efforts : ["high", "max"] as ReasoningEffort[];
  return projectThinkingLevelMap(resolved, supportsThinkingOff(modelId));
}

export function projectThinkingLevelMap(nativeValues: readonly string[], supportsOff = true): ThinkingLevelMap {
  const uniqueValues = [...new Set(nativeValues.filter((value) => value.trim().length > 0))];
  const map: ThinkingLevelMap = supportsOff ? { off: "none" } : {};
  if (!uniqueValues.length) return map;
  const ranked = uniqueValues.every((value) => canonicalReasoningEfforts.includes(value as ReasoningEffort))
    ? (uniqueValues as ReasoningEffort[]).sort((a, b) => effortRank(a) - effortRank(b))
    : undefined;
  for (const [index, level] of canonicalReasoningEfforts.entries()) {
    if (ranked) {
      map[level] = clampEffortDown(ranked, level);
      continue;
    }
    const nativeIndex = uniqueValues.length === 1
      ? 0
      : Math.round((index * (uniqueValues.length - 1)) / (canonicalReasoningEfforts.length - 1));
    map[level] = uniqueValues[nativeIndex]!;
  }
  return snapCanonicalNatives(map);
}

function effortRank(level: ReasoningEffort): number {
  return canonicalReasoningEfforts.indexOf(level);
}

function clampEffortDown(candidates: readonly ReasoningEffort[], level: ReasoningEffort): ReasoningEffort {
  const rank = effortRank(level);
  return candidates.filter((candidate) => effortRank(candidate) <= rank).at(-1) ?? candidates[0]!;
}

function snapCanonicalNatives(map: ThinkingLevelMap): ThinkingLevelMap {
  const natives = new Set(Object.values(map).filter((value): value is string => typeof value === "string"));
  for (const level of canonicalReasoningEfforts) {
    if (natives.has(level)) map[level] = level;
  }
  return map;
}

export function projectThinkingSelectionToModel(
  levelMap: ThinkingLevelMap,
  efforts: readonly ReasoningEffort[],
  level: ReasoningEffort
): ReasoningEffort | undefined {
  const native = levelMap[level];
  if (typeof native === "string") {
    const equivalent = efforts.find((candidate) => levelMap[candidate] === native);
    if (equivalent) return equivalent;
    return undefined;
  }
  if (native !== undefined && native !== null) return undefined;
  const available = efforts.filter((candidate) => typeof levelMap[candidate] === "string")
    .sort((a, b) => effortRank(a) - effortRank(b));
  return available.length ? clampEffortDown(available, level) : undefined;
}

export function completeThinkingLevelMap(source: ThinkingLevelMap, supportsOff = true): ThinkingLevelMap {
  const nativeValues = canonicalReasoningEfforts
    .map((level) => source[level])
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0);
  const map = projectThinkingLevelMap(nativeValues, supportsOff);
  for (const level of canonicalReasoningEfforts) {
    if (source[level] !== undefined) map[level] = source[level];
  }
  if (source.off !== undefined) map.off = source.off;
  return map;
}

function distinctReasoningEfforts(map: ThinkingLevelMap): ReasoningEffort[] {
  const representative = new Map<string, ReasoningEffort>();
  for (const level of canonicalReasoningEfforts) {
    const native = map[level];
    if (native === undefined || native === null) continue;
    const current = representative.get(native);
    if (current === undefined || (level === native && current !== native)) representative.set(native, level);
  }
  return canonicalReasoningEfforts.filter((level) => {
    const native = map[level];
    return native !== undefined && native !== null && representative.get(native) === level;
  });
}

export function modelCapabilities(model: ModelAliasConfig): ModelCapabilities {
  const reasoning = modelReasoningConfig(model);
  const reasoningEnabled = model.capabilities?.reasoning ?? reasoning !== undefined;
  return {
    tools: model.capabilities?.tools ?? model.supportsTools ?? true,
    parallelToolCalls: model.capabilities?.parallelToolCalls ?? false,
    reasoning: reasoningEnabled,
    reasoningStream: reasoningEnabled ? model.capabilities?.reasoningStream ?? true : false,
    reasoningSummary: reasoningEnabled ? model.capabilities?.reasoningSummary ?? false : false,
    vision: model.capabilities?.vision,
    audio: model.capabilities?.audio ?? false,
    streaming: model.capabilities?.streaming ?? true,
    serviceTiers: model.capabilities?.serviceTiers
  };
}

export function normalizeModelMetadata(
  model: ModelAliasConfig,
  defaults: ProviderModelDefaults = { capabilities: {} }
): ModelAliasConfig {
  const explicitCapabilities = model.capabilities ?? {};
  const reasoningDisabled = explicitCapabilities.reasoning === false || model.compatibility?.supportsReasoning === false;
  const declaredEfforts = modelReasoningConfigWithoutCapabilityGate(model)?.efforts ?? [];
  const inferredEfforts = !reasoningDisabled && defaults.inferReasoningFromId === true
    ? inferReasoningEfforts(model.model)
    : [];
  const defaultEfforts = !reasoningDisabled
    ? defaults.reasoningEfforts ?? []
    : [];
  const fallbackEfforts: ReasoningEffort[] = ["high", "max"];
  const reasoningEfforts: ReasoningEffort[] = declaredEfforts.length
    ? declaredEfforts
    : inferredEfforts.length
      ? inferredEfforts
      : explicitCapabilities.reasoning === true
        ? defaultEfforts.length ? defaultEfforts : fallbackEfforts
        : [];
  const baseReasoning = reasoningDisabled
    ? undefined
    : model.reasoning ?? createReasoningConfig(model.model, reasoningEfforts, defaults.thinkingLevelMap);
  const limits = mergeLimits(defaults.limits, model.limits);
  const thinkingLevelMap = reasoningDisabled
    ? { off: "none" }
    : model.thinkingLevelMap
      ? snapCanonicalNatives({ ...model.thinkingLevelMap })
      : (baseReasoning ? reasoningConfigToMap(baseReasoning, model.model) : defaults.thinkingLevelMap);
  const reasoning = reasoningDisabled
    ? undefined
    : reasoningConfigFromMap(model.model, thinkingLevelMap, baseReasoning);
  const hasReasoning = !reasoningDisabled && (reasoning !== undefined || explicitCapabilities.reasoning === true);
  const capabilities: ModelCapabilities = {
    tools: explicitCapabilities.tools ?? model.supportsTools ?? defaults.capabilities.tools ?? true,
    parallelToolCalls: explicitCapabilities.parallelToolCalls ?? defaults.capabilities.parallelToolCalls ?? false,
    reasoning: explicitCapabilities.reasoning ?? hasReasoning,
    reasoningStream: (explicitCapabilities.reasoning ?? hasReasoning)
      ? explicitCapabilities.reasoningStream ?? (hasReasoning ? defaults.capabilities.reasoningStream ?? true : true)
      : false,
    reasoningSummary: (explicitCapabilities.reasoning ?? hasReasoning)
      ? explicitCapabilities.reasoningSummary ?? (hasReasoning ? defaults.capabilities.reasoningSummary ?? false : false)
      : false,
    vision: explicitCapabilities.vision ?? defaults.capabilities.vision,
    audio: explicitCapabilities.audio ?? defaults.capabilities.audio ?? false,
    streaming: explicitCapabilities.streaming ?? defaults.capabilities.streaming ?? true,
    serviceTiers: explicitCapabilities.serviceTiers ?? defaults.capabilities.serviceTiers
  };
  return {
    ...model,
    capabilities,
    contextWindow: model.contextWindow ?? defaults.contextWindow,
    maxInputTokens: model.maxInputTokens ?? defaults.maxInputTokens,
    maxOutputTokens: model.maxOutputTokens ?? defaults.maxOutputTokens,
    limits,
    thinkingLevelMap,
    reasoning
  };
}

export function modelContextBudget(
  model: ModelAliasConfig,
  configuredMaxInputTokens: number | undefined,
  modelAlias?: string,
  options: {
    reasoning?: "off" | ReasoningEffort;
    toolSchemaTokens?: number;
    systemPromptTokens?: number;
  } = {}
): ModelContextBudget {
  const capabilities = modelCapabilities(model);
  const maxOutputTokens = model.maxOutputTokens;
  const modelLimits = model.limits;
  const providerInputLimit = model.maxInputTokens ?? modelLimits?.maxInputTokens;
  const contextWindowIsFallback = model.contextWindow === undefined;
  const contextWindow = model.contextWindow ?? providerInputLimit ?? configuredMaxInputTokens ?? defaultModelContextWindow;
  const outputReserveTokens = Math.min(
    maxOutputTokens ?? defaultModelOutputTokens,
    Math.max(2_048, Math.floor(contextWindow * 0.25))
  );
  const reasoningReserveTokens = options.reasoning !== undefined && options.reasoning !== "off" && capabilities.reasoning
    ? Math.max(
      modelLimits?.reasoningReserveTokens ?? 0,
      reasoningBudgetTokens(model, options.reasoning)
    )
    : 0;
  const toolSchemaReserveTokens = options.toolSchemaTokens
    ?? modelLimits?.toolSchemaReserveTokens
    ?? (capabilities.tools ? defaultToolSchemaReserveTokens : 0);
  const systemPromptReserveTokens = options.systemPromptTokens
    ?? modelLimits?.systemPromptReserveTokens
    ?? defaultSystemPromptReserveTokens;
  const protocolSafetyMarginTokens = modelLimits?.protocolSafetyMarginTokens ?? defaultProtocolSafetyMarginTokens;
  const effectiveContextWindowPercent = defaultEffectiveContextWindowPercent;
  const effectiveContextWindow = Math.min(
    contextWindow,
    Math.max(minimumUsableInputTokens, Math.floor((contextWindow * effectiveContextWindowPercent) / 100))
  );
  const contextReserveTokens = Math.max(0, contextWindow - effectiveContextWindow);
  const autoCompactTokenLimit = Math.max(
    1,
    Math.min(
      effectiveContextWindow,
      Math.floor((contextWindow * defaultAutoCompactContextWindowPercent) / 100)
    )
  );
  const cappedInputTokens = Math.min(
    effectiveContextWindow,
    providerInputLimit ?? Number.MAX_SAFE_INTEGER,
    configuredMaxInputTokens ?? Number.MAX_SAFE_INTEGER
  );
  const inputFloor = Math.min(
    minimumUsableInputTokens,
    contextWindow,
    providerInputLimit ?? Number.MAX_SAFE_INTEGER,
    configuredMaxInputTokens ?? Number.MAX_SAFE_INTEGER
  );
  return {
    modelAlias,
    contextWindow,
    contextWindowIsFallback,
    effectiveContextWindow,
    effectiveContextWindowPercent,
    contextReserveTokens,
    autoCompactTokenLimit,
    maxInputTokens: Math.min(contextWindow, Math.max(inputFloor, cappedInputTokens)),
    maxOutputTokens,
    outputReserveTokens,
    reasoningReserveTokens,
    toolSchemaReserveTokens,
    systemPromptReserveTokens,
    protocolSafetyMarginTokens
  };
}

export function nativeReasoningEffort(
  model: ModelAliasConfig,
  effort: ReasoningEffort
): string {
  const native = modelThinkingLevelMap(model)[effort];
  return native ?? modelReasoningConfig(model)?.mapping?.[effort] ?? effort;
}

export function reasoningBudgetTokens(
  model: ModelAliasConfig,
  effort: ReasoningEffort
): number {
  return modelReasoningConfig(model)?.budgetTokens?.[effort]
    ?? (effort === "max" || effort === "xhigh" ? 8_192 : effort === "high" ? 4_096 : 2_048);
}

function modelReasoningConfigWithoutCapabilityGate(model: ModelAliasConfig): ModelThinkingConfig | undefined {
  const map = model.thinkingLevelMap ?? (model.reasoning ? modelThinkingLevelMap(model) : {});
  const efforts = distinctReasoningEfforts(map);
  if (!efforts.length && !model.reasoning) return undefined;
  const defaultEffort = model.reasoning?.defaultEffort && efforts.includes(model.reasoning.defaultEffort)
    ? model.reasoning.defaultEffort
    : preferredDefaultEffort(model.model, efforts);
  if (!defaultEffort) return undefined;
  const mapping: Partial<Record<ReasoningEffort, string>> = {};
  for (const effort of efforts) mapping[effort] = map[effort] ?? effort;
  return {
    efforts,
    defaultEffort,
    mapping,
    budgetTokens: model.reasoning?.budgetTokens
  };
}

function createReasoningConfig(
  modelId: string,
  efforts: ReasoningEffort[],
  defaultMap: ThinkingLevelMap | undefined
): ModelThinkingConfig | undefined {
  if (!efforts.length) return undefined;
  const mapping: Partial<Record<ReasoningEffort, string>> = {};
  for (const effort of efforts) mapping[effort] = defaultMap?.[effort] ?? effort;
  const defaultEffort = preferredDefaultEffort(modelId, efforts)!;
  return { efforts, defaultEffort, mapping, budgetTokens: undefined };
}

function reasoningConfigFromMap(
  modelId: string,
  map: ThinkingLevelMap | undefined,
  source: ModelThinkingConfig | undefined
): ModelThinkingConfig | undefined {
  if (!map) return source;
  const efforts = distinctReasoningEfforts(map);
  if (!efforts.length) return undefined;
  const defaultEffort = source?.defaultEffort && efforts.includes(source.defaultEffort)
    ? source.defaultEffort
    : preferredDefaultEffort(modelId, efforts)!;
  const mapping: Partial<Record<ReasoningEffort, string>> = {};
  for (const effort of efforts) mapping[effort] = map[effort] ?? effort;
  return {
    efforts,
    defaultEffort,
    mapping,
    budgetTokens: source?.budgetTokens
  };
}

function reasoningConfigToMap(reasoning: ModelThinkingConfig, modelId: string): ThinkingLevelMap {
  if (isKimiK27CodeModel(modelId)) return projectThinkingLevelMap(["enabled"], false);
  const map: ThinkingLevelMap = {};
  for (const effort of reasoning.efforts) map[effort] = reasoning.mapping?.[effort] ?? effort;
  return completeThinkingLevelMap(map, supportsThinkingOff(modelId));
}

function mergeLimits(base: ModelLimits | undefined, override: ModelLimits | undefined): ModelLimits | undefined {
  if (!base && !override) return undefined;
  return {
    maxInputTokens: override?.maxInputTokens ?? base?.maxInputTokens,
    reasoningReserveTokens: override?.reasoningReserveTokens ?? base?.reasoningReserveTokens,
    toolSchemaReserveTokens: override?.toolSchemaReserveTokens ?? base?.toolSchemaReserveTokens,
    systemPromptReserveTokens: override?.systemPromptReserveTokens ?? base?.systemPromptReserveTokens,
    protocolSafetyMarginTokens: override?.protocolSafetyMarginTokens ?? base?.protocolSafetyMarginTokens
  };
}
