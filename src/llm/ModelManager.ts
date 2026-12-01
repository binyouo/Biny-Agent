import { createFileConfigStore, updateConfig, type AgentConfigStore } from "../config/store.js";
import {
  configSchema,
  type AgentConfig,
  type ModelAliasConfig,
  type ModelPricing
} from "../config/schema.js";
import {
  resolveModelConfig
} from "./modelConfig.js";
import { effectiveThinkingSelection, modelCapabilities, modelContextBudget, modelReasoningConfig, modelThinkingLevelMap } from "../ai/capabilities.js";
import type { ModelCatalogEntry } from "../ai/types.js";
import {
  ModelRegistry,
  hasUsableModelConfiguration as hasUsableRegisteredModel,
  type ModelChoice
} from "./ModelRegistry.js";
import type { AgentModel } from "../agent/core/types.js";
import { ModelRuntime } from "./ModelRuntime.js";
import { ProviderRegistry, type ModelSettings, type ProviderCredentialPersistence } from "./ProviderRuntime.js";
import { createProviderCredentialPersistence } from "./modelFactory.js";
import { AiRegistry } from "./AiRegistry.js";
import { FileModelsStore, modelCatalogCacheKey, readProviderCatalog, restoreProviderCatalogs, type ModelsStore } from "./ModelsStore.js";
import type { ThinkingSelection } from "./modelThinking.js";

export { modelThinkingSelections, type ThinkingSelection } from "./modelThinking.js";
export type { ModelChoice } from "./ModelRegistry.js";

const catalogRefreshIntervalMs = 60 * 60 * 1_000;
const catalogRefreshTimeoutMs = 15_000;

export interface ModelRuntimeInfo {
  modelAlias: string;
  provider: string;
  modelLabel: string;
  reasoningLabel: string;
  thinking: ThinkingSelection;
  contextWindow?: number;
  contextWindowIsFallback?: boolean;
  effectiveContextWindow?: number;
  effectiveContextWindowPercent?: number;
  contextReserveTokens?: number;
  autoCompactTokenLimit?: number;
  maxInputTokens?: number;
  pricing?: ModelPricing;
}

export class ModelManager {
  private activeSettings: ModelSettings;
  private runtime: ModelRuntime;
  private observedConfigRevision: number | undefined;
  private readonly providerCredentials: ProviderCredentialPersistence;
  private catalogFreshness?: { sourceKey: string; checkedAt: number; attemptedAt?: number };
  private catalogRefresh?: { providerAlias: string; controller: AbortController; task: Promise<void> };
  private closed = false;

  constructor(
    private readonly workspaceRoot: string,
    private readonly config: AgentConfig,
    private readonly configStore: AgentConfigStore = createFileConfigStore(workspaceRoot),
    private readonly ai: AiRegistry = new AiRegistry(),
    private readonly modelsStore?: ModelsStore,
    catalogs: readonly [string, ModelCatalogEntry[]][] = []
  ) {
    this.providerCredentials = createProviderCredentialPersistence(configStore, workspaceRoot);
    this.runtime = new ModelRuntime(config, catalogs, ai, modelsStore, undefined, this.providerCredentials);
    this.activeSettings = this.runtime.createModelSettings();
    this.observedConfigRevision = configStore.revision?.();
  }

  static async create(
    workspaceRoot: string,
    config: AgentConfig,
    configStore: AgentConfigStore = createFileConfigStore(workspaceRoot),
    ai: AiRegistry = new AiRegistry(),
    modelsStore: ModelsStore = new FileModelsStore()
  ): Promise<ModelManager> {
    const catalogs = await restoreProviderCatalogs(Object.keys(config.providers), modelsStore, config.providers);
    const manager = new ModelManager(workspaceRoot, config, configStore, ai, modelsStore, catalogs);
    await manager.adoptStoredCatalog();
    return manager;
  }

  listModels(): ModelChoice[] {
    return this.runtime.listModels();
  }

  getInfo(): ModelRuntimeInfo {
    return modelRuntimeInfoFromRuntime(this.config, this.runtime);
  }

  getModel(): AgentModel {
    return this.activeSettings.model;
  }

  getModelSettings(): ModelSettings {
    return this.activeSettings;
  }

  getConfigSnapshot(): AgentConfig {
    return structuredClone(this.config);
  }

