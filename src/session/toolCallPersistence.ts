import { isDeepStrictEqual } from "node:util";
import type { AgentToolCallContent } from "../agent/core/types.js";
import { redactSensitiveValue } from "../utils/secrets.js";

function matchesWireArguments(raw: string, args: Record<string, unknown>): boolean {
  try {
    if (!isDeepStrictEqual(JSON.parse(raw), args)) return false;
    const keys = (json: string) => json.replace(/"(?:\\.|[^"\\])*"|[^:"]+/gu, "").length;
    return keys(raw) === keys(JSON.stringify(args));
  } catch {
    return false;
  }
}

export function redactToolCallForPersistence(call: AgentToolCallContent): AgentToolCallContent {
  const { providerMetadata, geminiArgumentsJson, ...content } = call;
  const args = redactSensitiveValue(call.arguments) as Record<string, unknown>;
  const metadata = providerMetadata === undefined ? undefined
    : redactSensitiveValue(providerMetadata) as Record<string, unknown>;
  const sameArgs = (metadata !== undefined || geminiArgumentsJson !== undefined) && isDeepStrictEqual(args, call.arguments);
  const safeWire = geminiArgumentsJson !== undefined && sameArgs && matchesWireArguments(geminiArgumentsJson, args);
  const unchanged = metadata !== undefined && sameArgs && (geminiArgumentsJson === undefined || safeWire)
    && isDeepStrictEqual(metadata, providerMetadata);
  return { ...content, arguments: args, ...(safeWire ? { geminiArgumentsJson } : {}), ...(unchanged ? { providerMetadata: metadata } : {}) };
}
