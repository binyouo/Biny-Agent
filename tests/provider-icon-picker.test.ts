import assert from "node:assert/strict";
import { test } from "node:test";
import { PROVIDER_ICON_DATA, PROVIDER_ICON_LIST } from "../scripts/mygo-assets/provider-icon-data.js";
import { PROVIDER_CATALOG_ICON_IDS, hasBuiltInProviderIcon, modelFamilyIconId, resolveProviderIconId } from "../scripts/mygo-assets/providerIconIds.js";

test("图标数据与目录清单一一对应，且每条都能画出 svg", () => {
  const ids = Object.keys(PROVIDER_ICON_DATA).sort();
  const listed = PROVIDER_ICON_LIST.map((entry) => entry.id).sort();
  assert.equal(ids.length, 260, "图标数据条数");
  assert.equal(listed.length, 260, "目录清单条数");
  assert.deepEqual(ids, listed, "两边 id 集合必须完全一致");
  assert.equal(new Set(listed).size, listed.length, "目录清单不应有重复 id");
  for (const entry of PROVIDER_ICON_LIST) {
    assert.ok(entry.title.trim().length > 0, entry.id + " 必须有标题");
    assert.ok(["provider", "application", "model"].includes(entry.group), entry.id + " 的分组");
    const glyph = PROVIDER_ICON_DATA[entry.id]!;
    assert.match(glyph.vb, /^-?\d+(\.\d+)? -?\d+(\.\d+)? -?\d+(\.\d+)? -?\d+(\.\d+)?$/, entry.id + " 的 viewBox");
    assert.ok(glyph.body.includes("<"), entry.id + " 的 body 应当是 svg 片段");
  }
});

test("图标边界：自带品牌图标的服务商一律用自带的，只有自定义服务商才受选择影响", () => {
  for (const [catalogId, iconId] of Object.entries(PROVIDER_CATALOG_ICON_IDS)) {
    assert.ok(PROVIDER_ICON_DATA[iconId], catalogId + " 映射到的图标 " + iconId + " 在图标集里不存在");
  }

  for (const catalogId of ["deepseek", "openai", "anthropic", "ollama"]) {
    assert.equal(hasBuiltInProviderIcon(catalogId), true, catalogId + " 应当算自带图标");
  }
  for (const catalogId of ["custom", "openai-compatible", "不存在的目录 id", undefined]) {
    assert.equal(hasBuiltInProviderIcon(catalogId), false, String(catalogId) + " 不该算自带图标");
  }

  assert.equal(resolveProviderIconId("Zhipu", "deepseek"), "DeepSeek");
  assert.equal(resolveProviderIconId("Zhipu", "custom"), "Zhipu");
  assert.equal(resolveProviderIconId(undefined, "custom"), undefined);
  assert.equal(resolveProviderIconId(undefined, undefined), undefined);

  // 没选过图标的自定义连接按名字认品牌；用户选过的、内置目录自带的都不被名字覆盖。
  assert.equal(resolveProviderIconId(undefined, "custom", "magpie"), "Magpie");
  assert.equal(resolveProviderIconId(undefined, undefined, "My Magpie Gateway"), "Magpie");
  assert.equal(resolveProviderIconId(undefined, undefined, "opencode-go"), "OpenCode");
  assert.equal(resolveProviderIconId("Apple", "custom", "magpie"), "Apple");
  assert.equal(resolveProviderIconId(undefined, "deepseek", "magpie"), "DeepSeek");
  assert.equal(resolveProviderIconId(undefined, "custom", "free"), undefined);
  assert.ok(PROVIDER_ICON_DATA.Magpie && PROVIDER_ICON_DATA.OpenCode, "名字匹配的图标必须在图标集里");
});

test("模型家族图标：认不出服务商时按模型 id 识别品牌，认不出就不给", () => {
  const cases: Array<[string, string | undefined]> = [
    ["deepseek-v4.1-flash", "DeepSeek"],
    ["deepseek/deepseek-chat", "DeepSeek"],
    ["DeepSeek-R2", "DeepSeek"],
    ["claude-sonnet-4-5", "Claude"],
    ["anthropic/claude-opus-4.1", "Claude"],
    ["gpt-5.2", "OpenAI"],
    ["openai/o3-mini", "OpenAI"],
    ["o4", "OpenAI"],
    ["gemini-3.5-flash", "Gemini"],
    ["google/gemma-3-27b-it", "Gemma"],
    ["qwen3-coder-plus", "Qwen"],
    ["glm-5.2", "ChatGLM"],
    ["kimi-k3", "Kimi"],
    ["grok-4", "Grok"],
    ["devstral-medium", "Mistral"],
    ["meta-llama/llama-4-maverick", "Meta"],
    ["solar-pro2", undefined],
    ["my-local-model", undefined],
    ["omni-7b", undefined],
    ["", undefined]
  ];
  for (const [model, expected] of cases) {
    const actual = modelFamilyIconId(model);
    assert.equal(actual, expected, model);
    if (actual) assert.ok(PROVIDER_ICON_DATA[actual], actual + " 在图标集里不存在");
  }
});
