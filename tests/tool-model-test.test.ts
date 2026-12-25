import assert from "node:assert/strict";
import { test } from "node:test";
import type { ModelStreamEvent } from "../src/agent/core/types.js";
import { concernOf, testToolModel } from "../src/llm/toolModelTest.js";
import { testModel } from "./helpers/model.js";

const answering = (text: string) => testModel({ provider: "test", modelId: "small", stream: async () => (async function* (): AsyncGenerator<ModelStreamEvent> {
  yield { type: "text-delta", text }; yield { type: "finish", reason: "stop" };
})() });

test("数文件夹时选命令或查找都算通过，其他工具和非 JSON 回答不算", async () => {
  for (const name of ["Bash", "Glob"]) {
    const result = await testToolModel(answering(JSON.stringify({ tools: [name] })), undefined);
    assert.equal(result.ok, true);
    assert.deepEqual(result.tools, [name]);
  }
  assert.equal((await testToolModel(answering('{"tools":["WebSearch"]}'), undefined)).ok, false);
  assert.match((await testToolModel(answering("我不知道"), undefined)).message, /JSON/u);
});

test("太慢比偏贵重要，偏贵比偏慢重要", () => {
  const cheap = { inputPerMillionTokens: 0.1, outputPerMillionTokens: 0.4 };
  const costly = { inputPerMillionTokens: 3, outputPerMillionTokens: 15 };
  assert.equal(concernOf(900, cheap), undefined);
  assert.equal(concernOf(2_500, cheap), "slow");
  assert.equal(concernOf(2_500, costly), "expensive");
  assert.equal(concernOf(6_000, costly), "unusable");
  assert.equal(concernOf(900, undefined), undefined);
});
