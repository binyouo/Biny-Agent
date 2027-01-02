/** 旁路问答：用哪个模型、记不记用量、失败时怎么退回。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentModel } from "../src/agent/core/types.js";
import { defaultConfig } from "../src/config/schema.js";
import { personalPromiseInReply, personalSoulGrowthAnswer, writePersonalSideReply, type AsideQuestion, type AsideSession } from "../src/runtime/personalAsides.js";
import { testModel } from "./helpers/model.js";

const model = (modelId: string): AgentModel => testModel({ provider: "fixture", modelId, stream: async () => { throw new Error("Unexpected model call"); } });

function session(options: { tool?: boolean; companion?: boolean; answer?: (modelId: string) => string } = {}) {
  const asked: Array<AsideQuestion & { modelId: string }> = [];
  const config = structuredClone(defaultConfig);
  config.chat.companionEnabled = options.companion ?? true;
  const tool = options.tool === false ? undefined : model("tool"), chat = model("chat");
  const fake: AsideSession = {
    asideModel: kind => kind === "tool" ? tool : chat,
    askAside: async (used, question) => {
      asked.push({ ...question, modelId: used.modelId });
      return options.answer?.(used.modelId) ?? "";
    },
    conversationSoFar: async () => ({ events: [], liveReply: "" }),
    savedConfig: async () => config
  };
  return { fake, asked };
}

test("a side reply falls back from the tool model to the chat model, and both are recorded", async () => {
  const h = session({ answer: modelId => {
    if (modelId === "tool") throw new Error("offline");
    return "CHAT\n快了";
  } });
  assert.deepEqual(await writePersonalSideReply(h.fake, "还要多久"), { kind: "chat", reply: "快了" });
  assert.deepEqual(h.asked.map(({ modelId, timeoutMs, recordUsage }) => [modelId, timeoutMs, recordUsage]), [["tool", 10_000, true], ["chat", 20_000, true]]);
});

test("the promise check reads only the end of the reply, records nothing and never throws", async () => {
  const h = session({ answer: () => { throw new Error("offline"); } });
  assert.equal(await personalPromiseInReply(h.fake, `${"长".repeat(900)}我去看看`), undefined);
  assert.equal(h.asked[0]!.prompt.length, 400);
  assert.equal(h.asked[0]!.recordUsage, false);
  assert.equal(await personalPromiseInReply(session({ tool: false }).fake, "我去看看"), undefined);
});

test("soul growth asks nothing when the companion is off or there is no tool model", async () => {
  for (const options of [{ companion: false }, { tool: false }]) {
    const h = session(options);
    assert.equal(await personalSoulGrowthAnswer(h.fake, "system", "prompt"), undefined);
    assert.equal(h.asked.length, 0);
  }
  assert.equal(await personalSoulGrowthAnswer(session({ answer: () => "更爱开玩笑" }).fake, "system", "prompt"), "更爱开玩笑");
});
