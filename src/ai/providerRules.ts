/**
 * 服务商请求的统一规则：端点、鉴权头、请求头合并、默认重试与超时、旧类型名。
 *
 * 这里只放纯函数与常量（渲染层也可以引用）。对话、模型目录、嵌入、工具模型和桌面设置
 * 都从这里取同一份答案，不各自重新推导。
 */
import type { ModelApiBackend } from "../config/schema.js";

/** 思考参数的协议命名空间；provider options 按这个名字生成，再复制到 SDK 读取的连接名下。 */
export const REASONING_NAMESPACES = ["deepseek", "openai", "google", "anthropic", "alibaba", "moonshotai"] as const;
export type ReasoningNamespace = (typeof REASONING_NAMESPACES)[number];

/** 实际请求形状。由 apiBackend 唯一决定，不再看 provider 类型名。 */
export type ProviderWire = "chat" | "responses" | "anthropic" | "gemini";

export function wireForApiBackend(apiBackend: ModelApiBackend): ProviderWire {
  if (apiBackend === "anthropic_messages") return "anthropic";
  if (apiBackend === "google_generative_ai") return "gemini";
  return apiBackend === "responses" ? "responses" : "chat";
}

/**
 * 已停用的类型名在读取配置时折叠到规范类型，老配置不作废。
 * `google-native` 当年表示 Gemini 原生协议，折叠时补上对应的 apiBackend。
 */
export const LEGACY_PROVIDER_TYPES: Readonly<Record<string, { type: string; apiBackend?: ModelApiBackend }>> = {
  google: { type: "gemini" },
  "google-native": { type: "gemini", apiBackend: "google_generative_ai" },
  moonshot: { type: "kimi" },
  zhipu: { type: "zai" }
};

export function canonicalProviderType(type: string): string {
  return LEGACY_PROVIDER_TYPES[type]?.type ?? type;
}

/** 去掉首尾空白和末尾斜杠；路径大小写保持原样。 */
export function normalizeBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/u, "");
}

/**
 * 端点身份：协议与主机不区分大小写，路径区分；去掉凭据、hash 和末尾斜杠。
 * 用于识别「同一个连接」，不用于发请求。
 */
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

/**
 * Anthropic 协议的接口都在 `/v1` 下（`/v1/messages`、`/v1/models`）。按 Claude 客户端的约定，
 * 兼容端点常只给出不带版本段的 base（如 `https://api.kimi.com/coding/`），这里统一补齐，
 * 让对话请求与模型列表命中同一路径。
 */
export function anthropicVersionedBaseUrl(baseUrl: string): string {
  const normalized = normalizeBaseUrl(baseUrl);
  return /\/v1$/u.test(normalized) ? normalized : `${normalized}/v1`;
}

/** 模型列表端点：Anthropic 协议在 `/v1/models`，OpenAI 兼容协议的 base 已带版本段。 */
export function defaultModelsEndpoint(baseUrl: string | undefined, protocol: "anthropic" | "openai-compatible"): string | undefined {
  if (!baseUrl) return undefined;
  return protocol === "anthropic" ? `${anthropicVersionedBaseUrl(baseUrl)}/models` : `${normalizeBaseUrl(baseUrl)}/models`;
}

export type ProviderAuthMode = "api-key" | "bearer" | "oauth-bearer";

/**
 * 鉴权头只由请求形状与鉴权方式决定：
 * Anthropic 协议的 API Key 用 `x-api-key`，Gemini 原生协议用 `x-goog-api-key`，
 * 其余（OpenAI 兼容、静态 Bearer 令牌、OAuth）都用 `Authorization: Bearer`。
 */
export function providerAuthHeaders(wire: ProviderWire, authMode: ProviderAuthMode | undefined, credential: string | undefined): Record<string, string> {
  if (!credential) return {};
  if (authMode === undefined || authMode === "api-key") {
    if (wire === "anthropic") return { "x-api-key": credential };
    if (wire === "gemini") return { "x-goog-api-key": credential };
  }
  return { Authorization: `Bearer ${credential}` };
}

const AUTH_HEADER_NAMES = new Set(["authorization", "x-api-key", "x-goog-api-key"]);

/** 配置了凭据时，自定义请求头里的同类鉴权头会被忽略，避免覆盖真正的凭据。 */
export function withoutAuthHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  return Object.fromEntries(Object.entries(headers ?? {}).filter(([name]) => !AUTH_HEADER_NAMES.has(name.toLowerCase())));
}

/**
 * 请求头合并顺序固定为：默认 → 连接 → 模型 → 鉴权，名字不区分大小写，后者覆盖前者。
 * 没有凭据时自定义的 Authorization 等头照常生效，网关可以用它鉴权。
 */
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

/**
 * 未配置 retry 时的默认策略：最多重试 4 次（共 5 次尝试），指数退避。
 * 重试 408/409/425/429/5xx/529 与网络错误；服务商要求等待超过 60 秒时直接返回错误。
 */
export const DEFAULT_PROVIDER_RETRY = { maxAttempts: 5, initialDelayMs: 500, maxDelayMs: 32_000 } as const;
export const MAX_RETRY_AFTER_MS = 60_000;

/** 解析 retry-after-ms / retry-after（秒或 HTTP 日期）；缺失或无法解析返回 undefined。 */
export function retryAfterMs(get: (name: string) => string | null | undefined): number | undefined {
  // 头缺失时返回 null，而 Number(null) === 0 会被当成零退避；必须先判空再转数值。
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

/** 服务商要求的等待超过上限时不再重试，直接把错误交给用户。 */
export function retryAfterExceedsLimit(get: (name: string) => string | null | undefined): boolean {
  const wait = retryAfterMs(get);
  return wait !== undefined && wait > MAX_RETRY_AFTER_MS;
}

/** 等待响应头的默认时限；流开始后由空闲超时接管，不限制整段生成时长。 */
export const DEFAULT_RESPONSE_HEADERS_TIMEOUT_MS = 600_000;
/** 流式响应两次数据之间的最长空闲。 */
export const DEFAULT_STREAM_IDLE_TIMEOUT_MS = 300_000;
/** 模型列表请求没有配置超时时的默认值。 */
export const DEFAULT_CATALOG_TIMEOUT_MS = 15_000;
