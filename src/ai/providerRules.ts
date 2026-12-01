import type { ModelApiBackend } from "../config/schema.js";

export const REASONING_NAMESPACES = ["deepseek", "openai", "google", "anthropic", "alibaba", "moonshotai"] as const;
export type ReasoningNamespace = (typeof REASONING_NAMESPACES)[number];

export type ProviderWire = "chat" | "responses" | "anthropic" | "gemini";

export function wireForApiBackend(apiBackend: ModelApiBackend): ProviderWire {
  if (apiBackend === "anthropic_messages") return "anthropic";
  if (apiBackend === "google_generative_ai") return "gemini";
  return apiBackend === "responses" ? "responses" : "chat";
}

export const LEGACY_PROVIDER_TYPES: Readonly<Record<string, { type: string; apiBackend?: ModelApiBackend }>> = {
  google: { type: "gemini" },
  "google-native": { type: "gemini", apiBackend: "google_generative_ai" },
  moonshot: { type: "kimi" },
  zhipu: { type: "zai" }
};

export function canonicalProviderType(type: string): string {
  return LEGACY_PROVIDER_TYPES[type]?.type ?? type;
}

export function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/u, "");
}

export function endpointIdentity(url: string | undefined): string {
  const trimmed = (url ?? "").trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    parsed.username = "";
    parsed.password = "";
    parsed.hash = "";
    return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/u, "")}${parsed.search}`;
  } catch {
    return normalizeBaseUrl(trimmed).toLowerCase();
  }
}

export function anthropicVersionedBaseUrl(baseUrl: string): string {
  const normalized = normalizeBaseUrl(baseUrl);
  return /\/v1$/u.test(normalized) ? normalized : `${normalized}/v1`;
}

export function defaultModelsEndpoint(baseUrl: string | undefined, protocol: "anthropic" | "openai-compatible"): string | undefined {
  if (!baseUrl) return undefined;
  return protocol === "anthropic" ? `${anthropicVersionedBaseUrl(baseUrl)}/models` : `${normalizeBaseUrl(baseUrl)}/models`;
}

export type ProviderAuthMode = "api-key" | "bearer" | "oauth-bearer";

export function providerAuthHeaders(wire: ProviderWire, authMode: ProviderAuthMode | undefined, credential: string | undefined): Record<string, string> {
  if (!credential) return {};
  if (authMode === undefined || authMode === "api-key") {
    if (wire === "anthropic") return { "x-api-key": credential };
    if (wire === "gemini") return { "x-goog-api-key": credential };
  }
  return { Authorization: `Bearer ${credential}` };
}

const AUTH_HEADER_NAMES = new Set(["authorization", "x-api-key", "x-goog-api-key"]);

export function withoutAuthHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  return Object.fromEntries(Object.entries(headers ?? {}).filter(([name]) => !AUTH_HEADER_NAMES.has(name.toLowerCase())));
}

export function mergeProviderHeaders(
  layers: ReadonlyArray<Record<string, string> | undefined>,
  auth: Record<string, string>
): Record<string, string> {
  const merged = new Map<string, [string, string]>();
  const credentialed = Object.keys(auth).length > 0;
  for (const layer of layers) {
    for (const [name, value] of Object.entries(credentialed ? withoutAuthHeaders(layer) : layer ?? {})) {
      merged.set(name.toLowerCase(), [name, value]);
    }
  }
  for (const [name, value] of Object.entries(auth)) merged.set(name.toLowerCase(), [name, value]);
  return Object.fromEntries(merged.values());
}

export const DEFAULT_PROVIDER_RETRY = { maxAttempts: 5, initialDelayMs: 500, maxDelayMs: 32_000 } as const;
export const MAX_RETRY_AFTER_MS = 60_000;

export function retryAfterMs(get: (name: string) => string | null | undefined): number | undefined {
  const milliseconds = get("retry-after-ms");
  if (milliseconds) {
    const value = Number(milliseconds);
    if (Number.isFinite(value) && value >= 0) return value;
  }
  const retryAfter = get("retry-after");
  if (!retryAfter) return undefined;
  const seconds = Number(retryAfter);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1_000;
  const date = Date.parse(retryAfter);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

export function retryAfterExceedsLimit(get: (name: string) => string | null | undefined): boolean {
  const wait = retryAfterMs(get);
  return wait !== undefined && wait > MAX_RETRY_AFTER_MS;
}

export const DEFAULT_RESPONSE_HEADERS_TIMEOUT_MS = 600_000;
export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 300_000;
export const DEFAULT_CATALOG_TIMEOUT_MS = 15_000;
