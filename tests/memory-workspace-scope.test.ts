import { removeTestRoot } from "./helpers/memoryOwnerCleanup.js";
import { testModel } from "./helpers/model.js";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ContextMemory } from "../src/agent/context/ContextMemory.js";
import { LocalMemory } from "../src/agent/context/LocalMemory.js";
import { MemoryMaintenance } from "../src/agent/context/MemoryMaintenance.js";
import { MemoryStorage } from "../src/agent/context/memoryStorage.js";
import type { MemoryEntry, MemoryMatch, MemorySimilarSearchOptions } from "../src/agent/context/memoryTypes.js";
import { SemanticMemoryRetriever } from "../src/agent/context/SemanticMemoryRetriever.js";
import type { WorkspaceContext } from "../src/agent/context/WorkspaceContext.js";
import type { AgentMessage, AgentModel } from "../src/agent/core/types.js";
import { BINY_AGENT_DIR_ENV } from "../src/config/paths.js";
import { defaultConfig } from "../src/config/schema.js";
import { AgentMemoryClient } from "../src/runtime/memory/client.js";
import { AgentMemoryOwner } from "../src/runtime/memory/owner.js";
import { canonicalMemoryRoot, serveMemoryOwner } from "../src/runtime/memory/transport.js";

const conversation: AgentMessage[] = [
  { role: "user", content: "For this repository we build with pnpm." },
  { role: "assistant", content: "Noted, pnpm it is." }
];

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-memory-workspace-scope-"));
  const previous = process.env[BINY_AGENT_DIR_ENV];
  process.env[BINY_AGENT_DIR_ENV] = root;
  const prompts: string[] = [];
  const searches: MemorySimilarSearchOptions[] = [];
  const candidates: MemoryEntry[] = [];
  const responses = { extraction: '["NO_MEMORY"]', duplicate: JSON.stringify({ isDuplicate: false }), cleanup: "[]" };
  const model: AgentModel = testModel({
    provider: "test", modelId: "memory-workspace-scope",
    async stream(context) {
      const prompt = context.messages.map((message) => typeof message.content === "string" ? message.content : "").join("\n");
      prompts.push(prompt);
      const text = prompt.startsWith("Extract memories from this conversation:") ? responses.extraction
        : prompt.includes("New memory to add:") ? responses.duplicate : responses.cleanup;
      return (async function* () {
        yield { type: "text-delta" as const, text };
        yield { type: "finish" as const, reason: "stop" as const };
      })();
    }
  });
  const memory = new LocalMemory(root, () => model, undefined, 3, undefined, undefined, undefined,
    async (_query, options) => { searches.push(options); return [...candidates]; });
  return {
    root, memory, prompts, searches, candidates, responses,
    async close() {
      memory.close();
      if (previous === undefined) delete process.env[BINY_AGENT_DIR_ENV];
      else process.env[BINY_AGENT_DIR_ENV] = previous;
      await rm(root, { recursive: true, force: true });
    }
  };
}

test("automatic extraction files the fact under its workspace and never touches another workspace's facts", async () => {
  const f = await fixture();
  try {
    const own = (await f.memory.writeEntry({ content: "Workspace A runs a nightly build.", durability: "temporary", workspaceId: "workspace-a" })).entry!;
    const other = (await f.memory.writeEntry({ content: "Workspace B runs a nightly build.", durability: "temporary", workspaceId: "workspace-b" })).entry!;
    const shared = (await f.memory.writeEntry({ content: "Nightly builds start at midnight.", durability: "temporary" })).entry!;
    f.candidates.push(own, other, shared);
    f.responses.extraction = JSON.stringify([{ operation: "add", content: "The repository builds with pnpm.", durability: "permanent" }]);
    f.responses.cleanup = JSON.stringify([own.id, other.id, shared.id]);
    const result = await f.memory.summarizeAndStoreMemories(conversation, {
      sessionId: "scope-session", turnId: "scope-turn", runId: "scope-run", workspaceId: "workspace-a"
    });
    assert.ok(f.searches.length >= 2, "both the duplicate check and temporary cleanup search");
    assert.deepEqual([...new Set(f.searches.map((options) => options.workspaceId))], ["workspace-a"]);
    assert.equal(result.created.length, 1);
    assert.equal((await f.memory.getEntry(result.created[0]!.id))?.workspaceId, "workspace-a");
    assert.deepEqual(result.deleted.map((entry) => entry.id).sort(), [own.id, shared.id].sort());
    assert.equal((await f.memory.getEntry(other.id, { activeOnly: true }))?.id, other.id, "another workspace's fact survives cleanup");
  } finally { await f.close(); }
});

