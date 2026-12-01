/**
 * Claude 思考参数按模型代际落到请求体。预期取自 Claude API 的模型规则：
 * 4.6 起用自适应思考并以 effort 控制深度，4.7 起拒绝 budget_tokens；
 * Opus 5.5、Sonnet 5.5、Fable 拒绝 thinking.disabled；4.5 及更早仍用 budget_tokens。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { AiRegistry } from "../src/llm/AiRegistry.js";
import { ConfiguredProviderRuntime } from "../src/llm/ProviderRuntime.js";
import { generateNativeText } from "../src/llm/nativeJson.js";
import { configSchema, defaultConfig } from "../src/config/schema.js";

const baseUrl = "https://anthropic-fixture.invalid/v1";

function anthropicStream(model: string): Response {
  const parts = [
    { type: "message_start", message: { id: "fixture", type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 2, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "OK" } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: "message_stop" }
  ];
  return new Response(parts.map(part => `event: ${part.type}\ndata: ${JSON.stringify(part)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
}

interface ThinkingCase {
  model: string;
  enabled: boolean;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  thinking: unknown;
  outputEffort: string | undefined;
}

const adaptive = { type: "adaptive", display: "summarized" };
const cases: ThinkingCase[] = [
  { model: "claude-opus-5-5", enabled: true, effort: "high", thinking: adaptive, outputEffort: "high" },
  { model: "claude-opus-5-5", enabled: false, thinking: undefined, outputEffort: "low" },
  { model: "claude-sonnet-5-5", enabled: false, thinking: undefined, outputEffort: "low" },
  { model: "claude-fable-5-2", enabled: true, effort: "max", thinking: adaptive, outputEffort: "max" },
  { model: "claude-fable-5-2", enabled: false, thinking: undefined, outputEffort: "low" },
  { model: "claude-opus-4-8", enabled: true, effort: "xhigh", thinking: adaptive, outputEffort: "xhigh" },
  { model: "claude-opus-4-8", enabled: false, thinking: { type: "disabled" }, outputEffort: undefined },
  { model: "claude-haiku-5-5", enabled: true, effort: "medium", thinking: adaptive, outputEffort: "medium" },
  // 4.6 没有 xhigh 档，降到 high。
  { model: "claude-sonnet-4-6", enabled: true, effort: "xhigh", thinking: adaptive, outputEffort: "high" },
  // 4.5 及更早、日期版本号的 Claude 4 仍使用 budget_tokens。
  { model: "claude-haiku-4-5", enabled: true, effort: "high", thinking: { type: "enabled", budget_tokens: 4_096 }, outputEffort: undefined },
  { model: "claude-sonnet-4-20250514", enabled: true, effort: "high", thinking: { type: "enabled", budget_tokens: 4_096 }, outputEffort: undefined }
];

for (const wire of cases) {
  test(`${wire.model} 思考${wire.enabled ? `开启（${wire.effort}）` : "关闭"}时发送模型接受的参数`, async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const config = configSchema.parse({ ...defaultConfig, defaultModel: "fixture",
      thinking: { enabled: wire.enabled, effort: wire.effort ?? "high" },
      providers: { claude: { type: "anthropic", baseUrl, apiKey: "inert-fixture" } },
      models: { fixture: { provider: "claude", model: wire.model, maxOutputTokens: 32_000, capabilities: { reasoning: true },
        thinkingLevelMap: { off: "none", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" } } } });
    const runtime = new ConfiguredProviderRuntime("claude", config.providers.claude!, new AiRegistry(), [], undefined, async (url, init) => {
      assert.equal(String(url), `${baseUrl}/messages`);
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return anthropicStream(wire.model);
    });
    const settings = runtime.createModelSettings(config, config.models.fixture!);
    await generateNativeText(settings.model, [{ role: "user", content: "hi" }], { maxRetries: 0 });
    assert.equal(bodies.length, 1);
    const body = bodies[0]!;
    assert.deepEqual(body.thinking, wire.thinking);
    assert.equal((body.output_config as { effort?: string } | undefined)?.effort, wire.outputEffort);
  });
}

for (const [configured, expected] of [
  ["https://coding-fixture.invalid/coding/", "https://coding-fixture.invalid/coding/v1/messages"],
  ["https://coding-fixture.invalid/coding", "https://coding-fixture.invalid/coding/v1/messages"],
  ["https://coding-fixture.invalid/coding/v1", "https://coding-fixture.invalid/coding/v1/messages"]
] as const) {
  test(`Anthropic 兼容端点 ${configured} 的对话请求落在 /v1/messages`, async () => {
    const urls: string[] = [];
    const config = configSchema.parse({ ...defaultConfig, defaultModel: "fixture",
      providers: { coding: { type: "openai-compatible", protocol: "anthropic", baseUrl: configured, apiKey: "inert-fixture" } },
      models: { fixture: { provider: "coding", model: "k3-256k" } } });
    const runtime = new ConfiguredProviderRuntime("coding", config.providers.coding!, new AiRegistry(), [], undefined, async (url) => {
      urls.push(String(url));
      return anthropicStream("k3-256k");
    });
    const settings = runtime.createModelSettings(config, config.models.fixture!);
    await generateNativeText(settings.model, [{ role: "user", content: "hi" }], { maxRetries: 0 });
    assert.deepEqual(urls, [expected]);
  });
}

for (const [authMode, expected] of [["bearer", { authorization: "Bearer inert-token", apiKey: null }], ["api-key", { authorization: null, apiKey: "inert-token" }]] as const) {
  test(`Anthropic ${authMode} 鉴权：${authMode === "bearer" ? "Authorization: Bearer" : "x-api-key"}，自定义鉴权头不能覆盖凭据`, async () => {
    const seen: Array<{ authorization: string | null; apiKey: string | null; team: string | null }> = [];
    const config = configSchema.parse({ ...defaultConfig, defaultModel: "fixture",
      providers: { gateway: { type: "anthropic", authMode, baseUrl, apiKey: "inert-token", headers: { Authorization: "Bearer override", "x-team": "core" } } },
      models: { fixture: { provider: "gateway", model: "claude-sonnet-4-5" } } });
    const runtime = new ConfiguredProviderRuntime("gateway", config.providers.gateway!, new AiRegistry(), [], undefined, async (_url, init) => {
      const headers = new Headers(init?.headers);
      seen.push({ authorization: headers.get("authorization"), apiKey: headers.get("x-api-key"), team: headers.get("x-team") });
      return anthropicStream("claude-sonnet-4-5");
    });
    const settings = runtime.createModelSettings(config, config.models.fixture!);
    await generateNativeText(settings.model, [{ role: "user", content: "hi" }], { maxRetries: 0 });
    assert.deepEqual(seen, [{ ...expected, team: "core" }]);
  });
}
