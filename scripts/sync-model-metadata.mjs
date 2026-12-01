import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";

const SOURCE_URL = "https://models.dev/api.json";
const DEFAULT_OUTPUT = "src/ai/modelMetadata.generated.ts";

export const PROVIDERS = {
  deepseek: { source: "deepseek", catalog: true, endpoints: ["https://api.deepseek.com", "https://api.deepseek.com/v1"] },
  openai: { source: "openai", catalog: true, endpoints: ["https://api.openai.com/v1"] },
  anthropic: { source: "anthropic", catalog: true, endpoints: ["https://api.anthropic.com", "https://api.anthropic.com/v1"] },
  "claude-subscription": { source: "anthropic", aliasOf: "anthropic", catalog: false },
  "openai-codex": { source: "openai", aliasOf: "openai", catalog: false, endpoints: ["https://chatgpt.com/backend-api/codex"] },
  gemini: { source: "google", catalog: true, endpoints: ["https://generativelanguage.googleapis.com/v1beta/openai", "https://generativelanguage.googleapis.com/v1beta"] },
  kimi: { source: "moonshotai", catalog: true, endpoints: ["https://api.moonshot.ai/v1"] },
  "kimi-cn": { source: "moonshotai-cn", catalog: false, endpoints: ["https://api.moonshot.cn/v1"] },
  "kimi-coding": {
    source: "kimi-for-coding", catalog: false,
    endpoints: ["https://api.kimi.com/coding", "https://api.kimi.com/coding/v1"],
    metadataOverrides: { "kimi-for-coding": { contextWindow: 1_048_576 } }
  },
  qwen: { source: "alibaba-cn", catalog: true, endpoints: ["https://dashscope.aliyuncs.com/compatible-mode/v1"] },
  "qwen-international": { source: "alibaba", catalog: false, endpoints: ["https://dashscope-intl.aliyuncs.com/compatible-mode/v1"] },
  zai: { source: "zai", catalog: true, endpoints: ["https://api.z.ai/api/paas/v4"] },
  "zai-coding-plan": { source: "zai-coding-plan", catalog: false, endpoints: ["https://api.z.ai/api/coding/paas/v4"] },
  zhipu: { source: "zhipuai", catalog: false, endpoints: ["https://open.bigmodel.cn/api/paas/v4"] },
  "zhipu-coding-plan": { source: "zhipuai-coding-plan", catalog: false, endpoints: ["https://open.bigmodel.cn/api/coding/paas/v4", "https://open.bigmodel.cn/api/anthropic", "https://open.bigmodel.cn/api/v1"] },
  openrouter: { source: "openrouter", catalog: true, endpoints: ["https://openrouter.ai/api/v1"] }
};

const supportedEfforts = new Set(["minimal", "low", "medium", "high", "xhigh", "max"]);
const ignoredEfforts = new Set(["default"]);

export function toMetadata(providerId, modelId, model) {
  assertModelShape(providerId, modelId, model);
  const contextWindow = model.limit.context;
  const maxOutputTokens = model.limit.output;
  const modalities = model.modalities;
  if (contextWindow <= 0 || maxOutputTokens <= 0) return undefined;
  if (modalities && !modalities.output.includes("text")) return undefined;

  const reasoning = parseReasoningOptions(providerId, modelId, model.reasoning_options);
  const pricing = toPricing(providerId, modelId, model.cost);
  const capabilities = {
    tools: model.tool_call,
    reasoning: model.reasoning,
    streaming: true
  };
  if (modalities) {
    capabilities.vision = modalities.input.some((modality) => modality === "image" || modality === "pdf");
    capabilities.audio = modalities.input.includes("audio");
  }

  const metadata = {
    displayName: model.name,
    ...(typeof model.description === "string" ? { description: model.description } : {}),
    contextWindow,
    ...(positiveNumber(model.limit.input) ? { maxInputTokens: model.limit.input } : {}),
    maxOutputTokens,
    capabilities,
    reasoningEfforts: reasoning.efforts,
    ...(reasoning.thinkingLevelMap ? { thinkingLevelMap: reasoning.thinkingLevelMap } : {}),
    ...(typeof model.knowledge === "string" ? { knowledgeCutoff: model.knowledge } : {}),
    ...(typeof model.structured_output === "boolean" ? { structuredOutput: model.structured_output } : {}),
    ...(typeof model.last_updated === "string" ? { lastUpdated: model.last_updated } : {}),
    ...(modalities ? { modalities } : {}),
    ...(pricing ? { pricing } : {})
  };
  return metadata;
}

