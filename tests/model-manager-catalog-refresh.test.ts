/** 驻留模型管理器重读配置时，目录必须跟随连接来源，同时保留未变更连接的实时目录。 */
import assert from "node:assert/strict";
import test from "node:test";
import type { ModelCatalogEntry } from "../src/ai/types.js";
import { configSchema, defaultConfig, type AgentConfig, type ProviderConfig } from "../src/config/schema.js";
import type { AgentConfigStore } from "../src/config/store.js";
import { AiRegistry } from "../src/llm/AiRegistry.js";
import { ModelManager } from "../src/llm/ModelManager.js";
import { InMemoryModelsStore, modelCatalogCacheKey, type ModelsStore } from "../src/llm/ModelsStore.js";

function configuration(provider: Partial<ProviderConfig> = {}): AgentConfig {
  return configSchema.parse({
    ...defaultConfig,
    defaultModel: "selected",
    providers: { gateway: {
      type: "openai-compatible", baseUrl: "https://gateway.invalid/plan-a/v1", requiresApiKey: false,
      ...provider
    } },
    models: { selected: { provider: "gateway", model: "custom-chat" } },
    thinking: { enabled: false, effort: "medium" }
  });
}

function catalog(contextWindow: number, id = "custom-chat"): ModelCatalogEntry[] {
  return [{ id, displayName: id, provider: "gateway", contextWindow, capabilities: { tools: true }, reasoningEfforts: [] }];
}

function configurationStore(initial: AgentConfig) {
  let current = structuredClone(initial);
  let revision = 0;
  const store: AgentConfigStore = {
    load: async () => structuredClone(current),
    save: async (next) => { current = structuredClone(next); revision++; },
    revision: () => revision,
    loadVersioned: async () => ({ config: structuredClone(current), revision: String(revision) }),
    saveVersioned: async (next, expected) => {
      assert.equal(expected, String(revision));
      await store.save(next);
      return { config: structuredClone(current), revision: String(revision) };
    }
  };
  return store;
}

async function cache(store: ModelsStore, config: AgentConfig, contextWindow: number, alias = "gateway"): Promise<void> {
  const key = modelCatalogCacheKey(alias, config.providers[alias]!);
  await store.write(key, { models: catalog(contextWindow) });
}

test("refreshFromDisk applies vision enablement without losing the saved model or retaining a removed flag", async () => {
  const initial = configSchema.parse({ ...configuration(), visionModel: "selected", visionModelEnabled: false });
  const store = configurationStore(initial);
  const manager = await ModelManager.create("/synthetic", initial, store, new AiRegistry(), new InMemoryModelsStore());
  for (const enabled of [true, false, undefined]) {
    await store.save(configSchema.parse({ ...configuration(), visionModel: "selected", visionModelEnabled: enabled }));
    await manager.refreshFromDisk();
    assert.equal(initial.visionModelEnabled, enabled);
    assert.equal(initial.visionModel, "selected");
    assert.equal(manager.getInfo().modelAlias, "selected");
  }
});

for (const batch of [true, false]) {
test(`refreshFromDisk restores the matching scoped catalog across A → B → A (${batch ? "batch" : "single"})`, async () => {
  const initial = configuration();
  const other = configuration({ baseUrl: "https://gateway.invalid/plan-b/v1" });
  const store = configurationStore(initial);
  const storage = new InMemoryModelsStore();
  const models: ModelsStore = batch ? storage : {
    read: (key) => storage.read(key),
    write: (key, entry) => storage.write(key, entry),
    delete: (key) => storage.delete(key)
  };
  await cache(models, initial, 200_000);
  await cache(models, other, 32_000);
  const manager = await ModelManager.create("/synthetic", initial, store, new AiRegistry(), models);
  const original = structuredClone(initial);
  assert.equal(manager.getInfo().contextWindow, 200_000);

  for (const [next, expected] of [[other, 32_000], [original, 200_000]] as const) {
    await store.save(next);
    const info = await manager.refreshFromDisk();
    const fresh = await ModelManager.create("/synthetic", structuredClone(next), store, new AiRegistry(), models);
    assert.equal(info.contextWindow, expected);
    assert.deepEqual(info, fresh.getInfo());
    assert.equal(manager.getModelSettings().contextWindow, expected);
    assert.deepEqual(manager.getContextBudget(), fresh.getContextBudget());
    assert.deepEqual(initial.providers, next.providers, "shared config changes only after validation");
  }
});
}