  getCapabilities(): ReturnType<typeof modelCapabilities> {
    return modelCapabilities(this.runtime.resolve(this.config.defaultModel).model);
  }

  getContextBudget(): ReturnType<typeof modelContextBudget> {
    const resolved = this.runtime.resolve(this.config.defaultModel);
    const thinking = effectiveThinkingSelection(resolved.model, this.config.thinking);
    return modelContextBudget(
      resolved.model,
      this.config.context.maxInputTokens,
      resolved.alias,
      { reasoning: thinking }
    );
  }

  async preparePrompt(signal?: AbortSignal, reloadConfig = true): Promise<void> {
    if (this.closed) throw new Error("Model manager is closed.");
    signal?.throwIfAborted();
    const revision = this.configStore.revision?.();
    if (reloadConfig && revision !== undefined && revision !== this.observedConfigRevision) {
      await this.refreshFromDisk();
    } else if (reloadConfig) await this.adoptStoredCatalog(signal);

    const providerAlias = resolveModelConfig(this.config).providerAlias;
    const provider = this.config.providers[providerAlias];
    if (provider?.authMode === "oauth-bearer") {
      const latest = await this.providerCredentials.read?.(providerAlias, provider, signal);
      if (latest && (latest.apiKey !== provider.apiKey || latest.oauth?.refreshToken !== provider.oauth?.refreshToken
        || latest.oauth?.expiresAt !== provider.oauth?.expiresAt)) {
        const observedRevision = this.observedConfigRevision;
        await this.applyConfig({ ...this.config, providers: { ...this.config.providers, [providerAlias]: latest } });
        this.observedConfigRevision = observedRevision;
      }
    }

    const refreshed = await this.runtime.refreshActiveCredential(signal);
    if (refreshed) {
      const effective = await updateConfig(this.configStore, this.workspaceRoot, (persisted) => configSchema.parse({
        ...persisted,
        providers: {
          ...persisted.providers,
          [providerAlias]: refreshed
        }
      }));
      const observedRevision = this.observedConfigRevision;
      await this.applyConfig(reloadConfig ? effective : {
        ...this.config,
        providers: { ...this.config.providers, [providerAlias]: effective.providers[providerAlias]! }
      });
      if (!reloadConfig) this.observedConfigRevision = observedRevision;
    }

    this.runtime.validate();
    await this.recoverContextMetadata(signal);
    this.refreshStaleCatalog();
  }

  private async adoptStoredCatalog(signal?: AbortSignal): Promise<void> {
    if (!this.modelsStore) return;
    const previousRuntime = this.runtime;
    const resolved = this.runtime.resolve(this.config.defaultModel);
    const provider = this.config.providers[resolved.providerAlias]!;
    if (resolved.model.baseUrl !== undefined
      && resolved.model.baseUrl.replace(/\/+$/u, "") !== provider.baseUrl?.replace(/\/+$/u, "")) return;
    const sourceKey = modelCatalogCacheKey(resolved.providerAlias, provider);
    const cached = await readProviderCatalog(resolved.providerAlias, provider, this.modelsStore);
    signal?.throwIfAborted();
    if (this.closed || this.runtime !== previousRuntime) return;
    if (!cached?.models.length) return;
    const previous = this.catalogFreshness?.sourceKey === sourceKey ? this.catalogFreshness : undefined;
    if (this.getContextBudget().contextWindowIsFallback || (cached.checkedAt ?? 0) > (previous?.checkedAt ?? 0)) {
      if (previous && this.catalogRefresh?.providerAlias === resolved.providerAlias) this.cancelCatalogRefresh();
      const runtime = new ModelRuntime(this.config, [
        ...this.runtime.catalogsSnapshot().filter(([alias]) => alias !== resolved.providerAlias),
        [resolved.providerAlias, cached.models]
      ], this.ai, this.modelsStore, undefined, this.providerCredentials);
      const settings = runtime.createModelSettings();
      this.runtime = runtime;
      this.activeSettings = settings;
    }
    this.catalogFreshness = {
      sourceKey, checkedAt: Math.max(previous?.checkedAt ?? 0, cached.checkedAt ?? 0), attemptedAt: previous?.attemptedAt
    };
  }

