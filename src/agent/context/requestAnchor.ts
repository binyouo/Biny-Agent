import { createHash } from "node:crypto";
import type { AgentMessage, AgentModel, AgentTool, ModelStreamContext } from "../core/types.js";
import type { SessionUsageAnchor } from "../../session/metadata.js";
import { estimateMessageTokens } from "./tokenUsage.js";

const messageFingerprintCache = new WeakMap<AgentMessage, { content: unknown; snapshot: unknown; hash: string }>();
const toolDescriptorCache = new WeakMap<AgentTool, { name: string; description: string; parameters: unknown; json: string }>();

function requestFingerprintHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function messageFingerprint(message: AgentMessage): string {
  const snapshot = message.role === "toolResult" ? message.requestSnapshot : undefined;
  const cached = messageFingerprintCache.get(message);
  if (cached && cached.content === message.content && cached.snapshot === snapshot) {
    return cached.hash;
  }
  const hash = requestFingerprintHash(message);
  messageFingerprintCache.set(message, { content: message.content, snapshot, hash });
  return hash;
}

function toolDescriptorJson(tool: AgentTool): string {
  const cached = toolDescriptorCache.get(tool);
  if (cached && cached.name === tool.name && cached.description === tool.description && cached.parameters === tool.parameters) {
    return cached.json;
  }
  const json = JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.parameters });
  toolDescriptorCache.set(tool, { name: tool.name, description: tool.description, parameters: tool.parameters, json });
  return json;
}

function fixedRequestFingerprint(model: AgentModel, context: ModelStreamContext, configurationIdentity?: string): string {
  const prefix = JSON.stringify([configurationIdentity, model.provider, model.providerAlias, model.modelId, model.vercelOptions, context.systemPrompt ?? ""]);
  const hash = createHash("sha256");
  hash.update(prefix.slice(0, -1));
  hash.update(",[");
  for (let i = 0; i < context.tools.length; i += 1) {
    if (i > 0) hash.update(",");
    hash.update(toolDescriptorJson(context.tools[i]!));
  }
  hash.update("]]");
  return hash.digest("hex");
}

export function requestFingerprints(model: AgentModel, context: ModelStreamContext, configurationIdentity?: string) {
  return {
    fixedFingerprint: fixedRequestFingerprint(model, context, configurationIdentity),
    messageFingerprints: context.messages.map(messageFingerprint)
  };
}

export function anchoredRequestTokens(anchor: SessionUsageAnchor | undefined, model: AgentModel, context: ModelStreamContext, configurationIdentity?: string): number | undefined {
  if (!anchor) return undefined;
  if (context.messages.length < anchor.messageFingerprints.length) return undefined;
  if (fixedRequestFingerprint(model, context, configurationIdentity) !== anchor.fixedFingerprint) return undefined;
  for (let index = 0; index < anchor.messageFingerprints.length; index += 1) {
    if (anchor.messageFingerprints[index] !== messageFingerprint(context.messages[index]!)) return undefined;
  }
  return anchor.inputTokens + estimateMessageTokens(context.messages.slice(anchor.messageFingerprints.length));
}
