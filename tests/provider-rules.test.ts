/**
 * 服务商统一规则：端点、鉴权头、请求头合并、旧类型名、Retry-After 上限，以及入口表不变量。
 * 预期取自规则本身（Claude Code / Codex 的约定与本仓库的入口表），不由被测函数推导。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  anthropicVersionedBaseUrl, canonicalProviderType, defaultModelsEndpoint, endpointIdentity, mergeProviderHeaders,
  providerAuthHeaders, retryAfterExceedsLimit
} from "../src/ai/providerRules.js";
import { PROVIDER_ACCESS_PATHS, accessConnectionAlias, primaryAccessPath } from "../src/ai/providerAccess.js";
import { createBuiltinProviderRegistry, providerDefinition, providerProtocol } from "../src/ai/provider.js";
import { configSchema, defaultConfig } from "../src/config/schema.js";
import { resolveProviderRequestRoute } from "../src/llm/providerRequest.js";
import { providerAliasFor, providerCatalog } from "../src/desktop/renderer/src/providerCatalog.js";

test("端点身份：协议与主机不分大小写，路径区分；去掉末尾斜杠、凭据与 hash", () => {
  assert.equal(endpointIdentity("HTTPS://API.Example.com/V1/"), "https://api.example.com/V1");
  assert.equal(endpointIdentity("https://user:secret@api.example.com/v1#frag"), "https://api.example.com/v1");
  assert.notEqual(endpointIdentity("https://api.example.com/Coding"), endpointIdentity("https://api.example.com/coding"));
  assert.equal(endpointIdentity(undefined), "");
});

for (const [base, expected] of [
  ["https://api.kimi.com/coding/", "https://api.kimi.com/coding/v1"],
  ["https://api.kimi.com/coding", "https://api.kimi.com/coding/v1"],
  ["https://relay.example/v1/", "https://relay.example/v1"],
  ["https://api.anthropic.com", "https://api.anthropic.com/v1"]
] as const) {
  test(`Anthropic 版本段：${base} → ${expected}`, () => assert.equal(anthropicVersionedBaseUrl(base), expected));
}

test("模型列表端点：Anthropic 在 /v1/models，OpenAI 兼容沿用自带版本段的 base", () => {
  assert.equal(defaultModelsEndpoint("https://api.kimi.com/coding/", "anthropic"), "https://api.kimi.com/coding/v1/models");
  assert.equal(defaultModelsEndpoint("https://api.deepseek.com/", "openai-compatible"), "https://api.deepseek.com/models");
  assert.equal(defaultModelsEndpoint(undefined, "anthropic"), undefined);
});

for (const [wire, mode, expected] of [
  ["anthropic", "api-key", { "x-api-key": "k" }],
  ["anthropic", undefined, { "x-api-key": "k" }],
  ["anthropic", "bearer", { Authorization: "Bearer k" }],
  ["anthropic", "oauth-bearer", { Authorization: "Bearer k" }],
  ["gemini", "api-key", { "x-goog-api-key": "k" }],
  ["chat", "api-key", { Authorization: "Bearer k" }],
  ["responses", "bearer", { Authorization: "Bearer k" }]
] as const) {
  test(`鉴权头：${wire} + ${String(mode)}`, () => assert.deepEqual(providerAuthHeaders(wire, mode, "k"), expected));
}

test("鉴权头：没有凭据时不发送空头", () => assert.deepEqual(providerAuthHeaders("chat", "api-key", undefined), {}));

test("请求头合并：默认 → 连接 → 模型 → 鉴权；有凭据时自定义鉴权头不能覆盖", () => {
  const merged = mergeProviderHeaders([{ "X-Team": "a", authorization: "Bearer stolen", "x-api-key": "stolen" }, { "x-team": "b" }], { Authorization: "Bearer real" });
  assert.deepEqual(merged, { "x-team": "b", Authorization: "Bearer real" }, "不同名的鉴权头也不能和真实凭据一起发出");
});

test("请求头合并：没有凭据时网关可以用自定义 Authorization 鉴权", () => {
  assert.deepEqual(mergeProviderHeaders([{ Authorization: "Bearer gateway" }], {}), { Authorization: "Bearer gateway" });
});

test("旧类型名折叠到规范类型；Gemini 原生旧名补上原生协议", () => {
  assert.equal(canonicalProviderType("google"), "gemini");
  assert.equal(canonicalProviderType("moonshot"), "kimi");
  assert.equal(canonicalProviderType("deepseek"), "deepseek");
  const parsed = configSchema.parse({ ...defaultConfig, providers: { ...defaultConfig.providers,
    old: { type: "google-native", apiKey: "k" }, kept: { type: "google-native", apiKey: "k", apiBackend: "chat_completions" } } });
  assert.equal(parsed.providers.old!.type, "gemini");
  assert.equal(parsed.providers.old!.apiBackend, "google_generative_ai");
  assert.equal(parsed.providers.kept!.apiBackend, "chat_completions", "显式设置的 apiBackend 不被旧名覆盖");
  assert.equal(providerDefinition("google").type, "gemini");
});

test("Retry-After 超过 60 秒不再重试；秒、毫秒与缺失都能正确判断", () => {
  const headers = (values: Record<string, string>) => (name: string) => values[name];
  assert.equal(retryAfterExceedsLimit(headers({ "retry-after": "120" })), true);
  assert.equal(retryAfterExceedsLimit(headers({ "retry-after": "30" })), false);
  assert.equal(retryAfterExceedsLimit(headers({ "retry-after-ms": "61000" })), true);
  assert.equal(retryAfterExceedsLimit(headers({})), false);
});

test("路由一次给出请求形状：模型覆盖优先，类型名不再强制协议", () => {
  const anthropic = providerDefinition("anthropic");
  assert.equal(resolveProviderRequestRoute(undefined, { type: "anthropic" }, anthropic).wire, "anthropic");
  assert.equal(resolveProviderRequestRoute({ apiBackend: "chat_completions" }, { type: "anthropic" }, anthropic).wire, "chat");
  assert.equal(resolveProviderRequestRoute(undefined, { type: "gemini", apiBackend: "google_generative_ai" }, providerDefinition("gemini")).wire, "gemini");
});

test("入口表不变量：id 唯一，每个内置 API 类型都有主入口且默认端点取自主入口", () => {
  const ids = PROVIDER_ACCESS_PATHS.map((path) => path.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const { definition } of createBuiltinProviderRegistry().list()) {
    if (definition.type === "acp" || definition.type === "openai-compatible") continue;
    assert.equal(definition.baseUrl, primaryAccessPath(definition.type)?.baseUrl, definition.type);
  }
});

test("同类型的多个入口保存成不同连接：Moonshot 与 Kimi Coding Plan 不再互相覆盖", () => {
  const aliases = providerCatalog.filter((item) => item.connectionMode !== "acp" && item.id !== "openai-compatible")
    .map((item) => providerAliasFor(item, item.baseUrl));
  assert.equal(new Set(aliases).size, aliases.length, aliases.join(", "));
  const kimi = providerCatalog.find((item) => item.id === "moonshot")!;
  const codingPlan = providerCatalog.find((item) => item.id === "kimi-coding-plan")!;
  assert.equal(providerAliasFor(kimi, kimi.baseUrl), "kimi", "主入口沿用类型名，已有连接不受影响");
  assert.equal(providerAliasFor(codingPlan, codingPlan.baseUrl), "kimi-coding-plan");
  assert.equal(accessConnectionAlias(PROVIDER_ACCESS_PATHS.find((path) => path.id === "zhipu")!), "zhipu");
});

test("桌面目录的类型、名称与端点都来自入口表", () => {
  for (const item of providerCatalog.filter((entry) => entry.connectionMode !== "acp" && entry.id !== "openai-compatible")) {
    const access = PROVIDER_ACCESS_PATHS.find((path) => path.id === item.id);
    assert.ok(access, item.id);
    assert.equal(item.value, access.type, item.id);
    assert.equal(item.label, access.label, item.id);
    assert.equal(item.baseUrl, access.baseUrl, item.id);
  }
});

test("连接显式设置的协议优先于类型默认格式，对话路由与模型列表一致", () => {
  const config = { type: "anthropic", protocol: "openai-compatible" } as const;
  const route = resolveProviderRequestRoute(undefined, config, providerDefinition("anthropic"));
  assert.deepEqual([route.apiBackend, route.wire, route.protocol], ["chat_completions", "chat", "openai-compatible"]);
  assert.equal(providerProtocol(config, providerDefinition("anthropic")), "openai-compatible");
});