  private refreshStaleCatalog(): void {
    const freshness = this.catalogFreshness;
    const resolved = this.runtime.resolve(this.config.defaultModel);
    const provider = this.config.providers[resolved.providerAlias]!;
    const now = Date.now();
    if (this.closed || !this.modelsStore || !freshness || this.catalogRefresh
      || (resolved.model.baseUrl !== undefined && resolved.model.baseUrl.replace(/\/+$/u, "") !== provider.baseUrl?.replace(/\/+$/u, ""))
      || freshness.sourceKey !== modelCatalogCacheKey(resolved.providerAlias, provider)
      || now - Math.max(freshness.checkedAt, freshness.attemptedAt ?? 0) < catalogRefreshIntervalMs) return;
    freshness.attemptedAt = now;
    const controller = new AbortController();
    const config = structuredClone(this.config);
    config.providers = { [resolved.providerAlias]: config.providers[resolved.providerAlias]! };
    config.models = { [resolved.alias]: config.models[resolved.alias]! };
    const runtime = new ModelRuntime(config, [], this.ai, this.modelsStore);
    const timer = setTimeout(() => controller.abort(new Error("Model catalog refresh timed out.")), catalogRefreshTimeoutMs);
    timer.unref();
    let onAbort!: () => void;
    const aborted = new Promise<void>((resolve) => { onAbort = resolve; });
    controller.signal.addEventListener("abort", onAbort, { once: true });
    const task = Promise.race([runtime.refreshModels(resolved.providerAlias, controller.signal).then(() => {}), aborted])
      .catch(() => {})
      .finally(() => {
        clearTimeout(timer);
        controller.signal.removeEventListener("abort", onAbort);
        if (this.catalogRefresh?.controller === controller) this.catalogRefresh = undefined;
      });
    this.catalogRefresh = { providerAlias: resolved.providerAlias, controller, task };
  }

  cancelCatalogRefresh(): void {
    this.catalogRefresh?.controller.abort();
  }

  async close(): Promise<void> {
    this.closed = true;
    this.cancelCatalogRefresh();
    await this.catalogRefresh?.task;
  }

  private async recoverContextMetadata(signal?: AbortSignal): Promise<void> {
    if (!this.modelsStore || !this.getContextBudget().contextWindowIsFallback) return;
    const resolved = this.runtime.resolve(this.config.defaultModel);
    const provider = this.config.providers[resolved.providerAlias]!;
    if (resolved.model.baseUrl !== undefined
      && resolved.model.baseUrl.replace(/\/+$/u, "") !== provider.baseUrl?.replace(/\/+$/u, "")) return;
    const catalogs = await restoreProviderCatalogs([resolved.providerAlias], this.modelsStore, this.config.providers);
    signal?.throwIfAborted();
    if (catalogs.length) {
      const runtime = new ModelRuntime(this.config, [
        ...this.runtime.catalogsSnapshot().filter(([alias]) => alias !== resolved.providerAlias),
        ...catalogs
      ], this.ai, this.modelsStore, undefined, this.providerCredentials);
      const settings = runtime.createModelSettings();
      this.runtime = runtime;
      this.activeSettings = settings;
      return;
    }
    const previous = await this.modelsStore.read(resolved.providerAlias);
    signal?.throwIfAborted();
    const sourceKey = modelCatalogCacheKey(resolved.providerAlias, provider);
    if (!previous?.sourceKey || previous.sourceKey === sourceKey
      || !previous.models.some((model) => model.id === resolved.model.model && model.contextWindow !== undefined)) return;
    await this.runtime.refreshModels(resolved.providerAlias, signal);
    this.activeSettings = this.runtime.createModelSettings();
  }

  async refreshModelCatalog(providerAlias = resolveModelConfig(this.config).providerAlias): Promise<ModelCatalogEntry[]> {
    const refreshing = this.catalogRefresh;
    if (refreshing?.providerAlias === providerAlias) {
      this.cancelCatalogRefresh();
      await refreshing.task;
    }
    await this.adoptStoredCatalog();
    const models = await this.runtime.refreshModels(providerAlias);
    this.activeSettings = this.runtime.createModelSettings();
    await this.adoptStoredCatalog();
    return models;
  }

