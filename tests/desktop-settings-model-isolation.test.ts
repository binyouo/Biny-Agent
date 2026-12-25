import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { configSchema, defaultConfig } from "../src/config/schema.js";
import { createFileConfigStore, updateConfig } from "../src/config/store.js";
import { DesktopAgentManager } from "../src/desktop/electron/main/DesktopAgentManager.js";
import { DesktopProjectService } from "../src/desktop/electron/main/DesktopProjectService.js";
import { DesktopStateStore } from "../src/desktop/electron/main/DesktopStateStore.js";
import { DesktopSettingsTransaction } from "../src/desktop/electron/main/DesktopSettingsTransaction.js";
import { DesktopUserDataStore } from "../src/desktop/electron/main/DesktopUserDataStore.js";
import { settingsSaveInputSchema } from "../src/desktop/electron/main/settingsSaveInputSchema.js";
import { InMemoryModelsStore, modelCatalogCacheKey } from "../src/llm/ModelsStore.js";
import { CODEX_OAUTH_TOKEN_ENDPOINT } from "../src/llm/subscriptionAuth.js";
import type { RuntimeHostClient } from "../src/runtime/host/client.js";

async function createFixture(fetcher?: typeof fetch) {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-settings-model-isolation-"));
  const workspace = path.join(root, "project");
  await mkdir(workspace);
  const state = new DesktopStateStore(path.join(root, "state.json"));
  await state.load();
  const storage = new DesktopUserDataStore(path.join(root, "desktop"));
  await storage.initialize();
  const credentials = new Map<string, string>();
  const store = createFileConfigStore(workspace, { globalDir: path.join(root, "config"), credentialStore: {
    persistent: false, get: async (account) => credentials.get(account),
    set: async (account, value) => { credentials.set(account, value); }, delete: async (account) => { credentials.delete(account); }
  } });
  store.supportsDetachedRuntimeHost = false;
  const config = configSchema.parse({ ...defaultConfig, defaultModel: "chat",
    context: { ...defaultConfig.context, memory: { ...defaultConfig.context.memory, useMemories: false, generateMemories: false } },
    providers: Object.fromEntries(["chat-provider", "tool-provider", "vision-provider"].map(id => [id, {
      type: "openai-compatible", baseUrl: `https://${id}.invalid/v1`, requiresApiKey: false
    }])),
    models: { chat: { provider: "chat-provider", model: "chat" }, tool: { provider: "tool-provider", model: "tool" },
      vision: { provider: "vision-provider", model: "vision" } }
  });
  await store.save(config);
  const projects = new DesktopProjectService(state, storage, store);
  const project = await projects.createProject(workspace);
  const catalogs = new InMemoryModelsStore();
  await catalogs.write(modelCatalogCacheKey("vision-provider", config.providers["vision-provider"]!), { models: [{
    id: "vision", provider: "vision-provider", displayName: "Vision", contextWindow: 128_000,
    maxOutputTokens: 8192, capabilities: { vision: true }, reasoningEfforts: []
  }] });
  const manager = new DesktopAgentManager(state, projects, store, () => {}, undefined, catalogs, fetcher ?? (async () => {
    throw new Error("Saving a model choice must not fetch remote catalogs");
  }));
  return { root, manager, store, state, project, projects, catalogs, async close() {
    await manager.closeAll();
    await rm(root, { recursive: true, force: true });
  } };
}

