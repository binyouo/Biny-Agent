import { providerApiBackend, providerProtocol } from "../ai/provider.js";
import { wireForApiBackend, type ProviderWire } from "../ai/providerRules.js";
import type { ProviderDefinition } from "../ai/types.js";
import type { ModelAliasConfig, ModelApiBackend, ProviderConfig } from "../config/schema.js";
import type { ModelRequestContext } from "../agent/core/types.js";

export function modelRequestHeaders(context: ModelRequestContext | undefined, fallbackOperation: "agent" | "auxiliary"): Record<string, string> {
  const headers: Record<string, string> = { "x-biny-operation": context?.operation ?? fallbackOperation };
  const sessionId = context?.sessionId;
  if (sessionId && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(sessionId)) headers["x-session-id"] = sessionId;
  return headers;
}

export interface ProviderRequestRoute {
  apiBackend: ModelApiBackend;
  protocol: "anthropic" | "openai-compatible";
  wire: ProviderWire;
  source: "model" | "provider" | "definition" | "fallback";
}

export function resolveProviderRequestRoute(
  model: Pick<ModelAliasConfig, "apiBackend"> | undefined,
  config: ProviderConfig,
  definition: ProviderDefinition
): ProviderRequestRoute {
  const apiBackend = model?.apiBackend
    ?? providerApiBackend(config, definition)
    ?? (config.type === "openai-codex"
      ? "responses"
      : definition.protocol === "anthropic" ? "anthropic_messages" : "chat_completions");
  const protocol = apiBackend === "anthropic_messages"
    ? "anthropic"
    : apiBackend === "chat_completions" || apiBackend === "responses" || apiBackend === "google_generative_ai"
      ? "openai-compatible"
      : providerProtocol(config, definition);
  const source = model?.apiBackend !== undefined
    ? "model"
    : config.apiBackend !== undefined || config.protocol === "anthropic"
      || config.protocol === "openai-compatible" && definition.api === "anthropic_messages"
      ? "provider"
      : definition.api !== undefined
        ? "definition"
        : "fallback";
  return { apiBackend, protocol, wire: wireForApiBackend(apiBackend), source };
}