  async switchModel(alias: string, thinking?: ThinkingSelection): Promise<ModelRuntimeInfo> {
    const effective = await saveModelSelection(this.workspaceRoot, this.configStore, alias, thinking, this.runtime.catalogsSnapshot(), this.ai, this.modelsStore);
    await this.applyConfig(effective);
    return this.getInfo();
  }

  async refreshFromDisk(): Promise<ModelRuntimeInfo> {
    const nextConfig = await this.configStore.load(this.workspaceRoot);
    const refreshing = this.catalogRefresh;
    if (refreshing && JSON.stringify(this.config.providers[refreshing.providerAlias]) !== JSON.stringify(nextConfig.providers[refreshing.providerAlias])) {
      this.cancelCatalogRefresh();
    }
    await this.applyConfig(nextConfig);
    await this.adoptStoredCatalog();
    return this.getInfo();
  }

  private async applyConfig(nextConfig: AgentConfig): Promise<void> {
    const nextRevision = this.configStore.revision?.();
    const changedProviders = Object.keys(nextConfig.providers).filter((alias) => {
      const previous = this.config.providers[alias];
      const next = nextConfig.providers[alias]!;
      return !previous || previous.type !== next.type
        || modelCatalogCacheKey(alias, previous) !== modelCatalogCacheKey(alias, next);
    });
    const changed = new Set(changedProviders);
    const catalogs = this.runtime.catalogsSnapshot().filter(([alias]) => nextConfig.providers[alias] && !changed.has(alias));
    if (this.modelsStore && changedProviders.length) {
      catalogs.push(...await restoreProviderCatalogs(changedProviders, this.modelsStore, nextConfig.providers));
    }
    const nextRuntime = new ModelRuntime(nextConfig, catalogs, this.ai, this.modelsStore, undefined, this.providerCredentials);
    const nextSettings = nextRuntime.createModelSettings();
    Object.assign(this.config, nextConfig, { toolModel: nextConfig.toolModel,
      visionModel: nextConfig.visionModel, visionModelEnabled: nextConfig.visionModelEnabled });
    this.runtime = nextRuntime;
    this.activeSettings = nextSettings;
    this.observedConfigRevision = nextRevision;
  }
}

export async function saveModelSelection(
  workspaceRoot: string,
  configStore: AgentConfigStore,
  alias: string,
  thinking?: ThinkingSelection,
  catalogs: readonly [string, ModelCatalogEntry[]][] = [],
  ai: AiRegistry = new AiRegistry(),
  modelsStore?: ModelsStore
): Promise<AgentConfig> {
  return await updateConfig(configStore, workspaceRoot, (persisted) => {
    const persistedRuntime = new ModelRuntime(persisted, catalogs, ai, modelsStore);
    const resolved = persistedRuntime.resolve(alias);
    const modelAlias = resolved.alias;
    const model = resolved.model;
    const persistedModel = persisted.models[modelAlias] ?? {
      provider: resolved.providerAlias,
      model: model.model
    };
    const candidateModel = modelConfigForSwitch(persistedModel, model);
    const selection = resolveThinkingSelection({ ...persisted, models: { ...persisted.models, [modelAlias]: model } }, modelAlias, thinking);
    const effort = selection === "off"
      ? modelReasoningConfig(model)?.defaultEffort ?? persisted.thinking.effort
      : selection;
    const candidate = configSchema.parse({
      ...persisted,
      defaultModel: modelAlias,
      models: { ...persisted.models, [modelAlias]: candidateModel },
      thinking: { enabled: selection !== "off", effort }
    });

    new ModelRuntime(candidate, catalogs, ai, modelsStore).createModelSettings();
    return candidate;
  });
}

function modelConfigForSwitch(persistedModel: ModelAliasConfig, resolvedModel: ModelAliasConfig): ModelAliasConfig {
  if (persistedModel.capabilities?.reasoning !== false || !modelReasoningConfig(resolvedModel)) return persistedModel;
  return {
    ...persistedModel,
    capabilities: {
      ...persistedModel.capabilities,
      reasoning: true
    },
    thinkingLevelMap: modelThinkingLevelMap(resolvedModel)
  };
}

export function listModelChoices(
  config: AgentConfig,
  catalogs: readonly [string, ModelCatalogEntry[]][] = []
): ModelChoice[] {
  return new ModelRuntime(config, catalogs).listModels();
}