test("global memory changes reach existing project hosts without restarting either host's sessions", async context => {
  const h = await createFixture();
  try {
    const second = await h.projects.createEmptyProject(path.join(h.root, "second"));
    await h.manager.setPermissionMode(h.project.id, "read-only");
    await h.manager.setPermissionMode(second.id, "read-only");
    const internals = h.manager as unknown as { runtimes: Map<string, { runtime: RuntimeHostClient }>; idleRuntimeRebuildTail: Promise<void> };
    const clients = [h.project.id, second.id].map(id => internals.runtimes.get(id)!.runtime);
    const restarts = clients.map(client => context.mock.method(client, "restartRuntime", client.restartRuntime.bind(client)));
    const originalIds = clients.map(client => client.getSnapshot().info.sessionId);
    const settings = new DesktopSettingsTransaction(h.state, h.manager);
    const before = await settings.snapshot(h.project.id);
    const saved = await settings.save(h.project.id, { expectedPreferenceRevision: before.preferenceRevision,
      expectedConfigRevision: before.configRevision, memory: { ...before.memory, enabled: true, useMemories: true } });
    assert.equal(saved.status, "committed");
    await internals.idleRuntimeRebuildTail;
    assert.deepEqual(restarts.map(restart => restart.mock.callCount()), [0, 0]);
    assert.deepEqual(clients.map(client => client.getSnapshot().info.sessionId), originalIds);
    const updated = await Promise.all(clients.map(client => client.getPersonalizationState()));
    assert.deepEqual(updated.map(state => state.resolved.useMemories), [true, true]);
  } finally { await h.close(); }
});

test("combined settings preserve normalization and reject invalid candidates before persistence", async () => {
  const h = await createFixture();
  try {
    const before = await h.store.load();
    const input = settingsSaveInputSchema.parse({
      expectedPreferenceRevision: h.state.settingsPreferences().revision,
      expectedConfigRevision: await h.manager.settingsConfigRevision(h.project.id),
      memory: { useMemories: false, generateMemories: false },
      identity: { enabled: false, userEnabled: true },
      compaction: { enabled: false },
      rtkEnabled: false,
      toolExecutionMode: "direct",
      chatParams: { temperature: 0.3 },
      permission: { mode: "read-only", allowTools: ["Read"], allowPaths: ["src"], denyPaths: ["private"], criticalAlwaysAsk: true },
      skills: { globalDefaults: { alpha: true }, projectOverrides: { alpha: false } },
      activity: { enabled: false, captureDebounceMs: 1 },
      webSearch: { provider: "google", visibleBrowsing: false, timeoutMs: 4_000, maxResults: 3 },
      redaction: { enabled: true },
      models: { upserts: [], removeAliases: [], toolModel: { alias: "tool" } }
    });
    const originalInput = structuredClone(input);
    const prepared = await h.manager.prepareSettingsConfig(h.project.id, input);
    assert.equal(prepared.after.context.memory.enabled, false);
    assert.equal(prepared.after.context.memory.maxRecalled, 5);
    assert.deepEqual(prepared.after.context.identity, { enabled: false, userEnabled: true });
    assert.equal(prepared.after.context.compaction.enabled, false);
    assert.equal(prepared.after.agent.rtkEnabled, false);
    assert.equal(prepared.after.agent.toolExecutionMode, "direct");
    assert.equal(prepared.after.chat.temperature, 0.3);
    assert.equal(prepared.after.chat.cacheMarkers, true);
    assert.deepEqual(prepared.after.permission, input.permission);
    assert.deepEqual(prepared.after.extensions.skillDefaults, { alpha: true });
    assert.deepEqual(Object.values(prepared.after.extensions.skillProjectOverrides), [{ alpha: false }]);
    assert.equal(prepared.after.activity.enabled, false);
    assert.equal(prepared.after.activity.captureDebounceMs, 3_000);
    assert.deepEqual(prepared.after.web.search, { provider: "google", visibleBrowsing: false, timeoutMs: 4_000, maxResults: 3 });
    assert.deepEqual(prepared.after.redaction, { enabled: true });
    assert.equal(prepared.after.toolModel, "tool");
    assert.deepEqual(prepared.before, before);
    assert.deepEqual(input, originalInput);
    assert.deepEqual(await h.store.load(), before);
    await assert.rejects(h.manager.prepareSettingsConfig(h.project.id, {
      ...input, models: undefined, webSearch: { ...input.webSearch!, maxResults: 0 }
    }), /maxResults/u);
    assert.deepEqual(await h.store.load(), before);
  } finally { await h.close(); }
});

