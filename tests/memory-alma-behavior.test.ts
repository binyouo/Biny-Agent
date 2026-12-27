import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { APICallError } from "@ai-sdk/provider";
import { formatMemoryMatches, LocalMemory } from "../src/agent/context/LocalMemory.js";
import { MemoryMaintenance } from "../src/agent/context/MemoryMaintenance.js";
import { memoryExtractionFailure, noteMemoryExtractionFailure, noteMemoryExtractionSuccess } from "../src/agent/context/memoryExtractionHealth.js";
import { MemoryStorage } from "../src/agent/context/memoryStorage.js";
import type { MemoryEntry } from "../src/agent/context/memoryTypes.js";
import { rankByWords } from "../src/agent/context/memoryWords.js";
import { SemanticMemoryRetriever, type SemanticMemoryRetrieverOptions } from "../src/agent/context/SemanticMemoryRetriever.js";
import type { AgentMessage, AgentModel } from "../src/agent/core/types.js";
import { AgentSession } from "../src/agent/AgentSession.js";
import { BINY_AGENT_DIR_ENV } from "../src/config/paths.js";
import { defaultConfig } from "../src/config/schema.js";
import { PermissionManager } from "../src/permission/PermissionManager.js";
import { readSessionEvents } from "../src/session/events.js";
import { SessionRecorder } from "../src/session/recorder.js";
import { ensureAgentDirs } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { parseMcpMemories, pickMemorySearchTool, searchMcpMemory, type McpMemoryHost } from "../src/extensions/mcpMemory.js";
import { testModel } from "./helpers/model.js";