test("changed catalog endpoint and provider type cannot inherit a same-alias snapshot", async () => {
  for (const change of [
    { modelsEndpoint: "https://gateway.invalid/catalog-b" },
    { type: "ollama" }
  ]) {
    const initial = configuration();
    const next = configuration(change);
    const store = configurationStore(next);
    const models = new InMemoryModelsStore();
    await cache(models, next, 32_000);
    const manager = new ModelManager("/synthetic", initial, store, new AiRegistry(), models, [["gateway", catalog(200_000)]]);
    assert.equal((await manager.refreshFromDisk()).contextWindow, 32_000);
  }
});

for (const batch of [true, false]) {
  test(`protocol reload updates budget and picker across A → B → A (${batch ? "batch" : "single"})`, async () => {
    const a = configuration({ baseUrl: "https://gateway.invalid/api", protocol: "openai-compatible" });
    const b = configuration({ baseUrl: "https://gateway.invalid/api", protocol: "anthropic", apiBackend: "anthropic_messages" });
    const configs = configurationStore(a);
    const storage = new InMemoryModelsStore();
    const models: ModelsStore = batch ? storage : {
      read: key => storage.read(key), write: (key, entry) => storage.write(key, entry), delete: key => storage.delete(key)
    };
    for (const [config, window, extra] of [[a, 200_000, "only-a"], [b, 32_000, "only-b"]] as const) {
      const key = modelCatalogCacheKey("gateway", config.providers.gateway!);
      await models.write(key, { sourceKey: key, models: [...catalog(window), ...catalog(window, extra)] });
    }
    const manager = await ModelManager.create("/synthetic", structuredClone(a), configs, new AiRegistry(), models);
    // B has no cached catalog: changing only protocol must drop A's live
    // metadata, rather than relabeling its budget or dynamic picker entries.
    const bKey = modelCatalogCacheKey("gateway", b.providers.gateway!);
    const cachedB = await models.read(bKey);
    assert.ok(cachedB);
    await models.delete(bKey);
    await configs.save(b);
    await manager.refreshFromDisk();
    const uncachedB = await ModelManager.create("/synthetic", structuredClone(b), configs, new AiRegistry(), models);
    assert.deepEqual(manager.getInfo(), uncachedB.getInfo());
    assert.deepEqual(manager.getContextBudget(), uncachedB.getContextBudget());
    assert.deepEqual(manager.listModels(), uncachedB.listModels());
    assert.ok(!manager.listModels().some(choice => choice.model === "only-a"));
    assert.equal(manager.getInfo().contextWindowIsFallback, true);
    await configs.save(a);
    await manager.refreshFromDisk();
    await models.write(bKey, cachedB);
    for (const [next, expected, present, absent] of [[b, 32_000, "only-b", "only-a"], [a, 200_000, "only-a", "only-b"]] as const) {
      await configs.save(next);
      assert.equal((await manager.refreshFromDisk()).contextWindow, expected);
      const fresh = await ModelManager.create("/synthetic", structuredClone(next), configs, new AiRegistry(), models);
      assert.deepEqual(manager.getContextBudget(), fresh.getContextBudget());
      assert.equal(manager.getModelSettings().contextWindow, expected);
      assert.ok(manager.listModels().some(choice => choice.model === present));
      assert.ok(!manager.listModels().some(choice => choice.model === absent));
    }
  });
}

test("cold legacy catalog invalidation preserves configured models and explicit profiles", async () => {
  const config = configuration({ modelProfiles: { "custom-chat": { contextWindow: 48_000 } } });
  const before = structuredClone(config);
  const store = configurationStore(config);
  const models = new InMemoryModelsStore();
  await models.write("gateway", { models: [...catalog(200_000), ...catalog(200_000, "legacy-only")] });
  const legacy = await models.read("gateway");
  const manager = await ModelManager.create("/synthetic", config, store, new AiRegistry(), models);
  assert.ok(manager.listModels().some(choice => choice.alias === "selected"));
  assert.ok(!manager.listModels().some(choice => choice.model === "legacy-only"));
  assert.equal(manager.getInfo().contextWindow, 48_000);
  assert.deepEqual(config, before);
  assert.deepEqual(await store.load(), before);
  assert.deepEqual(await models.read("gateway"), legacy);
});

