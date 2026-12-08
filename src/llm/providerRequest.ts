import { providerApiBackend, providerProtocol } from "../ai/provider.js";
import { wireForApiBackend, type ProviderWire } from "../ai/providerRules.js";
import type { ProviderDefinition } from "../ai/types.js";
import type { ModelAliasConfig, ModelApiBackend, ProviderConfig } from "../config/schema.js";
import type { ModelRequestContext } from "../agent/core/types.js";
import { privacySessionHeader } from "../privacy/sessionHeader.js";

/**
 * 每次调用独立携带观测身份，不修改共享 provider 或提示词。
 *
 * 只有主循环请求对外带会话 ID：网关按它归并缓存亲和与压缩统计，辅助、记忆、压缩、视觉和
 * 子任务请求带上会被算进主会话。脱敏映射仍须按会话共享，改由内部头传给 privacyFetch，
 * 发往上游前删除。
 */
export function modelRequestHeaders(context: ModelRequestContext | undefined, fallbackOperation: "agent" | "auxiliary"): Record<string, string> {
  const operation = context?.operation ?? fallbackOperation;
  const headers: Record<string, string> = { "x-biny-operation": operation };
  const sessionId = context?.sessionId;
  if (!sessionId || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(sessionId)) return headers;
  headers[privacySessionHeader] = sessionId;
  if (operation === "agent") headers["x-session-id"] = sessionId;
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
