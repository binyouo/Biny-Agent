import { isRuntimeContext } from "./runtimeContext.js";
import type { AgentMessage, ModelStreamContext } from "../core/types.js";
import { projectMessageSentAt } from "../modelMessages.js";
import type { ContextTokenBreakdown } from "../../session/metadata.js";
import type { ToolSource } from "../../tools/types.js";

interface CachedMessageTokenCost {
  content: unknown;
  requestSnapshot: unknown;
  details: unknown;
  sentAt: unknown;
  tokens: number;
}

const messageTokenCostCache = new WeakMap<object, CachedMessageTokenCost>();
const toolTokenCostCache = new WeakMap<object, { name: string; description: string; parameters: unknown; tokens: number }>();

export function estimateTokens(value: string): number {
  return Math.ceil(Buffer.byteLength(value, "utf8") / 3);
}

export function messageTokenCost(message: AgentMessage): number {
  const original = message;
  const cached = messageTokenCostCache.get(original);
  const currentSnapshot = original.role === "toolResult" ? original.requestSnapshot : undefined;
  const currentDetails = original.role === "toolResult" ? original.details : undefined;
  const currentSentAt = original.role === "user" ? original.sentAt : undefined;
  if (
    cached
    && cached.content === original.content
    && cached.requestSnapshot === currentSnapshot
    && cached.details === currentDetails
    && cached.sentAt === currentSentAt
  ) {
    return cached.tokens;
  }
  message = projectMessageSentAt(message);
  if (message.role === "toolResult" && message.requestSnapshot) message = { ...message, ...message.requestSnapshot };
  let tokens = 4;
  if (message.role === "toolResult" && message.toolName === "ToolSearch") {
    const schemas = (message.details as { loadedToolSchemas?: unknown } | undefined)?.loadedToolSchemas;
    if (schemas) tokens += estimateTokens(JSON.stringify(schemas));
  }
  if (typeof message.content === "string") {
    tokens += estimateTokens(message.content);
  } else {
    for (const part of message.content) {
      if (part.type === "text" || part.type === "reasoning") tokens += estimateTokens(part.text);
      else if (part.type === "toolCall") tokens += estimateTokens(JSON.stringify({ id: part.id, name: part.name, arguments: part.arguments }));
      // 媒体按模型输入开销估算，不把 base64 字符数误算成文本 token。
      else if (part.type === "image") tokens += 1_024;
      else if (part.type === "audio") tokens += 2_048;
    }
    if (message.role === "toolResult") tokens += estimateTokens(message.toolName + message.toolCallId);
  }
  messageTokenCostCache.set(original, {
    content: original.content,
    requestSnapshot: currentSnapshot,
    details: currentDetails,
    sentAt: currentSentAt,
    tokens
  });
  return tokens;
}

function toolTokenCost(tool: { name: string; description: string; parameters: unknown }): number {
  const cached = toolTokenCostCache.get(tool);
  if (cached && cached.name === tool.name && cached.description === tool.description && cached.parameters === tool.parameters) {
    return cached.tokens;
  }
  const tokens = estimateTokens(JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.parameters })) + 4;
  toolTokenCostCache.set(tool, { name: tool.name, description: tool.description, parameters: tool.parameters, tokens });
  return tokens;
}

export function estimateMessageTokens(messages: readonly AgentMessage[]): number {
  return messages.reduce((total, message) => total + messageTokenCost(message), 0);
}

export interface ContextTokenInput extends ModelStreamContext {
  toolSources: ReadonlyMap<string, ToolSource>;
  skillPrompt?: string;
}

export function estimateContextBreakdown(input: ContextTokenInput): ContextTokenBreakdown {
  const breakdown: ContextTokenBreakdown = { messages: 0, mcpTools: 0, systemTools: 0, skills: 0, systemPrompt: 0, other: 0 };
  const systemPrompt = input.systemPrompt ?? "";
  const skillTokens = input.skillPrompt && systemPrompt.includes(input.skillPrompt) ? estimateTokens(input.skillPrompt) : 0;
  breakdown.skills += skillTokens;
  breakdown.systemPrompt = Math.max(0, estimateTokens(systemPrompt) - skillTokens);
  if (systemPrompt) breakdown.other += 4;
  for (const message of input.messages) {
    const cost = messageTokenCost(message);
    if (message.role === "toolResult" && input.toolSources.get(message.toolName) === "skill") {
      breakdown.skills += cost;
    } else if (message.role === "user" && isRuntimeContext(message)) {
      breakdown.other += cost;
    } else if (message.role === "user" && message.originalContent !== undefined) {
      const originalCost = Math.min(cost, messageTokenCost({ ...message, content: message.originalContent }));
      breakdown.messages += originalCost;
      breakdown.other += cost - originalCost;
    } else {
      breakdown.messages += cost;
    }
  }
  for (const tool of input.tools) {
    const source = input.toolSources.get(tool.name);
    const category = source === "mcp" ? "mcpTools" : source === "skill" ? "skills" : "systemTools";
    breakdown[category] += toolTokenCost(tool);
  }
  return breakdown;
}