test("a changed source using a built-in endpoint cannot restore an ambiguous alias-only cache", async () => {
  for (const [initial, next] of [
    [configuration({ type: "openai", baseUrl: undefined }), configuration({ type: "anthropic", baseUrl: undefined })],
    [configuration({ type: "openai" }), configuration({ type: "openai", baseUrl: undefined })]
  ] as const) {
    const store = configurationStore(initial);
    const models = new InMemoryModelsStore();
    await models.write("gateway", { models: catalog(200_000) });
    const originalCache = await models.read("gateway");
    const manager = new ModelManager("/synthetic", initial, store, new AiRegistry(), models, [["gateway", catalog(200_000)]]);
    assert.equal((await manager.refreshFromDisk()).contextWindow, 200_000, "the unchanged source retains its live catalog");
    assert.match(modelCatalogCacheKey("gateway", next.providers.gateway!), /^gateway::v4::/u);
    await store.save(next);
    const freshWithoutAmbiguousCache = new ModelManager("/synthetic", structuredClone(next), store);
    assert.deepEqual(await manager.refreshFromDisk(), freshWithoutAmbiguousCache.getInfo());
    assert.equal(manager.getInfo().contextWindowIsFallback, true);
    assert.deepEqual(await models.read("gateway"), originalCache, "reload does not migrate or delete legacy data");
  }
});

test("a changed source without a cache falls back to current metadata, never the previous catalog", async () => {
  for (const models of [undefined, {
    read: async () => { throw new Error("fixture cache unavailable"); },
    readMany: async () => { throw new Error("fixture cache unavailable"); },
    write: async () => { throw new Error("unexpected cache write"); },
    delete: async () => { throw new Error("unexpected cache deletion"); }
  } satisfies ModelsStore]) {
    const initial = configuration();
    const next = configuration({ baseUrl: "https://gateway.invalid/plan-b/v1" });
    const store = configurationStore(next);
    const manager = new ModelManager("/synthetic", initial, store, new AiRegistry(), models, [["gateway", catalog(200_000)]]);
    const fresh = new ModelManager("/synthetic", structuredClone(next), store);
    assert.deepEqual(await manager.refreshFromDisk(), fresh.getInfo());
    assert.equal(manager.getInfo().contextWindowIsFallback, true);
  }
});

test("config reload never rewrites a legacy alias catalog as a verified scoped cache", async () => {
  const initial = configuration();
  const next = configuration({ baseUrl: "https://gateway.invalid/plan-b/v1" });
  const store = configurationStore(next);
  const models = new InMemoryModelsStore();
  await models.write("gateway", { models: catalog(200_000), etag: "fixture-legacy-etag" });
  const before = await models.read("gateway");
  const manager = new ModelManager("/synthetic", initial, store, new AiRegistry(), models, [["gateway", catalog(200_000)]]);
  await manager.refreshFromDisk();
  assert.deepEqual(await models.read("gateway"), before);
  assert.equal(await models.read(modelCatalogCacheKey("gateway", next.providers.gateway!)), undefined);
});

test("unchanged sources retain live catalogs across reloads and model descriptor edits without rereading cache", async () => {
  const initial = configuration();
  const store = configurationStore(initial);
  let reads = 0;
  const models = new InMemoryModelsStore();
  await cache(models, initial, 32_000);
  const readMany = models.readMany.bind(models);
  models.readMany = async (keys) => { reads++; return await readMany(keys); };
  const manager = new ModelManager("/synthetic", initial, store, new AiRegistry(), models, [
    ["gateway", [...catalog(200_000), ...catalog(64_000, "custom-next")]]
  ]);
  assert.equal((await manager.refreshFromDisk()).contextWindow, 200_000);
  const next = structuredClone(initial);
  next.models.selected = { provider: "gateway", model: "custom-next", displayName: "Renamed" };
  next.providers.gateway!.apiKey = "fixture-rotated-key";
  next.providers.gateway!.timeoutMs = 1234;
  next.providers.gateway!.baseUrl += "/";
  await store.save(next);
  assert.equal((await manager.refreshFromDisk()).contextWindow, 64_000);
  assert.equal(manager.getModel().modelId, "custom-next");
  // 对话不设整次时限（连接超时只限制等待响应头）；重新加载后的连接超时体现在模型请求选项上。
  assert.equal(manager.getModel().vercelOptions?.timeoutMs, 1234);
  next.models.selected.contextWindow = 48_000;
  await store.save(next);
  assert.equal((await manager.refreshFromDisk()).contextWindow, 48_000);
  next.models.selected = { provider: "gateway", model: "custom-chat", baseUrl: "https://gateway.invalid/override/v1" };
  await store.save(next);
  assert.equal((await manager.refreshFromDisk()).contextWindowIsFallback, true);
  assert.equal(reads, 0, "reload does not replace a healthy live catalog with an older disk cache");
});