test("saving a vision selection reads only its Provider catalog", async context => {
  const h = await createFixture();
  try {
    const reads: string[][] = [];
    const readMany = h.catalogs.readMany.bind(h.catalogs);
    context.mock.method(h.catalogs, "readMany", async (keys: readonly string[]) => {
      reads.push([...keys]);
      return await readMany(keys);
    });
    const prepared = await h.manager.prepareSettingsConfig(h.project.id, {
      expectedPreferenceRevision: h.state.settingsPreferences().revision,
      expectedConfigRevision: await h.manager.settingsConfigRevision(h.project.id),
      models: { upserts: [], removeAliases: [], visionModel: { alias: "vision" } }
    });
    assert.equal(prepared.after.visionModel, "vision");
    assert.equal(prepared.after.toolModel, undefined);
    assert.equal(prepared.after.defaultModel, "chat");
    assert.equal(reads.length, 1);
    assert.ok(reads.flat().every(key => key === "vision-provider" || key.startsWith("vision-provider::")),
      "vision validation must not load chat or tool Provider catalogs");
  } finally { await h.close(); }
});

test("model management receipts carry the confirmed default model and clear hidden selections without a workspace reload", async context => {
  const h = await createFixture();
  try {
    const transaction = new DesktopSettingsTransaction(h.state, h.manager);
    const base = await transaction.snapshot(h.project.id);
    assert.equal(base.models.selectedModel?.modelAlias, "chat");
    const workspaceReads = context.mock.method(h.manager, "workspaceSnapshot", () => {
      throw new Error("Model management must not read workspace sessions");
    });
    const updated = await transaction.save(h.project.id, {
      expectedPreferenceRevision: base.preferenceRevision,
      expectedConfigRevision: base.configRevision,
      models: { upserts: [], removeAliases: [], modelProfiles: {
        "chat-provider": { chat: { contextWindow: 96_000 } }
      } }
    });
    assert.ok(updated.status === "committed" && updated.snapshot);
    assert.equal(updated.snapshot.models.selectedModel?.modelAlias, "chat");
    assert.equal(updated.snapshot.models.selectedModel?.contextWindow, 96_000);
    assert.equal(updated.snapshot.models.selectedModel?.contextWindowIsFallback, false);
    const hidden = await transaction.save(h.project.id, {
      expectedPreferenceRevision: updated.snapshot.preferenceRevision,
      expectedConfigRevision: updated.snapshot.configRevision,
      models: { upserts: [], removeAliases: [], modelProfiles: {
        "chat-provider": { chat: { contextWindow: 96_000, showInPicker: false } }
      } }
    });
    assert.ok(hidden.status === "committed" && hidden.snapshot);
    assert.equal(hidden.snapshot.models.defaultModel, "chat");
    assert.equal(hidden.snapshot.models.selectedModel, undefined);
    assert.equal(hidden.snapshot.models.configured.find(model => model.alias === "chat")?.showInPicker, false);
    assert.equal(workspaceReads.mock.callCount(), 0);
  } finally { await h.close(); }
});

test("model choices leave resident runtimes intact while shared execution settings still refresh them", async context => {
  const h = await createFixture();
  try {
    await h.manager.setPermissionMode(h.project.id, "read-only");
    const internals = h.manager as unknown as {
      runtimes: Map<string, { runtime: { restartRuntime(sessionId?: string): Promise<unknown> } }>;
      idleRuntimeRebuildTail: Promise<void>;
    };
    const resident = internals.runtimes.get(h.project.id);
    assert.ok(resident);
    const restarts = context.mock.method(resident.runtime, "restartRuntime", resident.runtime.restartRuntime.bind(resident.runtime));
    const prepare = async (toolModel?: string, rtkEnabled?: boolean) => await h.manager.prepareSettingsConfig(h.project.id, {
      expectedPreferenceRevision: h.state.settingsPreferences().revision,
      expectedConfigRevision: await h.manager.settingsConfigRevision(h.project.id),
      models: toolModel === undefined ? undefined : { upserts: [], removeAliases: [], toolModel: { alias: toolModel } },
      rtkEnabled
    });
    const selection = await prepare("tool");
    await h.manager.commitSettingsConfig(selection, "model-only");
    await h.manager.finalizeSettingsConfig(h.project.id, "model-only");
    h.manager.settingsCommitted(selection);
    await internals.idleRuntimeRebuildTail;
    assert.equal(restarts.mock.callCount(), 0, "tool selection is read by the next turn and must not rebuild resident projects");
    assert.equal((await h.store.load()).toolModel, "tool");

    const shared = await prepare(undefined, !selection.after.agent.rtkEnabled);
    await h.manager.commitSettingsConfig(shared, "shared-setting");
    await h.manager.finalizeSettingsConfig(h.project.id, "shared-setting");
    h.manager.settingsCommitted(shared);
    await internals.idleRuntimeRebuildTail;
    assert.equal(restarts.mock.callCount(), 1, "shared execution settings retain their real Runtime refresh");
  } finally { await h.close(); }
});