export function toPricing(providerId, modelId, cost) {
  if (cost === undefined) return undefined;
  if (!isRecord(cost)) throw new Error(`models.dev model ${providerId}/${modelId} has an unsupported cost shape`);
  const pricing = {
    ...(cost.input === undefined ? {} : { inputPerMillionTokens: priceNumber(providerId, modelId, cost.input, "input") }),
    ...(cost.output === undefined ? {} : { outputPerMillionTokens: priceNumber(providerId, modelId, cost.output, "output") }),
    ...(cost.cache_read === undefined ? {} : { cacheReadPerMillionTokens: priceNumber(providerId, modelId, cost.cache_read, "cache_read") }),
    ...(cost.cache_write === undefined ? {} : { cacheWritePerMillionTokens: priceNumber(providerId, modelId, cost.cache_write, "cache_write") })
  };
  return Object.keys(pricing).length ? pricing : undefined;
}

export async function main(argv = process.argv) {
  const inputPath = option("--input", argv);
  const outputPath = option("--output", argv) ?? DEFAULT_OUTPUT;
  const source = inputPath
    ? await readFile(inputPath, "utf8")
    : await fetch(SOURCE_URL, { signal: AbortSignal.timeout(15_000) }).then((response) => {
      if (!response.ok) throw new Error(`models.dev returned HTTP ${String(response.status)}`);
      return response.text();
    });
  const catalog = JSON.parse(source);
  if (!isRecord(catalog)) throw new Error("models.dev returned an unsupported top-level shape");

  const generated = {};
  const aliases = {};
  const catalogProviders = [];
  const canonicalSources = new Set();

  for (const [providerType, definition] of Object.entries(PROVIDERS)) {
    const provider = catalog[definition.source];
    assertProviderShape(definition.source, provider);
    if (definition.aliasOf) {
      aliases[providerType] = definition.aliasOf;
    } else {
      const models = Object.fromEntries(
        Object.entries(provider.models)
          .sort(([left], [right]) => left.localeCompare(right))
          .flatMap(([modelId, model]) => {
            const metadata = toMetadata(definition.source, modelId, model);
            return metadata ? [[modelId, { ...metadata, ...definition.metadataOverrides?.[modelId] }]] : [];
          })
      );
      generated[providerType] = models;
      canonicalSources.add(providerType);
    }
    if (definition.catalog) catalogProviders.push(providerType);
  }

  for (const [providerType, alias] of Object.entries(aliases)) {
    if (!canonicalSources.has(alias)) throw new Error(`models.dev alias ${providerType} points to missing provider ${alias}`);
  }

  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, buildGeneratedModule(generated, aliases, catalogProviders));
  return {
    outputPath,
    providerCount: Object.keys(generated).length,
    modelCount: Object.values(generated).reduce((total, models) => total + Object.keys(models).length, 0)
  };
}

export function buildGeneratedModule(generated, aliases, catalogProviders) {
  const endpoints = Object.fromEntries(Object.entries(PROVIDERS)
    .flatMap(([provider, definition]) => (definition.endpoints ?? []).map((endpoint) => [endpoint, provider])));
  return [
    "// Generated by scripts/sync-model-metadata.mjs from https://models.dev/api.json.",
    "// Do not edit by hand; change the provider mapping or runtime policy in source files.",
    'import type { ModelMetadata } from "./modelMetadata.js";',
    "",
    "export const GENERATED_MODELS_DEV_METADATA: Record<string, Record<string, ModelMetadata>> =",
    JSON.stringify(generated, null, 2),
    ";",
    "",
    "export const GENERATED_MODELS_DEV_PROVIDER_ALIASES: Record<string, string> =",
    JSON.stringify(aliases, null, 2),
    ";",
    "",
    "export const GENERATED_MODELS_DEV_METADATA_ENDPOINTS: Record<string, string> =",
    JSON.stringify(endpoints, null, 2),
    ";",
    "",
    "export const GENERATED_MODELS_DEV_CATALOG_PROVIDERS: readonly string[] =",
    JSON.stringify(catalogProviders, null, 2),
    ";",
    ""
  ].join("\n");
}

