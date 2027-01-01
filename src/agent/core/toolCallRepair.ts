import { NoSuchToolError, type ToolCallRepairFunction, type ToolSet } from "ai";
import { isRecord } from "./vercelAgentUtils.js";

function normalizeName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/gu, "");
}

const parameterAliases: Record<string, readonly string[]> = {
  file: ["path"],
  filepath: ["path"],
  filename: ["path"],
  targetfile: ["path"],
  directory: ["path"],
  dir: ["path"],
  folder: ["path"],
  targetdirectory: ["path"],
  cmd: ["command"],
  shellcommand: ["command"],
  pattern: ["query"],
  regex: ["query"],
  regexp: ["query"],
  search: ["query"],
  searchquery: ["query"],
  q: ["query"],
  uri: ["url"],
  link: ["url"],
  website: ["url"],
  body: ["content"],
  text: ["content"],
  contents: ["content"],
  oldstring: ["old_string"],
  find: ["old_string"],
  searchstring: ["old_string"],
  newstring: ["new_string"],
  replacement: ["new_string"],
  replacewith: ["new_string"],
  oldstr: ["old_string"],
  newstr: ["new_string"],
  replaceall: ["replace_all"],
  maxcount: ["maxResults", "lineCount"],
  headlimit: ["maxResults", "lineCount"]
};

/** 其他 Agent 常用的超时参数名；单位不同，改名时一并换算成 timeoutMs。 */
const timeoutAliases = new Set(["timeout", "timeoutseconds", "timeoutsecs", "timeoutsec"]);

/** 裸 timeout 有的按秒、有的按毫秒。工具上限是 600 秒，不超过 600 的值按秒理解。 */
function timeoutMilliseconds(key: string, value: unknown, schema: unknown): unknown {
  const amount = typeof value === "string" && numericString.test(value.trim()) ? Number(value) : value;
  if (typeof amount !== "number" || !Number.isFinite(amount)) return value;
  const milliseconds = Math.round(key !== "timeout" || amount <= 600 ? amount * 1000 : amount);
  return isRecord(schema) && typeof schema.maximum === "number" ? Math.min(milliseconds, schema.maximum) : milliseconds;
}

interface RepairedArguments {
  input: Record<string, unknown>;
  changed: boolean;
}

export const toolCallRepair: ToolCallRepairFunction<ToolSet> = async ({ toolCall, tools, inputSchema, error }) => {
  try {
    let toolName = toolCall.toolName;
    if (NoSuchToolError.isInstance(error)) {
      const repaired = repairToolName(toolName, Object.keys(tools));
      if (repaired === undefined) return null;
      toolName = repaired;
    }
    const repaired = repairToolArguments(await inputSchema({ toolName }), toolCall.input);
    if (repaired === null) return null;
    const { input, changed } = repaired;
    const renamed = toolName !== toolCall.toolName;
    if (!renamed && !changed) return null;
    const { providerMetadata: _originalMetadata, ...call } = toolCall;
    return { ...call, toolName, input: JSON.stringify(input) };
  } catch {
    return null;
  }
};

function repairToolName(name: string, available: readonly string[]): string | undefined {
  if (available.includes(name)) return name;
  const normalized = normalizeName(name);
  let matched: string | undefined;
  for (const candidate of available) {
    if (normalizeName(candidate) !== normalized) continue;
    if (matched !== undefined && matched !== candidate) return undefined;
    matched = candidate;
  }
  return matched;
}