function memoryEntry(id: string, content: string, extra: Partial<MemoryEntry> = {}): MemoryEntry {
  return { id, content, source: "auto", tags: [], importance: 0.5, durability: "permanent", accessCount: 0, revision: 1,
    createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z", ...extra };
}

/** 按收到的内容回答的模型；answer 返回错误时请求失败。 */
function answering(modelId: string, answer: (prompt: string, system: string) => string | Error): AgentModel {
  return testModel({
    provider: "test", modelId,
    async stream(context) {
      const prompt = context.messages.map((message) => typeof message.content === "string" ? message.content : "").join("\n");
      const text = answer(prompt, context.systemPrompt ?? "");
      if (text instanceof Error) throw text;
      return (async function* () {
        yield { type: "text-delta" as const, text };
        yield { type: "finish" as const, reason: "stop" as const };
      })();
    }
  });
}

async function withRoot(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-memory-alma-"));
  const previous = process.env[BINY_AGENT_DIR_ENV];
  process.env[BINY_AGENT_DIR_ENV] = root;
  try { await run(root); }
  finally {
    if (previous === undefined) delete process.env[BINY_AGENT_DIR_ENV];
    else process.env[BINY_AGENT_DIR_ENV] = previous;
    await rm(root, { recursive: true, force: true });
  }
}

const turn = { sessionId: "session", turnId: "turn", runId: "run" };
const said = (text: string): AgentMessage[] => [{ role: "user", content: text }, { role: "assistant", content: [{ type: "text", text: "OK" }] }];

test("memories are found by their words, in Chinese and English", () => {
  const entries = [
    memoryEntry("coffee", "用户喜欢喝手冲咖啡"), memoryEntry("trip", "用户计划明年去冰岛旅行"),
    memoryEntry("deploy", "User deploys services with containers"), memoryEntry("editor", "User prefers a dark editor theme")
  ];
  const found = (query: string) => rankByWords(query, entries).map(({ entry }) => entry.id);
  assert.deepEqual(found("推荐一款咖啡豆"), ["coffee"]);
  assert.deepEqual(found("How do I deploy a container?"), ["deploy"], "a plural finds its singular");
  assert.deepEqual(found("用户怎么样了"), [], "words that open every memory do not count");
  assert.deepEqual(found("去吃饭"), [], "one character in common is chance");
  assert.deepEqual(found(""), []);
});

test("recall falls back to the user's own words when nothing can embed", async () => {
  const entries = [memoryEntry("coffee", "用户喜欢喝手冲咖啡"), memoryEntry("hidden", "屏幕上看过咖啡机", { activitySource: "activity-recorder" })];
  const used: string[][] = [];
  let rewrites = 0;
  const retriever = new SemanticMemoryRetriever({
    localMemory: { listMemoryEntries: async () => ({ entries, total: 2, storeRevision: 1 }), recordRecallUsage: async (ids) => { used.push(ids); } },
    getEmbeddingRuntime: async () => undefined, getReadOnlyVectorIndex: () => undefined, getThreshold: () => 0.99,
    rewriteQuery: async (query) => { rewrites += 1; return query; }
  });
  const result = await retriever.retrieve("咖啡怎么冲", [], { limit: 5, automatic: true, allowEntry: (entry) => !entry.activitySource });
  assert.deepEqual(result.matches.map(({ entry }) => entry.id), ["coffee"]);
  assert.equal(result.report.degraded, "no_vector_index");
  assert.deepEqual(used, [["coffee"]]);
  assert.equal(rewrites, 0);
});

test("extraction stores, deduplicates and forgets without an embedding model", async () => {
  await withRoot(async (root) => {
    let operations: unknown[] = [{ operation: "add", content: "用户喜欢喝手冲咖啡", durability: "permanent" }];
    const prompts: string[] = [];
    const model = answering("tool", (prompt) => {
      prompts.push(prompt);
      if (prompt.startsWith("Extract memories")) return JSON.stringify(operations);
      return prompt.includes("New memory to add") ? JSON.stringify({ isDuplicate: true, duplicateOf: 1 }) : "[1]";
    });
    const memory = new LocalMemory(root, () => model);
    try {
      const first = await memory.summarizeAndStoreMemories(said("我喜欢喝手冲咖啡"), turn);
      assert.equal(first.created.length, 1);
      const again = await memory.summarizeAndStoreMemories(said("我喜欢喝手冲咖啡"), turn);
      assert.equal(again.created.length, 0);
      assert.ok(prompts.some((prompt) => prompt.includes("New memory to add") && prompt.includes("1. [permanent] 用户喜欢喝手冲咖啡")));
      operations = [{ operation: "delete", content: "喜欢喝咖啡" }];
      const forgotten = await memory.summarizeAndStoreMemories(said("别记我喝咖啡的事"), turn);
      assert.deepEqual(forgotten.deleted.map(({ id }) => id), [first.created[0]!.id]);
    } finally { memory.close(); }
  });
});

test("the chat model stands in when the memory model fails, and memories follow the user's language", async () => {
  await withRoot(async (root) => {
    const systems: string[] = [];
    const broken = answering("broken", () => new Error("model not available"));
    const chat = answering("chat", (prompt, system) => {
      if (!prompt.startsWith("Extract memories")) return "[]";
      systems.push(system);
      return JSON.stringify([{ operation: "add", content: "用户在学法语", durability: "permanent" }]);
    });
    const memory = new LocalMemory(root, () => broken);
    const outcomes: unknown[] = [];
    const onModelOutcome = async (failure?: { model: string; stoodIn?: string }) => { outcomes.push(failure && [failure.model, failure.stoodIn]); };
    try {
      const stoodIn = await memory.summarizeAndStoreMemories(said("我最近在学法语"), { ...turn, fallbackModel: () => chat, onModelOutcome });
      assert.equal(stoodIn.failed, undefined);
      assert.equal(stoodIn.created.length, 1);
      assert.match(systems[0]!, /The user writes in Chinese\. Write every memory's "content" in Chinese/u);
      // 看不出语言的一轮沿用已有记忆的语言。
      await memory.summarizeAndStoreMemories([{ role: "user", content: "ok" }, { role: "assistant", content: [{ type: "text", text: "👍" }] }],
        { ...turn, fallbackModel: () => chat, onModelOutcome });
      assert.match(systems[1]!, /The user writes in Chinese/u);
      const nobody = await memory.summarizeAndStoreMemories(said("I live by the sea"), { ...turn, fallbackModel: () => broken, onModelOutcome });
      assert.equal(nobody.failed, true);
      assert.deepEqual(outcomes, [["broken", "chat"], ["broken", "chat"], ["broken", undefined]]);
    } finally { memory.close(); }
  });
});

test("an extraction failure is told once a streak, at once for a refusal", async () => {
  await withRoot(async (agentDir) => {
    const refusal = new APICallError({ message: "No access at https://api.example.test/v1?key=abc123", url: "https://api.example.test/v1", requestBodyValues: {}, statusCode: 403, isRetryable: false });
    const failure = { chosen: "mini", model: "demo-mini", error: refusal, stoodIn: "demo-large" };
    const told = await noteMemoryExtractionFailure(failure, { agentDir });
    assert.equal(told?.error, "403 No access at https://api.example.test/v1");
    assert.equal(await noteMemoryExtractionFailure(failure, { agentDir }), undefined);
    assert.equal((await memoryExtractionFailure("mini", agentDir))?.inARow, 2);
    assert.equal(await memoryExtractionFailure("another", agentDir), undefined, "not shown once another model is chosen");
    assert.doesNotMatch(await readFile(path.join(agentDir, "memory-extraction-health.json"), "utf8"), /abc123/u);
    await noteMemoryExtractionSuccess(agentDir);
    assert.equal(await memoryExtractionFailure("mini", agentDir), undefined);
    const passing = { chosen: "mini", model: "demo-mini", error: new Error("timed out") };
    const notices = [];
    for (let index = 0; index < 4; index += 1) notices.push(await noteMemoryExtractionFailure(passing, { agentDir }));
    assert.deepEqual(notices.map((notice) => notice?.inARow), [undefined, undefined, 3, undefined]);
  });
});

test("a rewrite model that keeps overrunning the budget rests for half an hour", async (t) => {
  let rewrites = 0;
  let slow = true;
  const embedded: string[] = [];
  const entries = [memoryEntry("one", "User plays the piano")];
  const options: SemanticMemoryRetrieverOptions = {
    localMemory: { listMemoryEntries: async () => ({ entries, total: 1, storeRevision: 1 }), recordRecallUsage: async () => undefined },
    getThreshold: () => 0, rewriteModelKey: () => "slow-model",
    getEmbeddingRuntime: async () => ({
      descriptor: { ref: { kind: "auto" }, fingerprint: "fixture", displayName: "fixture", dimensions: 1, source: "local", recommendedThreshold: 0.8 },
      fingerprint: "fixture",
      embed: async ({ texts }) => { embedded.push(...texts); return { embeddings: [new Float32Array([1])], dimensions: 1, fingerprint: "fixture", model: { kind: "auto" } }; }
    }),
    getReadOnlyVectorIndex: () => ({
      status: () => ({ active: { modelFingerprint: "fixture", dimensions: 1, vectorCount: 1, createdAt: "now", completedAt: "now" } }), search: () => []
    }),
    rewriteQuery: async () => {
      rewrites += 1;
      return slow ? await new Promise<string>(() => undefined) : "piano";
    }
  };
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-26T00:00:00Z") });
  const ask = async () => { await new SemanticMemoryRetriever(options).retrieve("music", [], { limit: 1, automatic: true }); };
  const keepAlive = setInterval(() => undefined, 100);
  try {
    for (let index = 0; index < 4; index += 1) await ask();
    assert.equal(rewrites, 3, "the fourth turn does not wait for the model");
    assert.deepEqual(embedded, ["music", "music", "music", "music"]);
    t.mock.timers.tick(30 * 60_000);
    slow = false;
    await ask();
    await ask();
    assert.equal(rewrites, 5);
    assert.deepEqual(embedded.slice(4), ["piano", "piano"]);
  } finally { clearInterval(keepAlive); }
});

test("clearing one origin keeps the other, archive included", async () => {
  await withRoot(async (root) => {
    const storage = new MemoryStorage(root);
    try {
      const own = (await storage.writeEntry({ content: "User keeps bees." })).entry!;
      const seen = (await storage.writeEntry({ content: "User read about bridges.", source: "auto", activitySource: "activity-recorder" })).entry!;
      const archived = (await storage.writeEntry({ content: "User read about tunnels.", source: "auto", activitySource: "activity-recorder" })).entry!;
      await storage.archiveEntry(archived.id, true);
      assert.deepEqual((await storage.clearAll({ origin: "activity" })).deletedIds.sort(), [seen.id, archived.id].sort());
      assert.deepEqual((await storage.listEntries({ includeArchived: true })).entries.map(({ id }) => id), [own.id]);
      assert.equal((await storage.clearAll({ origin: "other" })).deletedEntries, 1);
    } finally { storage.close(); }
  });
});

test("the nightly run leaves a restored memory alone", async () => {
  await withRoot(async (root) => {
    const storage = new MemoryStorage(root);
    try {
      const past = new Date("2026-01-01T00:00:00Z");
      const write = async (content: string) => (await storage.writeEntry({ content, durability: "temporary", expiresAt: "2026-02-01T00:00:00.000Z" }, { now: past })).entry!;
      const kept = await write("User is preparing a talk.");
      const expired = await write("User is packing for a trip.");
      const archive = (await storage.archiveEntry(kept.id, true, { now: past })).entry!;
      const restored = (await storage.archiveEntry(archive.id, false)).entry!;
      const maintenance = new MemoryMaintenance(storage, () => answering("sleep", () => "{}"));
      await maintenance.runMemoryMaintenance({}, { findSimilarPairs: async () => ({ examined: 0, pairs: [] }) });
      assert.ok(await storage.getEntry(restored.id, { activeOnly: true }));
      assert.equal(await storage.getEntry(expired.id, { activeOnly: true }), undefined);
    } finally { storage.close(); }
  });
});

test("an MCP server is searched with its own tool and arguments", async () => {
  const calls: Array<Record<string, unknown>> = [];
  const host = (answer: (args: Record<string, unknown>) => unknown, properties: Record<string, unknown> = {}): McpMemoryHost => ({
    serverTools: (name) => name === "notes" ? [{ name: "add_memory", inputSchema: {} }, { name: "search_memories", inputSchema: { properties } }] : undefined,
    callServerTool: async (_server, tool, args) => {
      assert.equal(tool, "search_memories");
      calls.push(args);
      return answer(args);
    }
  });
  const ask = { server: "notes", query: "tea", limit: 2, projectFolder: "/work/demo" };
  const rows = { structuredContent: { results: [{ text: "Likes green tea" }, "Drinks it at four", { memory: "Owns a teapot" }, { id: 3 }] } };
  assert.deepEqual(await searchMcpMemory(host(() => rows, { q: {}, top_k: {}, cwd: {} }), ask), ["Likes green tea", "Drinks it at four"]);
  assert.deepEqual(calls.pop(), { q: "tea", top_k: 2, cwd: "/work/demo" });

  // 不接受文件夹的服务器再问一次；叫 project 但没说是文件夹的参数不填。
  await searchMcpMemory(host((args) => "cwd" in args ? { isError: true, content: [{ type: "text", text: "Unknown folder" }] } : rows, { cwd: {} }), ask);
  assert.deepEqual(calls.splice(0), [{ query: "tea", cwd: "/work/demo" }, { query: "tea" }]);
  await searchMcpMemory(host(() => rows, { project: { description: "Project name" } }), ask);
  assert.deepEqual(calls.splice(0), [{ query: "tea" }]);

  await assert.rejects(searchMcpMemory(host(() => new Promise(() => undefined), { cwd: {} }), { ...ask, timeoutMs: 20 }), /did not answer/u);
  assert.equal(calls.splice(0).length, 1, "a server that is too slow is not asked twice");
  await assert.rejects(searchMcpMemory(host(() => rows), { ...ask, server: "missing" }), /not connected/u);
});

test("MCP answers are read as rows, JSON text or plain text", () => {
  const text = (value: string) => ({ content: [{ type: "text", text: value }] });
  assert.deepEqual(parseMcpMemories(text('[{"content":"One"},{"value":"Two"}]')), ["One", "Two"]);
  assert.deepEqual(parseMcpMemories(text("Likes tea\nand coffee")), ["Likes tea\nand coffee"]);
  assert.deepEqual(parseMcpMemories(text("")), []);
  assert.throws(() => parseMcpMemories({ ...text("No access"), isError: true }), /No access/u);
  assert.equal(pickMemorySearchTool([{ name: "recall" }, { name: "memory_search" }])?.name, "memory_search");
  assert.equal(pickMemorySearchTool([{ name: "file_search" }]), undefined);
});

test("a chosen MCP server answers recall, with local screen activity beside it", async () => {
  const entries = [memoryEntry("own", "User grows tea"), memoryEntry("seen", "User read about tea houses", { activitySource: "activity-recorder" })];
  let failing = false;
  const retriever = new SemanticMemoryRetriever({
    localMemory: { listMemoryEntries: async () => ({ entries, total: 2, storeRevision: 1 }), recordRecallUsage: async () => undefined },
    getEmbeddingRuntime: async () => undefined, getReadOnlyVectorIndex: () => undefined, getThreshold: () => 0,
    memoryServer: () => ({ name: "notes", search: async () => { if (failing) throw new Error("offline"); return ["Likes green tea"]; } })
  });
  const recalled = await retriever.retrieve("tea", [], { limit: 4, automatic: true });
  assert.deepEqual(recalled.matches.map(({ excerpt, server }) => [excerpt, server]), [["Likes green tea", "notes"], ["User read about tea houses", undefined]]);
  const context = formatMemoryMatches(recalled.matches);
  assert.match(context, /memories from notes, the memory the user chose/u);
  assert.match(context, /User read about tea houses \(from screen activity\)/u);
  assert.deepEqual((await retriever.retrieve("tea", [], { limit: 4 })).matches.map(({ entry }) => entry.id).sort(), ["own", "seen"], "explicit search stays local");
  failing = true;
  const without = await retriever.retrieve("tea", [], { limit: 4, automatic: true });
  assert.equal(without.report.degraded, "memory_server_failed");
  assert.deepEqual(without.matches.map(({ entry }) => entry.id), ["seen"]);
});

async function session(root: string, options: { model: AgentModel; source: "builtin" | "mcp"; memoryServers?: McpMemoryHost; failing?: (model: string) => void }) {
  const workspaceRoot = path.join(root, "workspace");
  await mkdir(workspaceRoot, { recursive: true });
  await ensureAgentDirs(workspaceRoot);
  const config = structuredClone(defaultConfig);
  config.activity.enabled = false;
  config.chat.skillExtraction.enabled = false;
  config.models = { [config.defaultModel]: config.models[config.defaultModel]! };
  config.providers.deepseek = { ...config.providers.deepseek!, apiKey: undefined, apiKeyEnv: "BINY_MEMORY_ALMA_UNCONFIGURED_KEY" };
  Object.assign(config.context.memory, { enabled: true, useMemories: options.source === "mcp", generateMemories: true, source: options.source, mcpServer: "notes" });
  const recorder = new SessionRecorder(workspaceRoot, `memory-${options.source}`);
  const agent = new AgentSession({
    workspaceRoot, config, model: options.model, recorder, toolRegistry: new ToolRegistry(),
    permissionManager: new PermissionManager({ ...config.permission, source: "test" }), memoryServers: options.memoryServers,
    onMemoryExtractionFailing: (_session, failure) => options.failing?.(failure.model)
  });
  await agent.initialize();
  const ask = async (input: string) => {
    assert.equal((await agent.runTask(input, { emotionAnalysis: false })).status, "completed");
    await Promise.allSettled([...(agent as unknown as { pendingMemoryTasks: ReadonlySet<Promise<unknown>> }).pendingMemoryTasks]);
    await recorder.flush();
    return (await readSessionEvents(recorder.filePath)).some((event) => event.type === "message_metadata" && event.metadata?.memoryExtracted === true);
  };
  return { agent, ask };
}

test("a session with an MCP memory source recalls from it and extracts nothing", async () => {
  await withRoot(async (root) => {
    const prompts: string[] = [];
    const { agent, ask } = await session(root, {
      source: "mcp", model: answering("chat", (prompt) => { prompts.push(prompt); return "Hello."; }),
      memoryServers: {
        serverTools: () => [{ name: "memory_search", inputSchema: { properties: { query: {} } } }],
        callServerTool: async (_server, _tool, args) => ({ content: [{ type: "text", text: `Remembered for: ${String(args.query)}` }] })
      }
    });
    try {
      assert.equal(await ask("What tea do I like?"), true);
      assert.ok(prompts.some((prompt) => prompt.includes("memories from notes") && prompt.includes("Remembered for: What tea do I like?")));
      assert.equal(prompts.some((prompt) => prompt.startsWith("Extract memories")), false);
    } finally { await agent.close(); }
  });
});

test("a turn nobody could extract is not marked as extracted", async () => {
  await withRoot(async (root) => {
    let refuse = true;
    const refusal = new APICallError({ message: "Forbidden", url: "https://api.example.test", requestBodyValues: {}, statusCode: 403, isRetryable: false });
    const told: string[] = [];
    const { agent, ask } = await session(root, {
      source: "builtin", failing: (model) => { told.push(model); },
      model: answering("chat", (prompt) => prompt.startsWith("Extract memories") ? refuse ? refusal : '["NO_MEMORY"]' : "Hello.")
    });
    try {
      assert.equal(await ask("I play the cello."), false);
      assert.equal(await ask("I also paint."), false);
      assert.deepEqual(told, ["chat"], "told once");
      refuse = false;
      assert.equal(await ask("And I cook."), true);
    } finally { await agent.close(); }
  });
});
