/**
 * 默认重试与等待响应头时限：529 过载会重试；服务商要求等待超过 60 秒时直接返回；
 * 响应头迟迟不到会中止请求，而响应头到达后流式正文不受这个时限约束。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createRetryFetch, withResponseHeadersTimeout } from "../src/ai/retry.js";

const fastPolicy = { maxAttempts: 5, initialDelayMs: 0, maxDelayMs: 0 };

test("529 过载按默认策略重试，成功后返回成功响应", async () => {
  const statuses = [529, 529, 200];
  let calls = 0;
  const fetcher = createRetryFetch(fastPolicy, async () => new Response("ok", { status: statuses[calls++] }));
  const response = await fetcher("https://provider.invalid/v1/chat/completions");
  assert.equal(response.status, 200);
  assert.equal(calls, 3);
});

for (const [header, value, expectedCalls] of [
  ["retry-after", "120", 1],
  ["retry-after-ms", "90000", 1],
  ["retry-after", "0", 2]
] as const) {
  test(`429 带 ${header}: ${value} 时${expectedCalls === 1 ? "不再重试" : "按要求重试"}`, async () => {
    let calls = 0;
    const fetcher = createRetryFetch(fastPolicy, async () => {
      calls += 1;
      return calls === 1 ? new Response("slow down", { status: 429, headers: { [header]: value } }) : new Response("ok", { status: 200 });
    });
    const response = await fetcher("https://provider.invalid/v1/chat/completions");
    assert.equal(calls, expectedCalls);
    assert.equal(response.status, expectedCalls === 1 ? 429 : 200);
  });
}

test("响应头超时：服务商不响应时以 TimeoutError 中止", async () => {
  const fetcher = withResponseHeadersTimeout(async (_input, init) => await new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
  }), 20);
  await assert.rejects(fetcher("https://provider.invalid/v1/messages"), (error: unknown) => error instanceof DOMException && error.name === "TimeoutError");
});

test("响应头到达后，流式正文可以超过响应头时限", async () => {
  let signal: AbortSignal | undefined;
  const fetcher = withResponseHeadersTimeout(async (_input, init) => {
    signal = init?.signal ?? undefined;
    return new Response(new ReadableStream({ start(controller) { setTimeout(() => { controller.enqueue(new TextEncoder().encode("late chunk")); controller.close(); }, 60); } }));
  }, 20);
  const response = await fetcher("https://provider.invalid/v1/messages");
  assert.equal(await response.text(), "late chunk");
  assert.equal(signal?.aborted, false);
});

test("调用方取消照常生效", async () => {
  const controller = new AbortController();
  const fetcher = withResponseHeadersTimeout(async (_input, init) => await new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
  }), 10_000);
  const pending = fetcher("https://provider.invalid/v1/messages", { signal: controller.signal });
  controller.abort(new Error("user stop"));
  await assert.rejects(pending, /user stop/u);
});

for (const [retryAfter, expectedCalls] of [["120", 1], ["0", 2]] as const) {
  test(`对话主循环：429 带 retry-after: ${retryAfter} 时${expectedCalls === 1 ? "不再重试" : "按要求重试"}`, async () => {
    const { APICallError } = await import("@ai-sdk/provider");
    const { vercelAgentLoopContinue } = await import("../src/agent/core/vercelAgentLoop.js");
    const { testModel } = await import("./helpers/model.js");
    let calls = 0;
    const provider = {
      specificationVersion: "v4", provider: "synthetic", modelId: "synthetic", supportedUrls: {},
      doGenerate: async () => { throw new Error("unexpected generate"); },
      doStream: async () => {
        calls += 1;
        if (calls === 1) throw new APICallError({ message: "rate limited", url: "https://provider.invalid", requestBodyValues: {}, statusCode: 429,
          responseHeaders: { "retry-after": retryAfter }, isRetryable: true });
        return { stream: new ReadableStream({ start(controller) {
          for (const part of [
            { type: "stream-start", warnings: [] }, { type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: "ok" }, { type: "text-end", id: "t" },
            { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } } }
          ]) controller.enqueue(part);
          controller.close();
        } }) };
      }
    };
    const model = testModel({ provider: "synthetic", modelId: "synthetic", supportsTools: true, stream: async () => { throw new Error("unused"); } });
    const events: Array<{ type: string }> = [];
    for await (const event of vercelAgentLoopContinue({ messages: [{ role: "user", content: "hi" }], tools: [] }, {
      model, vercelModel: provider as never, tools: [], maxSteps: 1, maxRetries: 4, modelOptions: {}
    })) events.push(event);
    assert.equal(calls, expectedCalls);
    assert.equal(events.some((event) => event.type === "error"), expectedCalls === 1);
  });
}