function repairToolArguments(schema: unknown, rawInput: unknown): RepairedArguments | null {
  const recovered = recoverObjectInput(rawInput);
  if (recovered === null) return null;
  const { value: input, recovered: inputRecovered } = recovered;
  // 顶层属性封闭的 anyOf（如 Edit）已列出全部参数名，可以改名；各分支类型可能不同，所以不转换值。结果仍由 SDK 按完整 schema 复核。
  const closedChoice = isRecord(schema) && isRecord(schema.properties) && schema.additionalProperties === false;
  if (isRecord(schema) && [
    "patternProperties", "allOf", ...(closedChoice ? [] : ["anyOf"]), "oneOf", "if", "then", "else",
    "dependentSchemas", "dependencies", "unevaluatedProperties", "$ref", "$dynamicRef", "$recursiveRef"
  ].some((key) => Object.hasOwn(schema, key))) return { input, changed: inputRecovered };
  const properties = isRecord(schema) && isRecord(schema.properties)
    ? schema.properties
    : undefined;
  if (properties === undefined) return { input, changed: inputRecovered };

  const canonicalByKey = new Map<string, string[]>();
  for (const key of Object.keys(properties)) {
    const normalized = normalizeName(key);
    canonicalByKey.set(normalized, [...(canonicalByKey.get(normalized) ?? []), key]);
  }
  const repaired: Record<string, unknown> = Object.create(null);
  let changed = inputRecovered;
  for (const [key, value] of Object.entries(input)) {
    if (Object.hasOwn(properties, key) || !isRecord(schema) || schema.additionalProperties !== false) {
      repaired[key] = value;
      continue;
    }
    const normalizedKey = normalizeName(key);
    const isTimeout = timeoutAliases.has(normalizedKey) && Object.hasOwn(properties, "timeoutMs");
    const candidates = canonicalByKey.get(normalizedKey)
      ?? (isTimeout ? ["timeoutMs"] : parameterAliases[normalizedKey] ?? [])
        .flatMap((candidate) => canonicalByKey.get(normalizeName(candidate)) ?? []);
    if (candidates.length > 1) return null;
    const canonical = candidates[0];
    if (canonical === undefined || Object.hasOwn(input, canonical) || Object.hasOwn(repaired, canonical)) return null;
    repaired[canonical] = isTimeout && canonical === "timeoutMs" ? timeoutMilliseconds(normalizedKey, value, properties[canonical]) : value;
    changed = true;
  }
  if (isRecord(schema) && Object.hasOwn(schema, "anyOf")) return { input: repaired, changed };
  for (const key of Object.keys(repaired)) {
    const coerced = coerceValue(repaired[key], properties[key]);
    if (coerced !== repaired[key]) {
      repaired[key] = coerced;
      changed = true;
    }
  }
  return { input: repaired, changed };
}

function recoverObjectInput(rawInput: unknown): { value: Record<string, unknown>; recovered: boolean } | null {
  if (typeof rawInput === "string") {
    const trimmed = rawInput.trim();
    if (trimmed === "") return { value: {}, recovered: true };
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isRecord(parsed)) return { value: { ...parsed }, recovered: false };
    } catch {}
    return null;
  }
  if (rawInput === null || rawInput === undefined) return { value: {}, recovered: false };
  if (isRecord(rawInput)) return { value: { ...rawInput }, recovered: false };
  return null;
}

const numericString = /^[+-]?(\d+\.?\d*|\.\d+)$/u;

function schemaTypes(schema: unknown): Set<string> {
  const types = new Set<string>();
  const visit = (value: unknown): void => {
    if (!isRecord(value)) return;
    if (typeof value.type === "string") types.add(value.type);
    else if (Array.isArray(value.type)) {
      for (const type of value.type) {
        if (typeof type === "string") types.add(type);
      }
    }
    for (const group of [value.anyOf, value.oneOf, value.allOf]) {
      if (Array.isArray(group)) for (const entry of group) visit(entry);
    }
  };
  visit(schema);
  return types;
}

function matchesType(value: unknown, type: string): boolean {
  switch (type) {
    case "string": return typeof value === "string";
    case "number": return typeof value === "number";
    case "integer": return typeof value === "number" && Number.isInteger(value);
    case "boolean": return typeof value === "boolean";
    case "array": return Array.isArray(value);
    case "object": return isRecord(value);
    case "null": return value === null;
    default: return false;
  }
}

function coerceValue(value: unknown, schema: unknown): unknown {
  const types = schemaTypes(schema);
  if (types.size === 0) return value;
  for (const type of types) {
    if (matchesType(value, type)) return fixEnumCase(value, schema);
  }
  if (typeof value === "string") {
    const text = value.trim();
    if ((types.has("number") || types.has("integer")) && numericString.test(text)) {
      const numeric = Number(text);
      if (Number.isFinite(numeric) && (types.has("number") || !types.has("integer") || Number.isInteger(numeric))) return numeric;
    }
    if (types.has("boolean")) {
      const lowered = text.toLowerCase();
      if (["true", "1", "yes", "on"].includes(lowered)) return true;
      if (["false", "0", "no", "off"].includes(lowered)) return false;
    }
    if (types.has("array") && text.startsWith("[")) {
      const parsed = parseJsonSilently(text);
      if (Array.isArray(parsed)) return parsed;
    }
    if (types.has("object") && text.startsWith("{")) {
      const parsed = parseJsonSilently(text);
      if (isRecord(parsed)) return parsed;
    }
    return fixEnumCase(value, schema);
  }
  if (types.has("string") && (typeof value === "number" || typeof value === "boolean")) return String(value);
  return value;
}

function fixEnumCase(value: unknown, schema: unknown): unknown {
  if (typeof value !== "string" || !isRecord(schema) || !Array.isArray(schema.enum)) return value;
  if (schema.enum.includes(value)) return value;
  const matched = schema.enum.find((entry) => typeof entry === "string" && entry.toLowerCase() === value.toLowerCase());
  return matched ?? value;
}

function parseJsonSilently(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}
