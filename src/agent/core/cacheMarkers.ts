import type { ModelMessage, SystemModelMessage, TextPart, ToolCallPart, ToolResultPart } from "ai";
import type { CacheMarkerPlan } from "./types.js";

const ephemeral = { type: "ephemeral" } as const;

export function cacheMarkerPlanFor(api: string): CacheMarkerPlan | undefined {
  if (api === "anthropic_messages") return { protocol: "anthropic" };
  if (api === "responses" || api === "google_generative_ai") return undefined;
  return { protocol: "openai-compatible" };
}

export function markInstructions(
  systemPrompt: string | undefined,
  plan: CacheMarkerPlan | undefined
): string | SystemModelMessage[] | undefined {
  if (!systemPrompt) return undefined;
  if (plan?.protocol === "anthropic") {
    return [{ role: "system", content: systemPrompt, providerOptions: { anthropic: { cacheControl: ephemeral } } }];
  }
  return systemPrompt;
}

export function applyCacheMarkers(messages: ModelMessage[], plan: CacheMarkerPlan | undefined): ModelMessage[] {
  if (!plan || messages.length === 0) return messages;
  return plan.protocol === "anthropic" ? markAnthropicTail(messages) : markOpenAICompatibleTail(messages);
}

function markOpenAICompatibleTail(messages: ModelMessage[]): ModelMessage[] {
  const firstMarked = Math.max(0, messages.length - 2);
  return messages.map((message, index) => index < firstMarked
    ? message
    : {
      ...message,
      providerOptions: {
        ...message.providerOptions,
        openaiCompatible: { cache_control: ephemeral }
      }
    });
}

function markAnthropicTail(messages: ModelMessage[]): ModelMessage[] {
  if (messages.length < 2) return messages;
  const index = messages.length - 2;
  const message = messages[index]!;
  const marked = markLastStablePart(message);
  if (marked === undefined) return messages;
  return [...messages.slice(0, index), marked, ...messages.slice(index + 1)];
}

function markLastStablePart(message: ModelMessage): ModelMessage | undefined {
  if (message.role === "system") return undefined;
  if (typeof message.content === "string") {
    if (message.role !== "user") return undefined;
    return {
      ...message,
      content: [{ type: "text", text: message.content, providerOptions: { anthropic: { cacheControl: ephemeral } } }]
    };
  }
  const parts = [...message.content];
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index];
    if (!isMarkablePart(part)) continue;
    parts[index] = { ...part, providerOptions: { ...part.providerOptions, anthropic: { cacheControl: ephemeral } } };
    return { ...message, content: parts } as ModelMessage;
  }
  return undefined;
}

function isMarkablePart(part: unknown): part is TextPart | ToolCallPart | ToolResultPart {
  const candidate = part as { type?: string } | undefined;
  return candidate?.type === "text" || candidate?.type === "tool-call" || candidate?.type === "tool-result";
}