test("model visibility transactions preserve resident runtimes while capacity and capability edits still rebuild", async context => {
  const h = await createFixture();
  try {
    await h.manager.setPermissionMode(h.project.id, "read-only");
    const internals = h.manager as unknown as {
      runtimes: Map<string, { runtime: {
        restartRuntime(sessionId?: string): Promise<unknown>;
        refreshModel(): Promise<unknown>;
        listModels(): Promise<Array<{ alias: string; showInPicker?: boolean }>>;
      } }>;
      idleRuntimeRebuildTail: Promise<void>;
    };
    const resident = internals.runtimes.get(h.project.id)!;
    const restarts = context.mock.method(resident.runtime, "restartRuntime", resident.runtime.restartRuntime.bind(resident.runtime));
    const transaction = new DesktopSettingsTransaction(h.state, h.manager);
    let snapshot = await transaction.snapshot(h.project.id);
    for (const showInPicker of [false, true, undefined]) {
      const result = await transaction.save(h.project.id, {
        expectedPreferenceRevision: snapshot.preferenceRevision,
        expectedConfigRevision: snapshot.configRevision,
        models: { upserts: [], removeAliases: [], modelProfiles: {
          "chat-provider": { chat: { showInPicker } }
        } }
      });
      assert.ok(result.status === "committed" && result.snapshot);
      snapshot = result.snapshot;
      await internals.idleRuntimeRebuildTail;
      assert.equal(restarts.mock.callCount(), 0, "Model visibility must not rebuild resident projects");
      assert.equal(snapshot.models.configured.find(model => model.alias === "chat")?.showInPicker, showInPicker ?? true);
      await resident.runtime.refreshModel();
      assert.equal((await resident.runtime.listModels()).find(model => model.alias === "chat")?.showInPicker, showInPicker ?? true,
        "The TUI model-menu refresh path adopts visibility without restarting the Host");
    }
    for (const profile of [{ contextWindow: 96_000 }, { contextWindow: 96_000, capabilities: { vision: true } }]) {
      const result = await transaction.save(h.project.id, {
        expectedPreferenceRevision: snapshot.preferenceRevision,
        expectedConfigRevision: snapshot.configRevision,
        models: { upserts: [], removeAliases: [], modelProfiles: { "chat-provider": { chat: profile } } }
      });
      assert.ok(result.status === "committed" && result.snapshot);
      snapshot = result.snapshot;
      await internals.idleRuntimeRebuildTail;
    }
    assert.equal(restarts.mock.callCount(), 2, "Both execution metadata edits retain the existing rebuild path");
  } finally { await h.close(); }
});

