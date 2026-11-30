/**
 * 流式空闲超时只约束模型流：模型持续无数据时中止请求并释放上游；
 * 模型已完成输出后，工具执行（含等待权限确认）不受该时限约束。
 */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { LanguageModelV4StreamPart } from "@ai-sdk/provider";
import type { AgentEvent, AgentTool } from "../src/agent/core/types.js";
import { vercelAgentLoopContinue } from "../src/agent/core/vercelAgentLoop.js";
import { testModel } from "./helpers/model.js";

const idleLimitMs = 300_000;
const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };

function provider(stream: () => ReadableStream<LanguageModelV4StreamPart>) {
  return {
    specificationVersion: "v4", provider: "synthetic", modelId: "synthetic", supportedUrls: {},
    doGenerate: async () => { throw new Error("unexpected generate"); },
    doStream: async () => ({ stream: stream() })
  };
}

function run(vercelModel: ReturnType<typeof provider>, tools: AgentTool[]): Promise<AgentEvent[]> {
  const model = testModel({ provider: "synthetic", modelId: "synthetic", supportsTools: true, stream: async () => { throw new Error("unused"); } });
  return (async () => {
    const events: AgentEvent[] = [];
    for await (const event of vercelAgentLoopContinue({ messages: [{ role: "user", content: "go" }], tools }, {
      model, vercelModel: vercelModel as never, tools, maxSteps: 1, modelOptions: {}
    }, new AbortController().signal)) events.push(event);
    return events;
  })();
}

/** 让流、SDK 与工具调度的微任务和 I/O 回调跑完，再推进假时钟。 */
async function settle(): Promise<void> {
  for (let index = 0; index < 20; index += 1) await new Promise<void>((resolve) => setImmediate(resolve));
}

test("模型输出结束后，工具执行超过空闲时限也不会被中止", async (t: TestContext) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let toolSignal: AbortSignal | undefined;
  let finishTool!: () => void;
  let markStarted!: () => void;
  const toolStarted = new Promise<void>((resolve) => { markStarted = resolve; });
  const tool: AgentTool = {
    name: "slow_check", description: "test", parameters: { type: "object" },
    async execute(_id, _args, signal) {
      toolSignal = signal;
      markStarted();
      await new Promise<void>((resolve) => { finishTool = resolve; });
      return { content: [{ type: "text", text: "checked" }] };
    }
  };
  const running = run(provider(() => new ReadableStream({ start(controller) {
    for (const part of [
      { type: "stream-start", warnings: [] },
      { type: "tool-call", toolCallId: "call-1", toolName: "slow_check", input: "{}" },
      { type: "finish", finishReason: { unified: "tool-calls", raw: "tool_calls" }, usage }
    ] as LanguageModelV4StreamPart[]) controller.enqueue(part);
    controller.close();
  } })), [tool]);
  await toolStarted;
  await settle();
  t.mock.timers.tick(idleLimitMs + 60_000);
  await settle();
  assert.ok(toolSignal, "运行时总会给工具传入取消 signal");
  assert.equal(toolSignal.aborted, false, "工具收到的 signal 不应因模型流空闲时限被中止");
  finishTool();
  const events = await running;
  // maxSteps: 1 在工具步之后按步数上限正常停止；除此之外不应有任何错误。
  assert.deepEqual(events.filter((event) => event.type === "error" && event.reason !== "step_limit"), []);
  const end = events.find((event) => event.type === "tool_execution_end");
  assert.ok(end && end.type === "tool_execution_end");
  assert.deepEqual(end.result.content, [{ type: "text", text: "checked" }]);
});

test("模型流持续无数据超过空闲时限时报错，并取消上游读取", async (t: TestContext) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let upstreamCancelled = false;
  const running = run(provider(() => new ReadableStream({
    start(controller) {
      controller.enqueue({ type: "stream-start", warnings: [] });
      controller.enqueue({ type: "text-start", id: "t" });
      controller.enqueue({ type: "text-delta", id: "t", delta: "partial" });
    },
    cancel() { upstreamCancelled = true; }
  })), []);
  await settle();
  t.mock.timers.tick(idleLimitMs - 1);
  await settle();
  assert.equal(upstreamCancelled, false, "未到空闲时限前不应中止");
  t.mock.timers.tick(1);
  const events = await running;
  assert.equal(upstreamCancelled, true);
  const failure = events.find((event) => event.type === "error");
  assert.ok(failure, "空闲超时应以错误结束本轮");
  assert.match(JSON.stringify(failure), /idle for 300s/u);
});