function assertProviderShape(providerId, provider) {
  if (!isRecord(provider) || typeof provider.id !== "string" || typeof provider.name !== "string" || !isRecord(provider.models)) {
    throw new Error(`models.dev provider ${providerId} has an unsupported shape`);
  }
}

function assertModelShape(providerId, modelId, model) {
  if (!isRecord(model) || typeof model.name !== "string" || typeof model.reasoning !== "boolean" || typeof model.tool_call !== "boolean") {
    throw new Error(`models.dev model ${providerId}/${modelId} has an unsupported shape`);
  }
  if (!isRecord(model.limit) || !finiteNumber(model.limit.context) || !finiteNumber(model.limit.output)) {
    throw new Error(`models.dev model ${providerId}/${modelId} has an unsupported limit shape`);
  }
  if (model.limit.input !== undefined && !finiteNumber(model.limit.input)) {
    throw new Error(`models.dev model ${providerId}/${modelId} has an unsupported limit.input`);
  }
  if (model.modalities !== undefined) {
    if (!isRecord(model.modalities) || !Array.isArray(model.modalities.input) || !Array.isArray(model.modalities.output)) {
      throw new Error(`models.dev model ${providerId}/${modelId} has an unsupported modalities shape`);
    }
    if (model.modalities.input.some((value) => typeof value !== "string") || model.modalities.output.some((value) => typeof value !== "string")) {
      throw new Error(`models.dev model ${providerId}/${modelId} has an unsupported modality value`);
    }
  }
  if (model.reasoning_options !== undefined && !Array.isArray(model.reasoning_options)) {
    throw new Error(`models.dev model ${providerId}/${modelId} has an unsupported reasoning_options shape`);
  }
  if (model.description !== undefined && typeof model.description !== "string") {
    throw new Error(`models.dev model ${providerId}/${modelId} has an unsupported description`);
  }
  if (model.knowledge !== undefined && typeof model.knowledge !== "string") {
    throw new Error(`models.dev model ${providerId}/${modelId} has an unsupported knowledge field`);
  }
  if (model.structured_output !== undefined && typeof model.structured_output !== "boolean") {
    throw new Error(`models.dev model ${providerId}/${modelId} has an unsupported structured_output`);
  }
  if (model.last_updated !== undefined && typeof model.last_updated !== "string") {
    throw new Error(`models.dev model ${providerId}/${modelId} has an unsupported last_updated`);
  }
}

function parseReasoningOptions(providerId, modelId, options = []) {
  const efforts = new Set();
  let supportsOff = false;
  for (const option of options) {
    if (!isRecord(option) || typeof option.type !== "string") {
      throw new Error(`models.dev model ${providerId}/${modelId} has an unsupported reasoning option`);
    }
    if (option.type === "budget_tokens" || option.type === "toggle") continue;
    if (option.type !== "effort" || !Array.isArray(option.values)) {
      throw new Error(`models.dev model ${providerId}/${modelId} has an unsupported reasoning option type`);
    }
    for (const value of option.values) {
      if (value === null || ignoredEfforts.has(value)) continue;
      if (value === "none") {
        supportsOff = true;
        continue;
      }
      if (typeof value !== "string" || !supportedEfforts.has(value)) {
        throw new Error(`models.dev model ${providerId}/${modelId} has an unsupported reasoning effort`);
      }
      efforts.add(value);
    }
  }
  const resolved = [...efforts];
  return {
    efforts: resolved,
    thinkingLevelMap: resolved.length
      ? Object.fromEntries([
        ...(supportsOff ? [["off", "none"]] : []),
        ...resolved.map((effort) => [effort, effort])
      ])
      : undefined
  };
}

function priceNumber(providerId, modelId, value, field) {
  if (!finiteNumber(value) || value < 0) throw new Error(`models.dev model ${providerId}/${modelId} has an unsupported cost.${field}`);
  return value;
}

function positiveNumber(value) {
  return finiteNumber(value) && value > 0;
}

function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value);
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function option(name, argv) {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} requires a value`);
  return value;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await main();
  console.log(`Generated ${String(result.modelCount)} models for ${String(result.providerCount)} providers at ${result.outputPath}.`);
}