test("adding a provider restores its catalog and removing a provider drops its models", async () => {
  const initial = configuration();
  const next = configuration();
  next.providers.second = { ...next.providers.gateway!, baseUrl: "https://gateway.invalid/second/v1" };
  next.models.second = { provider: "second", model: "custom-chat" };
  next.defaultModel = "second";
  const store = configurationStore(next);
  const models = new InMemoryModelsStore();
  await cache(models, next, 32_000, "second");
  const manager = new ModelManager("/synthetic", initial, store, new AiRegistry(), models, [["gateway", catalog(200_000)]]);
  assert.equal((await manager.refreshFromDisk()).contextWindow, 32_000);
  assert.equal(manager.listModels().find((choice) => choice.alias === "selected")?.contextWindow, 200_000);
  delete next.providers.gateway;
  delete next.models.selected;
  await store.save(next);
  await manager.refreshFromDisk();
  assert.equal(manager.listModels().some((choice) => choice.provider === "gateway"), false);
});

test("an invalid reload preserves the active model, config and revision until a valid reload succeeds", async () => {
  const initial = configuration();
  const next = configuration({ baseUrl: "https://gateway.invalid/plan-b/v1", requiresApiKey: true, apiKeyEnv: "BINY_FIXTURE_MISSING_MODEL_CACHE_KEY" });
  const store = configurationStore(initial);
  const models = new InMemoryModelsStore();
  await cache(models, next, 32_000);
  const manager = new ModelManager("/synthetic", initial, store, new AiRegistry(), models, [["gateway", catalog(200_000)]]);
  const settings = manager.getModelSettings();
  const original = structuredClone(initial);
  await store.save(next);
  await assert.rejects(manager.preparePrompt(), /BINY_FIXTURE_MISSING_MODEL_CACHE_KEY/u);
  assert.deepEqual(initial, original);
  assert.equal(manager.getModelSettings(), settings);
  assert.equal(manager.getInfo().contextWindow, 200_000);
  await assert.rejects(manager.preparePrompt(), /BINY_FIXTURE_MISSING_MODEL_CACHE_KEY/u, "failed revision must be retried");
  next.providers.gateway!.requiresApiKey = false;
  await store.save(next);
  await manager.preparePrompt();
  assert.equal(manager.getInfo().contextWindow, 32_000);
});

test("OAuth credential reload preserves catalog and current-turn model selection", async () => {
  const initial = configuration({ authMode: "oauth-bearer", apiKey: "fixture-old-access", oauth: {
    provider: "fixture-oauth", refreshToken: "fixture-refresh", expiresAt: Date.now() + 3_600_000
  } });
  initial.models.next = { provider: "gateway", model: "custom-next" };
  const store = configurationStore(initial);
  const manager = new ModelManager("/synthetic", initial, store, new AiRegistry(), undefined, [
    ["gateway", [...catalog(200_000), ...catalog(64_000, "custom-next")]]
  ]);
  const next = structuredClone(initial);
  next.defaultModel = "next";
  next.providers.gateway!.apiKey = "fixture-new-access";
  await store.save(next);
  await manager.preparePrompt(undefined, false);
  assert.equal(manager.getInfo().modelAlias, "selected");
  assert.equal(manager.getInfo().contextWindow, 200_000);
  assert.equal(initial.providers.gateway!.apiKey, "fixture-new-access");
  await manager.preparePrompt();
  assert.equal(manager.getInfo().modelAlias, "next");
  assert.equal(manager.getInfo().contextWindow, 64_000);
});

test("switchModel uses the catalog of the effective persisted provider", async () => {
  const initial = configuration();
  const next = configuration({ baseUrl: "https://gateway.invalid/plan-b/v1" });
  const store = configurationStore(next);
  const models = new InMemoryModelsStore();
  await cache(models, next, 32_000);
  const manager = new ModelManager("/synthetic", initial, store, new AiRegistry(), models, [["gateway", catalog(200_000)]]);
  assert.equal((await manager.switchModel("selected")).contextWindow, 32_000);
  assert.equal((await store.load()).models.selected!.contextWindow, undefined, "catalog limits are not saved as user overrides");
});