test("tool and vision saves return confirmed selections without loading unrelated settings", async context => {
  const h = await createFixture();
  try {
    const transaction = new DesktopSettingsTransaction(h.state, h.manager);
    const base = await transaction.snapshot(h.project.id);
    const readMany = context.mock.method(h.catalogs, "readMany", h.catalogs.readMany.bind(h.catalogs));
    const snapshotRead = context.mock.method(h.manager, "settingsConfigSnapshot", h.manager.settingsConfigSnapshot.bind(h.manager));
    const input = {
      expectedPreferenceRevision: base.preferenceRevision,
      expectedConfigRevision: base.configRevision,
      models: { upserts: [], removeAliases: [], toolModel: { alias: "tool" } }
    };
    const result = await transaction.save(h.project.id, input);
    assert.equal(result.status, "committed");
    assert.equal(result.snapshot, undefined, "a local model choice does not need a complete settings snapshot");
    assert.ok(result.status === "committed" && result.modelSelection);
    assert.equal(result.modelSelection.configRevision, await h.manager.settingsConfigRevision(h.project.id));
    assert.deepEqual(result.modelSelection.models, { toolModel: "tool", toolModelThinking: undefined, visionModel: undefined, visionModelEnabled: false, resolvedToolModel: "tool" });
    assert.equal(snapshotRead.mock.callCount(), 0);
    assert.equal(readMany.mock.callCount(), 0);

    const vision = await transaction.save(h.project.id, { ...input,
      expectedConfigRevision: result.modelSelection.configRevision,
      models: { upserts: [], removeAliases: [], visionModel: { alias: "vision" } }
    });
    assert.ok(vision.status === "committed" && vision.modelSelection);
    assert.deepEqual(vision.modelSelection.models, { toolModel: "tool", toolModelThinking: undefined, visionModel: "vision", visionModelEnabled: true, resolvedToolModel: "tool" });
    assert.equal(snapshotRead.mock.callCount(), 0);
    assert.equal(readMany.mock.callCount(), 1, "only the target vision Provider requires catalog validation");

    const conflict = await transaction.save(h.project.id, input);
    assert.equal(conflict.status, "rolled_back");
    assert.equal(conflict.snapshot?.models.visionModel, "vision", "conflict recovery still returns full current settings");
    const stale = await transaction.save(h.project.id, {
      expectedPreferenceRevision: base.preferenceRevision, expectedConfigRevision: base.configRevision, chatParams: base.chatParams
    });
    assert.equal(stale.status, "rolled_back");
    assert.equal(stale.snapshot?.models.visionModel, "vision", "a fresh revision always comes with the models it covers");
    assert.equal((await h.store.load()).visionModel, "vision");

    const disabled = await transaction.save(h.project.id, { ...input,
      expectedConfigRevision: conflict.snapshot!.configRevision,
      models: { upserts: [], removeAliases: [], visionModel: { alias: undefined } }
    });
    assert.ok(disabled.status === "committed" && disabled.modelSelection);
    assert.equal(disabled.modelSelection.models.visionModel, undefined);
    const persisted = await h.store.load();
    assert.equal(persisted.visionModel, undefined, "显式清空选择仍可移除已保存的视觉模型");
    assert.equal(persisted.toolModel, "tool");
    assert.equal(persisted.defaultModel, "chat");
  } finally { await h.close(); }
});

/** 配置落盘时省略没有值的字段，按落盘后的内容比较。 */
const stored = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

function accountLogin(h: Awaited<ReturnType<typeof createFixture>>, models: Array<{ id: string; displayName: string; supportsThinking: boolean }>): string {
  const handle = randomUUID();
  const internals = h.manager as unknown as { stagedSettingsCredentials: Map<string, unknown> };
  internals.stagedSettingsCredentials.set(handle, { kind: "oauth-login", projectId: h.project.id, expiresAt: Date.now() + 60_000, authenticated: {
    provider: "openai-codex", accessToken: "renewed-access", refreshToken: "renewed-refresh", expiresAt: 1_900_000_000_000, accountId: "account", models
  } });
  return handle;
}

async function prepareModels(h: Awaited<ReturnType<typeof createFixture>>, models: Parameters<typeof h.manager.prepareSettingsConfig>[1]["models"]) {
  const input = settingsSaveInputSchema.parse({
    expectedPreferenceRevision: h.state.settingsPreferences().revision,
    expectedConfigRevision: await h.manager.settingsConfigRevision(h.project.id),
    models
  });
  return (await h.manager.prepareSettingsConfig(h.project.id, input)).after;
}