export function filterPickerModelChoices(models: readonly ModelChoice[]): ModelChoice[] {
  return models.filter((model) => model.source === "configured" && model.available && model.showInPicker !== false);
}

export function listPickerModelChoices(
  config: AgentConfig,
  catalogs: readonly [string, ModelCatalogEntry[]][] = []
): ModelChoice[] {
  return filterPickerModelChoices(listModelChoices(config, catalogs));
}

export function listConfiguredModelChoices(
  config: AgentConfig,
  catalogs: readonly [string, ModelCatalogEntry[]][] = []
): ModelChoice[] {
  return new ModelRegistry(config, new ProviderRegistry(config, catalogs)).listModels();
}

export function hasUsableModelConfiguration(config: AgentConfig, alias = config.defaultModel): boolean {
  return hasUsableRegisteredModel(config, alias);
}

export function modelRuntimeInfo(
  config: AgentConfig,
  catalogs: readonly [string, ModelCatalogEntry[]][] = []
): ModelRuntimeInfo {
  return modelRuntimeInfoFromRuntime(config, new ModelRuntime(config, catalogs));
}

function modelRuntimeInfoFromRuntime(config: AgentConfig, runtime: ModelRuntime): ModelRuntimeInfo {
  const resolved = runtime.resolve(config.defaultModel);
  const thinking = effectiveThinkingSelection(resolved.model, config.thinking);
  const contextBudget = modelContextBudget(
    resolved.model,
    config.context.maxInputTokens,
    resolved.alias,
    { reasoning: thinking }
  );
  const providerType = config.providers[resolved.providerAlias]?.type ?? resolved.providerAlias;
  return {
    modelAlias: resolved.alias,
    provider: providerType,
    modelLabel: formatModelLabel(providerType, resolved.model.model),
    reasoningLabel: thinking === "off" ? "Off" : formatReasoningLabel(thinking),
    thinking,
    contextWindow: contextBudget.contextWindow,
    contextWindowIsFallback: contextBudget.contextWindowIsFallback,
    effectiveContextWindow: contextBudget.effectiveContextWindow,
    effectiveContextWindowPercent: contextBudget.effectiveContextWindowPercent,
    contextReserveTokens: contextBudget.contextReserveTokens,
    autoCompactTokenLimit: contextBudget.autoCompactTokenLimit,
    pricing: resolved.model.pricing,
    maxInputTokens: contextBudget.maxInputTokens
  };
}

export function resolveThinkingSelection(
  config: AgentConfig,
  alias: string,
  requested?: ThinkingSelection
): ThinkingSelection {
  const resolved = new ModelRuntime(config).resolve(alias);
  const model = resolved.model;
  if (requested === undefined) {
    const reasoning = modelReasoningConfig(model);
    if (!reasoning) return "off";
    if (alias === config.defaultModel && config.thinking.enabled && reasoning.efforts.includes(config.thinking.effort)) {
      return config.thinking.effort;
    }
    return reasoning.defaultEffort;
  }
  const levelMap = modelThinkingLevelMap(model);
  if (requested === "off") {
    if (modelReasoningConfig(model) && (levelMap.off === undefined || levelMap.off === null)) {
      throw new Error(`Model ${alias} does not support disabling thinking.`);
    }
    return "off";
  }
  if (levelMap[requested] === undefined || levelMap[requested] === null || !modelReasoningConfig(model)?.efforts.includes(requested)) {
    throw new Error(`Model ${alias} does not support ${requested} thinking effort.`);
  }
  return requested;
}

export function parseThinkingSelection(value: string | undefined): ThinkingSelection | undefined {
  if (value === undefined) return undefined;
  const normalized = value.toLowerCase();
  if (["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(normalized)) return normalized as ThinkingSelection;
  throw new Error(`Unknown thinking effort: ${value}. Use off, minimal, low, medium, high, xhigh, or max.`);
}

function formatReasoningLabel(thinking: Exclude<ThinkingSelection, "off">): string {
  return thinking === "xhigh" ? "XHigh" : thinking[0]?.toUpperCase() + thinking.slice(1);
}

function formatModelLabel(provider: string, model: string): string {
  return model === provider || model.startsWith(`${provider}-`) ? model : `${provider}/${model}`;
}