test("a global automatic fact is only deduplicated against global facts", async () => {
  const f = await fixture();
  try {
    const scoped = (await f.memory.writeEntry({ content: "Status updates should be short.", workspaceId: "workspace-a" })).entry!;
    f.candidates.push(scoped);
    f.responses.duplicate = JSON.stringify({ isDuplicate: true, duplicateOf: 1 });
    const result = await f.memory.writeAutoEntry({ content: "Status updates should be short.", source: "auto" });
    assert.deepEqual(f.searches.map((options) => options.workspaceId), [null]);
    assert.equal(f.prompts.some((prompt) => prompt.includes("New memory to add:")), false, "a workspace-only fact cannot cover a global one");
    assert.equal(result.written, true);
    assert.equal(result.entry?.workspaceId, undefined);
  } finally { await f.close(); }
});

test("the workspace scope survives update, archive and restore", async () => {
  const f = await fixture();
  try {
    const written = (await f.memory.writeEntry({ content: "Use the staging database for demos.", workspaceId: "workspace-a" })).entry!;
    const updated = (await f.memory.updateEntry(written.id, { content: "Use the staging database for all demos." })).entry!;
    assert.equal(updated.workspaceId, "workspace-a");
    const archived = (await f.memory.archiveEntry(updated.id, true)).entry!;
    assert.equal(archived.workspaceId, "workspace-a");
    const restored = (await f.memory.archiveEntry(archived.id, false)).entry!;
    assert.equal(restored.workspaceId, "workspace-a");
  } finally { await f.close(); }
});