test("signing in again keeps the account's models, their options, the default model and the connection's own settings", async () => {
  const h = await createFixture();
  try {
    const base = await h.store.load();
    const main = { provider: "openai-codex", model: "gpt-main", displayName: "我的主力", headers: { "X-Team": "biny" }, contextWindow: 200_000 };
    await h.store.save(configSchema.parse({ ...base,
      defaultModel: "main", thinking: { enabled: true, effort: "medium" },
      providers: { ...base.providers, "openai-codex": { type: "openai-codex", baseUrl: "https://chatgpt.com/backend-api/codex", apiKey: "old-access", authMode: "oauth-bearer",
        oauth: { provider: "openai-codex", refreshToken: "old-refresh", expiresAt: 1, accountId: "account" },
        displayName: "我的账号", headers: { "X-Proxy": "1" }, timeoutMs: 90_000, retry: { maxRetries: 5 },
        modelProfiles: { "gpt-main": { maxOutputTokens: 8_000 } } } },
      models: { ...base.models, main, "openai-codex-gpt-retired": { provider: "openai-codex", model: "gpt-retired" },
        "openai-codex-gpt-new": { provider: "chat-provider", model: "taken-alias" } }
    }));
    const before = await h.store.load();
    const after = await prepareModels(h, { upserts: [], removeAliases: [], oauthCredentialHandles: [accountLogin(h, [
      { id: "gpt-new", displayName: "GPT-new", supportsThinking: true }, { id: "gpt-main", displayName: "GPT-main", supportsThinking: true }
    ])] });
    assert.equal(after.defaultModel, "main");
    assert.deepEqual(after.thinking, before.thinking);
    const { "openai-codex-gpt-new-2": added, ...kept } = after.models;
    assert.deepEqual(stored(kept), stored(before.models), "已有模型连同参数和名称都保持原样");
    assert.equal(added?.model, "gpt-new", "账号新增的模型换一个没被占用的名称");
    const { apiKey, oauth, ...connection } = after.providers["openai-codex"]!;
    const { apiKey: oldKey, oauth: oldOauth, ...previous } = before.providers["openai-codex"]!;
    assert.deepEqual(stored(connection), stored(previous));
    assert.notEqual(apiKey, oldKey);
    assert.equal(apiKey, "renewed-access");
    assert.equal(oauth?.refreshToken, "renewed-refresh");
    assert.notEqual(oauth?.expiresAt, oldOauth?.expiresAt);
  } finally { await h.close(); }
});

test("signing in switches the default only when the current one cannot be used", async () => {
  const h = await createFixture();
  try {
    const models = [{ id: "gpt-first", displayName: "GPT-first", supportsThinking: true }, { id: "gpt-second", displayName: "GPT-second", supportsThinking: true }];
    const usable = await prepareModels(h, { upserts: [], removeAliases: [], oauthCredentialHandles: [accountLogin(h, models)] });
    assert.equal(usable.defaultModel, "chat");
    const base = await h.store.load();
    await h.store.save(configSchema.parse({ ...base, thinking: { enabled: true, effort: "medium" },
      providers: { ...base.providers, "chat-provider": { type: "openai-compatible", baseUrl: "https://chat-provider.invalid/v1", requiresApiKey: true, apiKeyEnv: "BINY_TEST_MISSING_KEY" } } }));
    const switched = await prepareModels(h, { upserts: [], removeAliases: [], oauthCredentialHandles: [accountLogin(h, models)] });
    assert.equal(switched.defaultModel, "openai-codex-gpt-first");
    assert.deepEqual(switched.thinking, { enabled: false, effort: "high" });
  } finally { await h.close(); }
});

