import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { LocalMemory } from "../src/agent/context/LocalMemory.js";
import { MemoryMaintenance } from "../src/agent/context/MemoryMaintenance.js";
import { MemoryStorage } from "../src/agent/context/memoryStorage.js";
import type { MemoryEntryInput, MemorySimilarityPair } from "../src/agent/context/memoryTypes.js";
import type { AgentModel } from "../src/agent/core/types.js";
import { BINY_AGENT_DIR_ENV } from "../src/config/paths.js";
import { removeTestRoot as rm } from "./helpers/memoryOwnerCleanup.js";
import { testModel } from "./helpers/model.js";

/** 写入 inputs，按 similar 给出的下标与相似度运行一次整理，返回模型收到的每批条目下标、提示词和归档条目下标。 */
async function sleep(inputs: MemoryEntryInput[], similar: Array<[number, number, number]>): Promise<{ batches: number[][]; prompts: string[]; archived: number[] }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-sleep-clusters-"));
  const previous = process.env[BINY_AGENT_DIR_ENV];
  process.env[BINY_AGENT_DIR_ENV] = root;
  const prompts: string[] = [];
  const model: AgentModel = testModel({
    provider: "test", modelId: "sleep-clusters",
    async stream(context) {
      prompts.push(JSON.stringify(context.messages));
      return (async function* () {
        yield { type: "text-delta" as const, text: '{"delete":[],"synthesize":[]}' };
        yield { type: "finish" as const, reason: "stop" as const };
      })();
    }
  });
  const memory = new LocalMemory(root, () => model);
  const storage = new MemoryStorage(root);
  const maintenance = new MemoryMaintenance(storage, () => model);
  try {
    const ids: string[] = [];
    for (const input of inputs) ids.push((await memory.writeEntry(input)).entry!.id);
    const pairs: MemorySimilarityPair[] = similar.map(([left, right, similarity]) => ({ leftId: ids[left]!, rightId: ids[right]!, similarity }));
    const index = { findSimilarPairs: async () => ({ examined: ids.length, pairs }) };
    const preview = await maintenance.previewMaintenance({}, index);
    const previewPrompts = prompts.splice(0);
    await maintenance.runMemoryMaintenance({}, index);
    assert.deepEqual(prompts, previewPrompts, "预览与正式整理交给模型的内容一致");
    const archived = (await memory.listArchivedEntries()).entries.map((entry) => ids.indexOf(entry.originalId ?? entry.id));
    assert.deepEqual(preview.archiveProposed?.map((entry) => ids.indexOf(entry.id)), archived);
    return { batches: prompts.map((prompt) => ids.flatMap((id, position) => prompt.includes(id) ? [position] : [])), prompts, archived };
  } finally {
    storage.close();
    memory.close();
    if (previous === undefined) delete process.env[BINY_AGENT_DIR_ENV];
    else process.env[BINY_AGENT_DIR_ENV] = previous;
    await rm(root, { recursive: true, force: true });
  }
}

test("近似重复按两两关系归档，同簇其余条目继续交给模型，且使用记忆本身的语言", async () => {
  const result = await sleep([
    { content: "用户住在上海浦东新区", importance: 0.9 },
    { content: "用户喜欢喝不加糖的黑咖啡", importance: 0.5 },
    { content: "用户喜欢喝不加糖的黑咖啡。", importance: 0.1 }
  ], [[0, 1, 0.8], [1, 2, 0.98]]);
  assert.deepEqual(result.archived, [2]);
  assert.deepEqual(result.batches, [[0, 1]]);
  assert.match(result.prompts[0]!, /LANGUAGE: The user's memories are written in Chinese/u);
});

test("超过 50 条的聚类拆成小组交给模型，不整簇跳过", async () => {
  const inputs = Array.from({ length: 60 }, (_, index) => ({ content: `Project convention number ${String(index)} is documented.` }));
  const similar = inputs.slice(1).map((_, index): [number, number, number] => [index, index + 1, index === 29 ? 0.76 : 0.97]);
  const result = await sleep(inputs, similar);
  assert.deepEqual(result.archived, [], "超大聚类里的近似重复也由模型判断");
  assert.deepEqual(result.batches.map((batch) => batch.length), [20, 10, 20, 10]);
  assert.equal(new Set(result.batches.flat()).size, 60);
  assert.ok(result.batches.every((batch) => batch.every((index) => index < 30) || batch.every((index) => index >= 30)));
  assert.doesNotMatch(result.prompts[0]!, /LANGUAGE:/u);
});

test("屏幕活动得来的记忆不与对话记忆合并", async () => {
  const result = await sleep([
    { content: "User reviews pull requests in the morning." },
    { content: "User reviews pull requests every morning.", activitySource: "activity_session", activitySessionId: "session-1" }
  ], [[0, 1, 0.99]]);
  assert.deepEqual(result.archived, []);
  assert.deepEqual(result.batches, []);
});

test("内容完全相同时，屏幕活动记忆与对话记忆也各自保留", async () => {
  const activity = { activitySource: "activity_session", activitySessionId: "session-1" };
  const content = "User reviews pull requests every morning.";
  assert.deepEqual((await sleep([{ content }, { content, ...activity }], [])).archived, []);
  assert.equal((await sleep([{ content }, { content }, { content, ...activity }], [])).archived.length, 1, "同一来源的重复仍然清理");
});