test("automatic recall ranks this project's facts first, keeps another project's and labels both", async () => {
  const entries = [fact("other", "OTHER_WORKSPACE_FACT", "workspace-b"), fact("global", "GLOBAL_FACT"), fact("own", "OWN_WORKSPACE_FACT", "workspace-a")].map(({ entry }) => entry);
  const similarity: Record<string, number> = { other: 0.95, global: 0.88, own: 0.85 };
  const retriever = new SemanticMemoryRetriever({
    localMemory: { listMemoryEntries: async () => ({ entries, total: 3, storeRevision: 1 }), recordRecallUsage: async () => undefined },
    projectId: "workspace-a",
    getThreshold: () => 0.8,
    getEmbeddingRuntime: async () => ({
      descriptor: { ref: { kind: "auto" }, fingerprint: "fixture", displayName: "fixture", dimensions: 1, source: "local", recommendedThreshold: 0.8 },
      fingerprint: "fixture",
      embed: async () => ({ embeddings: [new Float32Array([1])], dimensions: 1, fingerprint: "fixture", model: { kind: "auto" } })
    }),
    getReadOnlyVectorIndex: () => ({
      status: () => ({ active: { modelFingerprint: "fixture", dimensions: 1, vectorCount: 3, createdAt: "now", completedAt: "now" } }),
      search: (_query, { limit }) => entries.map(({ id }) => ({ entryId: id, similarity: similarity[id]! })).slice(0, limit)
    })
  });
  const recalled = await retriever.retrieve("question", [], { limit: 3, automatic: true });
  assert.deepEqual(recalled.matches.map(({ entry, score, project }) => [entry.id, score, project]),
    [["own", 0.85, "same"], ["global", 0.88, undefined], ["other", 0.95, "other"]]);
  assert.deepEqual((await retriever.retrieve("question", [], { limit: 1, automatic: true })).matches.map(({ entry }) => entry.id), ["own"],
    "a closer fact of another project must not crowd out this project's");
  assert.deepEqual((await retriever.retrieve("question", [], { limit: 3 })).matches.map(({ entry }) => entry.id), ["other", "global", "own"],
    "explicit search ignores the project");
  const context = new ContextMemory(
    () => testModel({ provider: "test", modelId: "recall", stream: async () => { throw new Error("Recall must not request a model."); } }),
    syntheticWorkspace(), { recallLimit: 3 } as LocalMemory, 200_000, 32_768,
    undefined, undefined, { enabled: false }, undefined, undefined, retriever
  );
  const request = JSON.stringify((await context.prepareTurn("What should I remember here?", "system")).messages);
  assert.match(request, /OWN_WORKSPACE_FACT \(this project\)/u);
  assert.match(request, /OTHER_WORKSPACE_FACT \(from another project\)/u);
  assert.match(request, /never apply it to this project/u);
  assert.doesNotMatch(request, /GLOBAL_FACT \(/u);
});

test("forgetting reaches facts remembered in another project", async () => {
  const f = await fixture();
  try {
    const other = (await f.memory.writeEntry({ content: "The user lives in Lisbon.", workspaceId: "workspace-b" })).entry!;
    f.candidates.push(other);
    f.responses.extraction = JSON.stringify([{ operation: "delete", content: "Where the user lives" }]);
    f.responses.cleanup = "[1]";
    const result = await f.memory.summarizeAndStoreMemories(conversation, {
      sessionId: "forget-session", turnId: "forget-turn", runId: "forget-run", workspaceId: "workspace-a"
    });
    assert.deepEqual(result.deleted.map(({ id }) => id), [other.id]);
  } finally { await f.close(); }
});

test("Sleep never merges facts from different workspaces", async () => {
  const f = await fixture();
  const storage = new MemoryStorage(f.root);
  try {
    const sameA = (await f.memory.writeEntry({ content: "Deploys go through the release branch.", workspaceId: "workspace-a" })).entry!;
    const sameB = (await f.memory.writeEntry({ content: "Deploys go through the release branch.", workspaceId: "workspace-b" })).entry!;
    const nearA = (await f.memory.writeEntry({ content: "Tests run with vitest.", workspaceId: "workspace-a" })).entry!;
    const nearB = (await f.memory.writeEntry({ content: "Tests run with vitest here.", workspaceId: "workspace-b" })).entry!;
    const maintenance = new MemoryMaintenance(storage, () => testModel({ provider: "test", modelId: "sleep", stream: async () => {
      throw new Error("Cross-workspace facts must not reach a merge decision.");
    } }));
    await maintenance.runMemoryMaintenance({}, {
      findSimilarPairs: async () => ({ examined: 4, pairs: [{ leftId: nearA.id, rightId: nearB.id, similarity: 0.99 }] })
    });
    for (const entry of [sameA, sameB, nearA, nearB]) {
      assert.equal((await f.memory.getEntry(entry.id, { activeOnly: true }))?.id, entry.id, `${entry.workspaceId} keeps "${entry.content}"`);
    }
    const duplicate = (await f.memory.writeEntry({ content: "Deploys go through the release branch.", workspaceId: "workspace-a" })).entry!;
    await maintenance.runMemoryMaintenance({}, { findSimilarPairs: async () => ({ examined: 0, pairs: [] }) });
    const remaining = await Promise.all([sameA, duplicate].map(async (entry) => await f.memory.getEntry(entry.id, { activeOnly: true })));
    assert.equal(remaining.filter(Boolean).length, 1);
    assert.equal((await f.memory.getEntry(sameB.id, { activeOnly: true }))?.id, sameB.id);
  } finally { storage.close(); await f.close(); }
});

function fact(id: string, content: string, workspaceId?: string): MemoryMatch {
  const entry: MemoryEntry = {
    id, content, source: "auto", tags: [], importance: 0.5, durability: "permanent", workspaceId,
    createdAt: "2026-11-01T00:00:00.000Z", updatedAt: "2026-11-01T00:00:00.000Z", revision: 1, accessCount: 0
  };
  return { entry, excerpt: content, path: `memory://${id}`, score: 0.9 };
}

function syntheticWorkspace(): WorkspaceContext {
  const workspace: Pick<WorkspaceContext, "initialize" | "prepareTurn" | "status"> = {
    initialize: async () => undefined,
    prepareTurn: async () => ({
      instructions: [], explicitPaths: [], recentActivity: { paths: [], summaries: [] }, repoMapCandidates: [],
      snapshot: { refreshedAt: "2026-11-01T00:00:00.000Z", revision: 1,
        context: { cwd: "/synthetic", packageManager: "unknown", srcTree: [], gitStatus: "" } }
    }),
    status: () => ({
      loadedInstructions: [], instructionBytes: 0, snapshotDirty: false, repoMapDirty: false,
      repoMapEntries: 0, activePaths: [], recentActivity: { paths: [], summaries: [] }
    })
  };
  return workspace as WorkspaceContext;
}

test("the memory owner applies the workspace scope before ranking similar facts", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-memory-owner-scope-"));
  const agentDir = path.join(root, "agent");
  const previous = process.env[BINY_AGENT_DIR_ENV];
  process.env[BINY_AGENT_DIR_ENV] = agentDir;
  const embeddings = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += String(chunk);
    const payload = JSON.parse(body) as { input: string[] };
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ data: payload.input.map((_, index) => ({ index, embedding: [1, 0] })) }));
  });
  await new Promise<void>((resolve) => embeddings.listen(0, "127.0.0.1", resolve));
  try {
    const address = embeddings.address();
    assert.ok(address && typeof address !== "string");
    const config = {
      ...defaultConfig,
      context: { ...defaultConfig.context, memory: { ...defaultConfig.context.memory, embeddingModel: { kind: "auto" as const } } },
      providers: { embed: {
        type: "openai-compatible" as const, baseUrl: `http://127.0.0.1:${address.port}/v1`, requiresApiKey: false,
        embeddingModels: [{ id: "text-embedding-3-small", displayName: "Test embedding", dimensions: 2 }]
      } }
    };
    const canonical = await canonicalMemoryRoot(agentDir);
    const owner = new AgentMemoryOwner(canonical, { load: async () => config, save: async () => { throw new Error("Unexpected save"); } });
    const served = await serveMemoryOwner(canonical, canonical, owner);
    const client = new AgentMemoryClient(canonical, canonical);
    const storage = new MemoryStorage(root, { agentDir });
    try {
      const global = (await storage.writeEntry({ content: "Shared fact." })).entry!;
      const own = (await storage.writeEntry({ content: "Workspace A fact.", workspaceId: "workspace-a" })).entry!;
      const other = (await storage.writeEntry({ content: "Workspace B fact.", workspaceId: "workspace-b" })).entry!;
      for (const entry of [global, own, other]) await client.indexEntry(entry);
      const ids = async (workspaceId: string | null | undefined) =>
        (await client.findSimilarInScope("fact", { limit: 10, minimumSimilarity: 0, workspaceId }))?.map((entry) => entry.id).sort();
      assert.deepEqual(await ids("workspace-a"), [global.id, own.id].sort());
      assert.deepEqual(await ids(null), [global.id]);
      assert.deepEqual(await ids(undefined), [global.id, own.id, other.id].sort());
    } finally { storage.close(); await served.close(); }
  } finally {
    await new Promise<void>((resolve, reject) => embeddings.close((error) => error ? reject(error) : resolve()));
    if (previous === undefined) delete process.env[BINY_AGENT_DIR_ENV];
    else process.env[BINY_AGENT_DIR_ENV] = previous;
    await removeTestRoot(root, { recursive: true, force: true });
  }
});