test("saving a model's options changes the model and leaves its connection alone", async () => {
  const h = await createFixture();
  try {
    const base = await h.store.load();
    await h.store.save(configSchema.parse({ ...base, providers: { ...base.providers, "chat-provider": {
      type: "openai-compatible", protocol: "anthropic", baseUrl: "https://gateway.invalid/anthropic", requiresApiKey: false,
      headers: { "X-Proxy": "1" }, retry: { maxRetries: 5 }, modelProfiles: { other: { contextWindow: 64_000 } }
    } } }));
    const before = await h.store.load();
    // 界面按地址猜出的类型、协议和地址都与保存的连接不同。
    const options = { alias: "chat", providerAlias: "chat-provider", providerType: "deepseek", displayName: "chat", protocol: "openai-compatible" as const,
      baseUrl: "https://api.deepseek.com", requiresApiKey: true, model: "chat", supportsTools: true, apiBackend: "responses" as const,
      headers: { "X-Custom-Header": "1234567" }, modelProfile: { maxOutputTokens: 4_000 } };
    const after = await prepareModels(h, { upserts: [options], removeAliases: [] });
    assert.deepEqual(stored(after.providers["chat-provider"]),
      { ...stored(before.providers["chat-provider"]), modelProfiles: { other: { contextWindow: 64_000 }, chat: { maxOutputTokens: 4_000 } } });
    assert.equal(after.models.chat?.apiBackend, "responses");
    assert.deepEqual(after.models.chat?.headers, { "X-Custom-Header": "1234567" });
    await h.store.save(after);
    const cleared = await prepareModels(h, { upserts: [{ ...options, headers: {} }], removeAliases: [] });
    assert.deepEqual(cleared.models.chat?.headers, {});
  } finally { await h.close(); }
});

test("vision toggle persists independently of its model without catalog reads or runtime restarts", async context => {
  const h = await createFixture();
  try {
    await h.manager.setPermissionMode(h.project.id, "read-only");
    const internals = h.manager as unknown as {
      runtimes: Map<string, { runtime: { restartRuntime(sessionId?: string): Promise<unknown> } }>;
      idleRuntimeRebuildTail: Promise<void>;
    };
    const resident = internals.runtimes.get(h.project.id)!;
    const restarts = context.mock.method(resident.runtime, "restartRuntime", resident.runtime.restartRuntime.bind(resident.runtime));
    const transaction = new DesktopSettingsTransaction(h.state, h.manager);
    const base = await transaction.snapshot(h.project.id);
    const selected = await transaction.save(h.project.id, { expectedPreferenceRevision: base.preferenceRevision,
      expectedConfigRevision: base.configRevision, models: { upserts: [], removeAliases: [], visionModel: { alias: "vision" } } });
    assert.ok(selected.status === "committed" && selected.modelSelection);
    let revision = selected.modelSelection.configRevision;
    const reads = context.mock.method(h.catalogs, "readMany", h.catalogs.readMany.bind(h.catalogs));
    const snapshots = context.mock.method(h.manager, "settingsConfigSnapshot", h.manager.settingsConfigSnapshot.bind(h.manager));
    for (const enabled of [false, true, false]) {
      const result = await transaction.save(h.project.id, { expectedPreferenceRevision: base.preferenceRevision,
        expectedConfigRevision: revision, models: { upserts: [], removeAliases: [], visionModelEnabled: enabled } });
      assert.ok(result.status === "committed" && result.modelSelection);
      revision = result.modelSelection.configRevision;
      assert.equal(result.modelSelection.models.visionModelEnabled, enabled);
      assert.equal(result.modelSelection.models.visionModel, "vision");
      const persisted = await h.store.load();
      assert.equal(persisted.visionModelEnabled, enabled);
      assert.equal(persisted.visionModel, "vision");
      assert.equal(persisted.defaultModel, "chat");
    }
    await internals.idleRuntimeRebuildTail;
    assert.equal(restarts.mock.callCount(), 0);
    assert.equal(reads.mock.callCount(), 0);
    assert.equal(snapshots.mock.callCount(), 0);
    assert.equal((await transaction.snapshot(h.project.id)).models.visionModelEnabled, false);
  } finally { await h.close(); }
});

test("refreshing one Provider does not restore the other Provider catalogs", async context => {
  const requested: string[] = [];
  const h = await createFixture(async input => {
    requested.push(String(input));
    return new Response(JSON.stringify({ data: [{ id: "new-tool" }] }), { headers: { "content-type": "application/json" } });
  });
  try {
    const readMany = context.mock.method(h.catalogs, "readMany", h.catalogs.readMany.bind(h.catalogs));
    const result = await h.manager.fetchModelCatalog(h.project.id, "tool-provider", true);
    assert.equal(result.source, "fetched");
    assert.ok(result.models.some(model => model.id === "new-tool"));
    assert.equal(requested.length, 1);
    assert.ok(requested[0]!.startsWith("https://tool-provider.invalid/"));
    assert.ok(readMany.mock.calls.flatMap(call => call.arguments[0]).every(key => key === "tool-provider" || key.startsWith("tool-provider::")),
      "refreshing a single Provider cannot read unrelated Provider catalogs");
  } finally { await h.close(); }
});

