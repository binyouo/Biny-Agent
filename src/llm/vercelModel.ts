import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { anthropicVersionedBaseUrl, wireForApiBackend } from "../ai/providerRules.js";
import { withCompatibleToolMetadata } from "./compatibleToolMetadata.js";
import type { LanguageModelV4 } from "@ai-sdk/provider";
import type { ModelApiBackend, ModelCompatibility, ProviderConfig } from "../config/schema.js";
import { createPrivacyFetch, type PrivacyFetchContext } from "../privacy/privacyFetch.js";
import { privacySessionHeader } from "../privacy/sessionHeader.js";
import { withChatToolImages } from "./chatToolImages.js";

export interface VercelModelInput {
  providerAlias: string;
  providerType: string;
  authMode: ProviderConfig["authMode"];
  api: ModelApiBackend;
  modelId: string;
  supportsReasoning: boolean;
  supportsVision?: boolean;
  compatibility?: ModelCompatibility;
  baseUrl: string;
  apiKey: string | undefined;
  headers: Record<string, string>;
  fetcher: typeof globalThis.fetch;
  privacy?: Omit<PrivacyFetchContext, "provider" | "model">;
}

export function vercelWireProtocol(input: Pick<VercelModelInput, "api">) {
  return wireForApiBackend(input.api);
}

export function createVercelLanguageModel(input: VercelModelInput): LanguageModelV4 {
  const protocol = vercelWireProtocol(input);
  // 内部脱敏会话头只在进程内使用；无论是否启用脱敏都不能发往上游。
  const upstreamFetcher: typeof globalThis.fetch = (url, init) => {
    const headers = new Headers(init?.headers ?? (url instanceof Request ? url.headers : undefined));
    if (!headers.has(privacySessionHeader)) return input.fetcher(url, init);
    headers.delete(privacySessionHeader);
    return input.fetcher(url, { ...init, headers });
  };
  const privacyFetcher = input.privacy
    ? createPrivacyFetch(upstreamFetcher, {
      settings: input.privacy.settings,
      provider: input.providerAlias,
      model: input.modelId,
      protocol,
      providerType: input.providerType,
      baseUrl: input.baseUrl
    })
    : upstreamFetcher;
  const configuredUserAgent = Object.keys(input.headers).some((name) => name.toLowerCase() === "user-agent");
  const fetcher: typeof globalThis.fetch = configuredUserAgent ? privacyFetcher : (url, init) => {
    const headers = new Headers(init?.headers ?? (url instanceof Request ? url.headers : undefined));
    headers.set("user-agent", `biny ${headers.get("user-agent") ?? ""}`.trim());
    return privacyFetcher(url, { ...init, headers });
  };
  if (protocol === "anthropic") {
    const provider = createAnthropic({
      baseURL: anthropicVersionedBaseUrl(input.baseUrl),
      apiKey: bearerAuth(input.authMode) ? undefined : input.apiKey,
      authToken: bearerAuth(input.authMode) ? input.apiKey : undefined,
      headers: input.headers,
      fetch: fetcher,
      name: input.providerAlias
    });
    return provider(input.modelId);
  }

  if (protocol === "gemini") {
    const provider = createGoogleGenerativeAI({
      baseURL: input.baseUrl,
      apiKey: input.apiKey,
      headers: input.headers,
      fetch: fetcher,
      name: input.providerAlias
    });
    return provider(input.modelId);
  }

  if (input.api === "responses" || input.providerType === "openai-codex"
    || (input.providerType === "openai" && input.supportsReasoning
      && input.compatibility?.maxTokensField === undefined && input.compatibility?.supportsDeveloperRole === undefined)) {
    const provider = createOpenAI({
      baseURL: input.baseUrl,
      apiKey: input.apiKey,
      headers: input.headers,
      fetch: fetcher,
      name: input.providerAlias
    });
    return input.api === "responses" ? provider.responses(input.modelId) : withChatToolImages(provider.chat(input.modelId), input.supportsVision);
  }

  const provider = createOpenAICompatible({
    baseURL: input.baseUrl,
    name: input.providerAlias,
    apiKey: input.apiKey,
    headers: input.headers,
    fetch: fetcher,
    includeUsage: true,
    transformRequestBody: (body) => {
      const { max_tokens: maxTokens, ...rest } = body;
      return {
        ...rest,
        [input.compatibility?.maxTokensField ?? "max_tokens"]: maxTokens,
        messages: body.messages.map((message: Record<string, unknown>) => message.role === "system" && input.compatibility?.supportsDeveloperRole === true
          ? { ...message, role: "developer" }
          : message)
      };
    }
  });
  const model = provider(input.modelId);
  return withChatToolImages(
    input.providerType === "gemini" ? withCompatibleToolMetadata(model) : model,
    input.supportsVision
  );
}

function bearerAuth(authMode: VercelModelInput["authMode"]): boolean {
  return authMode === "oauth-bearer" || authMode === "bearer";
}
