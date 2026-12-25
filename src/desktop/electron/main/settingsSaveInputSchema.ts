import { z } from "zod";
import { activitySettingsInputSchema } from "../../../activity/settings.js";
import {
  acpConfigSchema,
  chatParamsSchema,
  compactionSchema,
  modelApiBackendSchema,
  modelCompatibilitySchema,
  modelLimitsSchema,
  modelProfileSchema,
  modelProviderSchema,
  providerProtocolSchema,
  reasoningEffortSchema
} from "../../../config/schema.js";
import { memoryPolicySchema } from "../../../personalization/index.js";

export const idSchema = z.string().min(1).max(240);
export const configRevisionSchema = z.string().min(1).max(200);
const maxModelBatchSize = 2_000;
export const thinkingSchema = z.union([z.literal("off"), reasoningEffortSchema]);
export const modelConfigurationSchema = z.object({
  acp: acpConfigSchema.optional(),
  alias: idSchema,
  displayName: z.string().trim().min(1).max(120),
  providerAlias: idSchema,
  providerType: modelProviderSchema,
  protocol: providerProtocolSchema.optional(),
  model: z.string().trim().min(1).max(240),
  baseUrl: z.string().url().optional(),
  apiKey: z.string().min(1).max(4_000).optional(),
  apiKeyHandle: z.string().uuid().optional(),
  apiKeyEnv: z.string().trim().min(1).max(120).optional(),
  requiresApiKey: z.boolean().optional(),
  supportsTools: z.boolean(),
  supportsThinking: z.boolean().optional(),
  parallelToolCalls: z.boolean().optional(),
  reasoningStream: z.boolean().optional(),
  reasoningSummary: z.boolean().optional(),
  supportsVision: z.boolean().optional(),
  supportsAudio: z.boolean().optional(),
  contextWindow: z.number().int().min(4_096).max(2_000_000).optional(),
  maxInputTokens: z.number().int().min(2_048).max(2_000_000).optional(),
  maxOutputTokens: z.number().int().min(1).max(2_000_000).optional(),
  limits: modelLimitsSchema.optional(),
  apiBackend: modelApiBackendSchema.optional(),
  thinkingLevelMap: z.record(z.string().min(1), z.string().min(1).nullable()).optional(),
  modelProfile: modelProfileSchema.optional(),
  headers: z.record(z.string().min(1).max(200), z.string().max(8_000)).refine((headers) => Object.keys(headers).length <= 64, "自定义请求头最多 64 项。").optional(),
  compatibility: modelCompatibilitySchema.optional(),
  makeDefault: z.boolean().optional()
});
const webSearchSettingsSchema = z.object({
  provider: z.enum(["google", "xiaohongshu"]),
  visibleBrowsing: z.boolean(),
  timeoutMs: z.number().int().min(1_000).max(60_000),
  maxResults: z.number().int().min(1).max(10)
}).strict();
const redactionSettingsSchema = z.object({
  enabled: z.boolean()
}).strict();
const permissionSettingsSchema = z.object({
  mode: z.enum(["ask", "read-only", "auto", "full-access"]),
  allowTools: z.array(idSchema).max(512),
  allowPaths: z.array(z.string().min(1).max(2_000)).max(512),
  denyPaths: z.array(z.string().min(1).max(2_000)).max(512),
  criticalAlwaysAsk: z.boolean()
}).strict();
export const chatPersonalizationSchema = z.object({
  useMemories: z.union([z.literal("inherit"), z.boolean()]),
  contributeMemories: z.union([z.literal("inherit"), z.boolean()])
}).strict();
export const memorySettingsSchema = memoryPolicySchema;
export const identitySettingsSchema = z.object({
  enabled: z.boolean(),
  userEnabled: z.boolean()
}).strict();
export const themePreferenceSchema = z.enum(["system", "light", "dark"]);
export const fontPreferenceSchema = z.object({
  family: z.string().min(1).max(100),
  size: z.number().finite()
}).strict();
export const settingsSaveInputSchema = z.object({
  expectedPreferenceRevision: z.number().int().nonnegative(),
  expectedConfigRevision: configRevisionSchema,
  themePreference: themePreferenceSchema.optional(),
  fontPreference: fontPreferenceSchema.optional(),
  activity: activitySettingsInputSchema.optional(),
  identity: identitySettingsSchema.optional(),
  memory: memorySettingsSchema.nonoptional().optional(),
  compaction: compactionSchema.nonoptional().optional(),
  chatParams: chatParamsSchema.nonoptional().optional(),
  rtkEnabled: z.boolean().optional(),
  toolExecutionMode: z.enum(["direct", "code_mode"]).optional(),
  subagent: z.object({
    enabled: z.boolean(),
    runtime: z.enum(["auto", "builtin", "codex", "claude-code", "acp"]),
    providerAlias: z.string().trim().min(1).optional(),
    model: z.string().trim().min(1).optional()
  }).strict()
    .refine((value) => !value.enabled || value.runtime !== "acp" || !!value.providerAlias || !!value.model,
      { message: "请选择 ACP Provider。", path: ["providerAlias"] })
    .refine((value) => value.runtime === "acp" || value.providerAlias === undefined,
      { message: "Provider alias 仅适用于 ACP。", path: ["providerAlias"] })
    .refine((value) => !value.enabled || value.runtime !== "codex" || !!value.model,
      { message: "请选择子代理模型。", path: ["model"] }).optional(),
  permission: permissionSettingsSchema.optional(),
  webSearch: webSearchSettingsSchema.optional(),
  redaction: redactionSettingsSchema.optional(),
  models: z.object({
    upserts: z.array(modelConfigurationSchema).max(maxModelBatchSize),
    removeAliases: z.array(idSchema).max(maxModelBatchSize),
    customProviders: z.array(z.object({
      alias: idSchema,
      enabled: z.boolean().optional(),
      clearApiKey: z.boolean().optional(),
      displayName: z.string().trim().min(1).max(80).optional(),
      icon: z.string().trim().min(1).max(64).nullable().optional(),
      baseUrl: z.string().url().optional(),
      protocol: providerProtocolSchema.optional(),
      apiBackend: modelApiBackendSchema.optional(),
      apiKey: z.string().min(1).max(4_000).optional(),
      apiKeyHandle: z.string().uuid().optional()
    })).max(64).optional(),
    removeProviderAliases: z.array(idSchema).max(200).optional(),
    providerApiFormats: z.record(idSchema, z.union([modelApiBackendSchema, z.literal("auto")])).optional(),
    toolModel: z.object({ alias: idSchema.optional() }).strict().optional(),
    toolModelThinking: z.enum(["least", "medium", "high", "model"]).optional(),
    visionModel: z.object({ alias: idSchema.optional() }).strict().optional(),
    visionModelEnabled: z.boolean().optional(),
    defaultModel: z.object({ alias: idSchema, thinking: thinkingSchema }).strict().optional(),
    oauthCredentialHandles: z.array(z.string().uuid()).max(20).optional(),
    modelProfiles: z.record(idSchema, z.record(z.string().trim().min(1).max(240), modelProfileSchema)).optional()
  }).strict().optional(),
  skills: z.object({
    globalDefaults: z.record(z.string(), z.boolean()).refine((value) => Object.keys(value).length <= 512, "技能全局开关不能超过 512 项。"),
    projectOverrides: z.record(z.string(), z.boolean()).refine((value) => Object.keys(value).length <= 512, "技能项目开关不能超过 512 项。")
  }).strict().optional(),
  chat: z.object({
    sessionId: idSchema,
    expectedMetadataRevision: configRevisionSchema,
    personalization: chatPersonalizationSchema
  }).strict().optional()
}).strict();
