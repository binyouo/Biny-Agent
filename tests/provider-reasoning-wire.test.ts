/**
 * 推理开关落到真实请求体：连接别名与类型不同的 OpenAI 兼容连接（中转、多账号）也必须带上
 * 各家服务商文档要求的字段。预期取自服务商接口约定，不由被测代码推导。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { AiRegistry } from "../src/llm/AiRegistry.js";
import { ConfiguredProviderRuntime } from "../src/llm/ProviderRuntime.js";
import { generateNativeText } from "../src/llm/nativeJson.js";
import { configSchema, defaultConfig } from "../src/config/schema.js";
import { vercelAgentLoopContinue } from "../src/agent/core/vercelAgentLoop.js";

const baseUrl = "https://provider.invalid/v1";

function textResponse(): Response {
  const head = { id: "fixture", created: 1, model: "fixture", object: "chat.completion.chunk" };
  return new Response([
    `data: ${JSON.stringify({ ...head, choices: [{ index: 0, delta: { role: "assistant", content: "OK" }, finish_reason: null }] })}`,
    `data: ${JSON.stringify({ ...head, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}`,
    "data: [DONE]", ""
  ].join("\n\n"), { headers: { "content-type": "text/event-stream" } });
}

interface WireCase {
  name: string;
  type: string;
  model: string;
  thinkingLevelMap: Record<string, string>;
  enabled: boolean;
  expected: Record<string, unknown>;
  absent?: string[];
}

const levels = { off: "none", low: "low", high: "high" };
const cases: WireCase[] = [
  { name: "Qwen 开启思考发送 enable_thinking", type: "qwen", model: "qwen-plus", thinkingLevelMap: levels, enabled: true, expected: { enable_thinking: true } },
  { name: "Qwen 关闭思考发送 enable_thinking=false 且不带预算", type: "qwen", model: "qwen-plus", thinkingLevelMap: levels, enabled: false,
    expected: { enable_thinking: false }, absent: ["thinking_budget", "enableThinking"] },
  { name: "Kimi 开启思考发送 thinking.enabled", type: "kimi", model: "kimi-k2-turbo-preview", thinkingLevelMap: levels, enabled: true, expected: { thinking: { type: "enabled" } } },
  { name: "Kimi 关闭思考发送 thinking.disabled", type: "kimi", model: "kimi-k2-turbo-preview", thinkingLevelMap: levels, enabled: false, expected: { thinking: { type: "disabled" } } },
  { name: "中转站开启思考发送 reasoning_effort", type: "openai-compatible", model: "glm-5.2", thinkingLevelMap: levels, enabled: true, expected: { reasoning_effort: "high" } },
  { name: "中转站关闭思考按档位表发送 none", type: "openai-compatible", model: "glm-5.2", thinkingLevelMap: levels, enabled: false, expected: { reasoning_effort: "none" } },
  { name: "关闭思考使用模型设置里填写的关闭取值", type: "openai-compatible", model: "glm-5.2", thinkingLevelMap: { off: "minimal", low: "low", high: "high" }, enabled: false,
    expected: { reasoning_effort: "minimal" } }
];

for (const wire of cases) {
  test(`${wire.name}（连接别名与类型不同，主循环与辅助调用一致）`, async () => {
    const alias = `${wire.type}-work`;
    const bodies: Array<Record<string, unknown>> = [];
    const config = configSchema.parse({ ...defaultConfig, defaultModel: "fixture",
      thinking: { ...defaultConfig.thinking, enabled: wire.enabled, effort: "high" },
      providers: { [alias]: { type: wire.type, baseUrl, apiKey: "inert-fixture" } },
      models: { fixture: { provider: alias, model: wire.model, capabilities: { reasoning: true, tools: true }, thinkingLevelMap: wire.thinkingLevelMap } } });
    const runtime = new ConfiguredProviderRuntime(alias, config.providers[alias]!, new AiRegistry(), [], undefined, async (url, init) => {
      assert.equal(String(url), `${baseUrl}/chat/completions`);
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return textResponse();
    });
    const settings = runtime.createModelSettings(config, config.models.fixture!);
    assert.ok(settings.vercelModel);
    for await (const event of vercelAgentLoopContinue({ messages: [{ role: "user", content: "hi" }], tools: [] }, {
      model: settings.model, vercelModel: settings.vercelModel, tools: [], maxSteps: 1, maxRetries: 0,
      modelOptions: { providerOptions: settings.providerOptions, reasoning: settings.reasoning }
    })) assert.notEqual(event.type, "error");
    await generateNativeText(settings.model, [{ role: "user", content: "hi" }], { maxRetries: 0 });

    assert.equal(bodies.length, 2);
    for (const [index, body] of bodies.entries()) {
      const path = index === 0 ? "主循环" : "辅助调用";
      for (const [key, value] of Object.entries(wire.expected)) assert.deepEqual(body[key], value, `${path} ${key}`);
      for (const key of wire.absent ?? []) assert.equal(key in body, false, `${path} 不应发送 ${key}`);
    }
  });
}

for (const enabled of [true, false]) {
  test(`Gemini 兼容端点只发送 reasoning_effort（思考${enabled ? "开启" : "关闭"}），不带原生协议字段`, async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const config = configSchema.parse({ ...defaultConfig, defaultModel: "fixture",
      thinking: { ...defaultConfig.thinking, enabled, effort: "high" },
      providers: { "gemini-work": { type: "gemini", baseUrl, apiKey: "inert-fixture" } },
      models: { fixture: { provider: "gemini-work", model: "gemini-3.5-pro", capabilities: { reasoning: true, tools: true }, thinkingLevelMap: levels } } });
    const runtime = new ConfiguredProviderRuntime("gemini-work", config.providers["gemini-work"]!, new AiRegistry(), [], undefined, async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return textResponse();
    });
    const settings = runtime.createModelSettings(config, config.models.fixture!);
    await generateNativeText(settings.model, [{ role: "user", content: "hi" }], { maxRetries: 0 });
    assert.equal(bodies[0]!.reasoning_effort, enabled ? "high" : "none");
    for (const key of ["thinkingBudget", "includeThoughts", "thinkingConfig", "thinking_budget"]) assert.equal(key in bodies[0]!, false, key);
  });
}

test("未配置重试时对话默认最多重试 4 次，且不再设置整次时限", () => {
  const config = configSchema.parse({ ...defaultConfig, defaultModel: "fixture",
    providers: { relay: { type: "openai-compatible", baseUrl, apiKey: "inert-fixture" } },
    models: { fixture: { provider: "relay", model: "glm-5.2" } } });
  const runtime = new ConfiguredProviderRuntime("relay", config.providers.relay!, new AiRegistry(), [], undefined, async () => textResponse());
  const settings = runtime.createModelSettings(config, config.models.fixture!);
  assert.equal(settings.maxRetries, 4);
  assert.equal(settings.timeoutMs, undefined);
});
