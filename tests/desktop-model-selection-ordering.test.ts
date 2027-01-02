import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { configSchema, defaultConfig } from "../src/config/schema.js";
import { createFileConfigStore } from "../src/config/store.js";
import { DesktopAgentManager } from "../src/desktop/electron/main/DesktopAgentManager.js";
import { DesktopProjectService } from "../src/desktop/electron/main/DesktopProjectService.js";
import { DesktopStateStore } from "../src/desktop/electron/main/DesktopStateStore.js";
import { DesktopUserDataStore } from "../src/desktop/electron/main/DesktopUserDataStore.js";
import { FileModelsStore } from "../src/llm/ModelsStore.js";

test("a delayed older model switch cannot replace the later choice", { timeout: 20_000 }, async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "biny-model-choice-"));
  const previousAgentDir = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = path.join(folder, "agent");
  const workspacePath = path.join(folder, "project");
  await fs.mkdir(workspacePath);
  const provider = `model-choice-${randomUUID()}`;
  const configStore = createFileConfigStore(workspacePath, { globalDir: path.join(folder, "config"), credentialStore: {
    persistent: false, get: async () => undefined, set: async () => {}, delete: async () => {}
  } });
  configStore.supportsDetachedRuntimeHost = false;
  await configStore.save(configSchema.parse({
    ...defaultConfig, defaultModel: "alpha",
    providers: { [provider]: { type: "openai-compatible", baseUrl: "https://model-choice.invalid/v1", requiresApiKey: false } },
    models: Object.fromEntries(["alpha", "beta", "gamma"].map(alias => [alias, { provider, model: `chat-${alias}` }]))
  }));
  const storage = new DesktopUserDataStore(path.join(folder, "desktop"));
  await storage.initialize();
  const state = new DesktopStateStore(path.join(folder, "state.json"));
  await state.load();
  const projects = new DesktopProjectService(state, storage, configStore);
  const project = await projects.createProject(workspacePath);
  const modelsStore = new FileModelsStore(path.join(folder, "models.json"));
  await fs.writeFile(modelsStore.filePath, JSON.stringify({ version: 2, providers: {} }));
  const agents = new DesktopAgentManager(state, projects, configStore, () => {}, undefined, modelsStore);
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const readFile = fs.readFile;
  let held = false;
  try {
    await agents.workspaceSnapshot(project.id, false);
    fs.readFile = (async (...args: Parameters<typeof fs.readFile>) => {
      const bytes = await readFile(...args);
      if (!held && args[0] === modelsStore.filePath) { held = true; entered.resolve(); await release.promise; }
      return bytes;
    }) as typeof fs.readFile;
    const older = agents.switchModel(project.id, "beta", "off");
    await entered.promise;
    const newer = agents.switchModel(project.id, "gamma", "off");
    release.resolve();
    await Promise.all([older, newer]);
    assert.equal((await configStore.load()).defaultModel, "gamma");
  } finally {
    release.resolve();
    fs.readFile = readFile;
    await agents.closeAll();
    if (previousAgentDir === undefined) delete process.env.BINY_AGENT_DIR;
    else process.env.BINY_AGENT_DIR = previousAgentDir;
    await fs.rm(folder, { recursive: true, force: true });
  }
});
