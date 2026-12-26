import { z } from "zod";
import { defaultEmbeddingModelRef, localEmbeddingModelIds, type EmbeddingModelRef } from "../llm/embedding/types.js";

export const embeddingModelRefSchema: z.ZodType<EmbeddingModelRef> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("auto") }).strict(),
  z.object({
    kind: z.literal("local"),
    model: z.enum(localEmbeddingModelIds)
  }).strict(),
  z.object({
    kind: z.literal("provider"),
    provider: z.string().min(1),
    model: z.string().min(1)
  }).strict()
]);

const rawMemoryPolicySchema = z.object({
  enabled: z.boolean().optional(),
  useMemories: z.boolean().default(true),
  generateMemories: z.boolean().default(true),
  queryRewrite: z.boolean().default(true),
  /** 对话是否使用屏幕活动得来的记忆。 */
  activityInChats: z.boolean().default(true),
  /** 召回时查找哪里的记忆；mcp 使用 mcpServer 指定的 MCP 服务器，不再从对话提取本地记忆。 */
  source: z.enum(["builtin", "mcp"]).default("builtin"),
  mcpServer: z.string().min(1).optional(),
  memoryModel: z.string().min(1).optional(),
  rewriteModel: z.string().min(1).optional(),
  extractModel: z.string().min(1).optional(),
  embeddingModel: embeddingModelRefSchema.optional(),
  // 默认本地嵌入模型 multilingual-e5-small 推荐 0.8；0.1 会把几乎每条记忆都判为命中。
  similarityThreshold: z.number().min(0).max(1).default(0.8),
  maxRecalled: z.number().int().min(1).max(20).default(5),
  sleepEnabled: z.boolean().default(true),
  sleepTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/u).default("03:00"),
  archiveRetentionDays: z.number().int().min(1).max(3650).default(30),
  temporaryTtl: z.number().int().min(1).max(3650).default(30),
  similarityMergeThreshold: z.number().min(0).max(1).default(0.95),
  useLlm: z.boolean().default(true),
  llmMergeLow: z.number().min(0).max(1).default(0.75),
  llmBatchSize: z.number().int().min(1).max(100).default(20),
}).strict();

type MemoryPolicyOutput = Omit<z.infer<typeof rawMemoryPolicySchema>, "enabled"> & { enabled: boolean };

export const memoryPolicySchema = z.preprocess(value => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const policy = { ...(value as Record<string, unknown>) };
  delete policy.excludeExternalContext;
  return policy;
}, rawMemoryPolicySchema).transform((policy): MemoryPolicyOutput => ({
  ...policy,
  enabled: policy.enabled ?? (policy.useMemories || policy.generateMemories),
  embeddingModel: policy.embeddingModel ?? { ...defaultEmbeddingModelRef }
})).prefault({
  enabled: true,
  useMemories: true,
  generateMemories: true,
  queryRewrite: true,
  activityInChats: true,
  source: "builtin",
  mcpServer: undefined,
  memoryModel: undefined,
  rewriteModel: undefined,
  extractModel: undefined,
  embeddingModel: { ...defaultEmbeddingModelRef },
  similarityThreshold: 0.8,
  maxRecalled: 5,
  sleepEnabled: true,
  sleepTime: "03:00",
  archiveRetentionDays: 30,
  temporaryTtl: 30,
  similarityMergeThreshold: 0.95,
  useLlm: true,
  llmMergeLow: 0.75,
  llmBatchSize: 20
});

export type MemoryPolicy = MemoryPolicyOutput;

const chatMemorySwitchSchema = z.union([z.literal("inherit"), z.boolean()]);

export const chatPersonalizationOverrideSchema = z.object({
  useMemories: chatMemorySwitchSchema,
  contributeMemories: chatMemorySwitchSchema
}).passthrough().transform(({ useMemories, contributeMemories }) => ({ useMemories, contributeMemories }));

export type ChatPersonalizationOverride = z.infer<typeof chatPersonalizationOverrideSchema>;

export const chatPersonalizationOverridePatchSchema = z.object({
  useMemories: chatMemorySwitchSchema.optional(),
  contributeMemories: chatMemorySwitchSchema.optional()
}).strict();