test("an expired account login is renewed and saved before a model test or a catalog refresh", async () => {
  let current = "refresh-0", renewals = 0;
  const used: Array<string | null> = [];
  const h = await createFixture(async (input, init) => {
    if (String(input) === CODEX_OAUTH_TOKEN_ENDPOINT) {
      if (new URLSearchParams(String(init?.body)).get("refresh_token") !== current) return Response.json({ error: "refresh_token_reused" }, { status: 401 });
      current = `refresh-${String(++renewals)}`;
      return Response.json({ access_token: `access-${String(renewals)}`, refresh_token: current, expires_in: 3600 });
    }
    used.push(new Headers(init?.headers).get("authorization"));
    if (!init?.body) return Response.json({ models: [{ slug: "fixture-model" }], data: [{ id: "fixture-model" }] });
    const message = { id: "m", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "pong", annotations: [] }] };
    const response = { id: "r", created_at: 1, model: "fixture-model", status: "completed", output: [message], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } };
    return JSON.parse(String(init.body)).stream !== true ? Response.json(response) : new Response(
      [{ type: "response.created", response: { ...response, status: "in_progress", output: [] } }, { type: "response.completed", response }]
        .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
  });
  const expired = { type: "openai-codex" as const, baseUrl: "https://account.invalid/v1", authMode: "oauth-bearer" as const, requiresApiKey: false };
  const expire = async () => { await updateConfig(h.store, undefined, (config) => configSchema.parse({ ...config,
    providers: { ...config.providers, account: { ...expired, ...config.providers.account, apiKey: config.providers.account?.apiKey ?? "access-0", oauth: { provider: "openai-codex", refreshToken: current, expiresAt: 1 } } },
    models: { ...config.models, account: { provider: "account", model: "fixture-model" } } })); };
  const saved = async () => (await h.store.load()).providers.account?.oauth?.refreshToken;
  try {
    await expire();
    const tested = await h.manager.testModelConfiguration(h.project.id, { alias: "account", displayName: "Account", model: "fixture-model", providerAlias: "account", providerType: "openai-codex", supportsTools: true });
    assert.equal(tested.ok, true, tested.message);
    assert.equal(await saved(), "refresh-1");
    await expire();
    await h.manager.fetchModelCatalog(h.project.id, "account", true);
    assert.equal(await saved(), "refresh-2");
    assert.deepEqual(used, ["Bearer access-1", "Bearer access-2"]);
  } finally { await h.close(); }
});

test("a failed model selection readback rolls back and retains the full recovery snapshot", async context => {
  const h = await createFixture();
  try {
    const transaction = new DesktopSettingsTransaction(h.state, h.manager);
    const base = await transaction.snapshot(h.project.id);
    const revision = h.manager.settingsConfigRevision.bind(h.manager);
    let reads = 0;
    context.mock.method(h.manager, "settingsConfigRevision", async (projectId: string) => {
      reads += 1;
      return reads === 2 ? "sha256:unconfirmed" : await revision(projectId);
    });
    const result = await transaction.save(h.project.id, {
      expectedPreferenceRevision: base.preferenceRevision,
      expectedConfigRevision: base.configRevision,
      models: { upserts: [], removeAliases: [], toolModel: { alias: "tool" } }
    });
    assert.equal(result.status, "rolled_back");
    assert.ok(result.status === "rolled_back");
    assert.match(result.message ?? "", /复读校验失败/u);
    assert.equal(result.snapshot.models.toolModel, undefined);
    assert.equal(result.snapshot.models.defaultModel, "chat");
    assert.equal((await h.store.load()).toolModel, undefined);
    assert.equal(await transaction.recoverAtStartup(), undefined, "a verified rollback removes the pending journal");
  } finally { await h.close(); }
});