test("a config save during catalog restore remains visible to the next prompt", async () => {
  const initial = configuration();
  const next = configuration({ baseUrl: "https://gateway.invalid/plan-b/v1" });
  const newest = configuration({ baseUrl: "https://gateway.invalid/plan-c/v1" });
  const store = configurationStore(initial);
  const models = new InMemoryModelsStore();
  await cache(models, next, 32_000);
  await cache(models, newest, 64_000);
  const readMany = models.readMany.bind(models);
  let reading!: () => void;
  const started = new Promise<void>((resolve) => { reading = resolve; });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  models.readMany = async (keys) => {
    reading();
    await gate;
    return await readMany(keys);
  };
  const manager = new ModelManager("/synthetic", initial, store, new AiRegistry(), models, [["gateway", catalog(200_000)]]);
  await store.save(next);
  const reloading = manager.refreshFromDisk();
  await started;
  await store.save(newest);
  release();
  assert.equal((await reloading).contextWindow, 32_000);
  await manager.preparePrompt();
  assert.equal(manager.getInfo().contextWindow, 64_000);
  assert.equal(initial.providers.gateway!.baseUrl, newest.providers.gateway!.baseUrl);
});

test("invalidated context recovery propagates fetch failure and cancellation instead of silently admitting 32K", async () => {
  const initial = configuration();
  const store = configurationStore(initial);
  const models = new InMemoryModelsStore();
  await models.write("gateway", { sourceKey: "gateway::obsolete", models: catalog(500_000) });
  const ai = new AiRegistry();
  const definition = ai.providers.get("openai-compatible")!.definition;
  let requests = 0;
  const controller = new AbortController();
  ai.registerProvider({ ...definition, fetchModels: async ({ signal }) => {
    requests++;
    if (requests === 1) throw new Error("catalog unavailable");
    if (requests === 2) {
      controller.abort(new Error("catalog cancelled"));
      signal?.throwIfAborted();
    }
    return catalog(1_000_000);
  } });
  const manager = await ModelManager.create("/synthetic", initial, store, ai, models);
  await assert.rejects(manager.preparePrompt(), /catalog unavailable/u);
  await assert.rejects(manager.preparePrompt(controller.signal), /catalog cancelled/u);
  assert.equal(manager.getInfo().contextWindowIsFallback, true);
  assert.equal(await models.read(modelCatalogCacheKey("gateway", initial.providers.gateway!)), undefined);
  await manager.preparePrompt();
  assert.equal(manager.getContextBudget().maxInputTokens, 950_000);
  assert.equal(manager.getModelSettings().contextWindow, 1_000_000);
  await manager.preparePrompt();
  assert.equal(requests, 3, "known capacity does not refresh again on every model step");
});

test("a resident manager with unknown capacity adopts a same-source catalog refreshed by another client", async () => {
  const initial = configuration();
  const store = configurationStore(initial);
  const models = new InMemoryModelsStore();
  const ai = new AiRegistry();
  ai.registerProvider({ ...ai.providers.get("openai-compatible")!.definition,
    fetchModels: async () => { throw new Error("a current disk catalog needs no network"); } });
  const manager = await ModelManager.create("/synthetic", initial, store, ai, models);
  assert.equal(manager.getInfo().contextWindowIsFallback, true);
  await cache(models, initial, 1_000_000);
  await manager.preparePrompt(undefined, false);
  assert.equal(manager.getInfo().contextWindow, 1_000_000);
  assert.equal(manager.getModelSettings().contextWindow, 1_000_000);
  assert.equal(manager.getContextBudget().maxInputTokens, 950_000);
});

test("catalog recovery preserves explicit limits and never guesses an unknown model or an overridden endpoint", async () => {
  for (const kind of ["unknown", "profile", "endpoint"] as const) {
    const initial = configuration(kind === "profile" ? { modelProfiles: { "custom-chat": { contextWindow: 64_000 } } } : {});
    if (kind === "endpoint") initial.models.selected!.baseUrl = "https://other.invalid/v1";
    const models = new InMemoryModelsStore();
    if (kind !== "unknown") await models.write("gateway", { sourceKey: "gateway::obsolete", models: catalog(500_000) });
    const ai = new AiRegistry();
    ai.registerProvider({ ...ai.providers.get("openai-compatible")!.definition,
      fetchModels: async () => { throw new Error("unrelated or unnecessary catalog request"); } });
    const manager = await ModelManager.create("/synthetic", initial, configurationStore(initial), ai, models);
    await manager.preparePrompt();
    assert.equal(manager.getInfo().contextWindow, kind === "profile" ? 64_000 : 32_768);
    assert.equal(manager.getInfo().contextWindowIsFallback, kind !== "profile");
  }
});