export const defaultChatPersonalizationOverride: ChatPersonalizationOverride = {
  useMemories: "inherit",
  contributeMemories: "inherit"
};

export type ChatPersonalizationOverridePatch = z.infer<typeof chatPersonalizationOverridePatchSchema>;

export interface ResolvedChatPersonalization {
  memoryEnabled: boolean;
  useMemories: boolean;
  contributeMemories: boolean;
  queryRewrite: boolean;
  memoryModel?: string;
  rewriteModel?: string;
  extractModel?: string;
  embeddingModel?: EmbeddingModelRef;
  similarityThreshold: number;
  maxRecalled: number;
  sleepEnabled: boolean;
  sleepTime: string;
  archiveRetentionDays: number;
}

export interface AgentPersonalizationState {
  memory: MemoryPolicy;
  override: ChatPersonalizationOverride;
  resolved: ResolvedChatPersonalization;
  catalogRevision: string;
  configRevision?: string;
}

export const globalPersonalizationUpdateSchema = z.object({
  memory: memoryPolicySchema.nonoptional().optional()
}).strict();

export type GlobalPersonalizationUpdate = z.infer<typeof globalPersonalizationUpdateSchema>;

export function resolveChatPersonalization(
  memory: MemoryPolicy,
  override: ChatPersonalizationOverride = defaultChatPersonalizationOverride
): ResolvedChatPersonalization {
  const parsedMemory = memoryPolicySchema.parse(memory);
  const parsedOverride = chatPersonalizationOverrideSchema.parse(override);
  return {
    memoryEnabled: parsedMemory.enabled,
    useMemories: parsedMemory.enabled && (parsedOverride.useMemories === "inherit" ? parsedMemory.useMemories : parsedOverride.useMemories),
    contributeMemories: parsedMemory.enabled && (parsedOverride.contributeMemories === "inherit"
      ? parsedMemory.generateMemories
      : parsedOverride.contributeMemories),
    memoryModel: parsedMemory.memoryModel,
    queryRewrite: parsedMemory.queryRewrite,
    rewriteModel: parsedMemory.rewriteModel,
    extractModel: parsedMemory.extractModel,
    embeddingModel: parsedMemory.embeddingModel,
    similarityThreshold: parsedMemory.similarityThreshold,
    maxRecalled: parsedMemory.maxRecalled,
    sleepEnabled: parsedMemory.sleepEnabled,
    sleepTime: parsedMemory.sleepTime,
    archiveRetentionDays: parsedMemory.archiveRetentionDays
  };
}

export function mergeChatPersonalizationOverride(
  current: ChatPersonalizationOverride,
  patch: ChatPersonalizationOverridePatch
): ChatPersonalizationOverride {
  const parsedPatch = chatPersonalizationOverridePatchSchema.parse(patch);
  return chatPersonalizationOverrideSchema.parse({
    ...current,
    useMemories: parsedPatch.useMemories === undefined ? current.useMemories : parsedPatch.useMemories,
    contributeMemories: parsedPatch.contributeMemories === undefined
      ? current.contributeMemories
      : parsedPatch.contributeMemories
  });
}

export function memoryPolicyPatch(action: string | undefined): ChatPersonalizationOverridePatch | undefined {
  if (action === undefined) return undefined;
  if (action === "inherit") return { useMemories: "inherit", contributeMemories: "inherit" };
  if (action === "both") return { useMemories: true, contributeMemories: true };
  if (action === "use") return { useMemories: true, contributeMemories: false };
  if (action === "contribute") return { useMemories: false, contributeMemories: true };
  if (action === "off") return { useMemories: false, contributeMemories: false };
  throw new Error("Usage: /memories [inherit|both|use|contribute|off]");
}

export function formatPersonalizationState({ resolved, override }: Pick<AgentPersonalizationState, "resolved" | "override">): string {
  return [
    `Use memories: ${resolved.useMemories ? "yes" : "no"} (override: ${String(override.useMemories)})`,
    `Contribute memories: ${resolved.contributeMemories ? "yes" : "no"} (override: ${String(override.contributeMemories)})`
  ].join("\n");
}

export function cloneChatPersonalizationOverride(
  override: ChatPersonalizationOverride
): ChatPersonalizationOverride {
  return { ...override };
}
