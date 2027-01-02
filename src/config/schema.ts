import { appshotsSettingsSchema } from "../computer/appshotsProtocol.js";
import { computerSettingsSchema } from "../computer/protocol.js";
import { z } from "zod";
import { LEGACY_PROVIDER_TYPES } from "../ai/providerRules.js";
import { acpConfigSchema } from "../acp/config.js";
export { acpConfigSchema, type AcpConfig } from "../acp/config.js";
import { DEFAULT_PROJECT_SKILL_PATHS } from "../extensions/skillRoots.js";
import {
  activityDataResidencySchema,
  activitySettingsSchema,
  type ActivityDataResidency,
  type ActivitySettings,
  defaultActivitySettings
} from "../activity/settings.js";
import {
  memoryPolicySchema,
  type MemoryPolicy
} from "../personalization/index.js";
import { GLOBAL_CONFIG_FORMAT, GLOBAL_CONFIG_VERSION } from "./format.js";

const agentSchema = z.object({
  rtkEnabled: z.boolean().default(true),
  toolExecutionMode: z.enum(["direct", "code_mode"]).default("code_mode"),
  softStepLimit: z.number().int().min(1).max(100_000).default(32),
  hardStepLimit: z.number().int().min(1).max(100_000).default(96),
  maxToolCalls: z.number().int().min(1).max(100_000).optional(),
  maxRepeatedActions: z.number().int().min(1).max(32).optional(),
  maxConcurrentTools: z.number().int().min(1).max(32).default(4),
  maxQueuedToolCalls: z.number().int().min(1).max(1_024).default(64)
}).strict().default({
  rtkEnabled: true,
  toolExecutionMode: "code_mode",
  softStepLimit: 32,
  hardStepLimit: 96,
  maxConcurrentTools: 4,
  maxQueuedToolCalls: 64
});

const permissionSchema = z.object({
  mode: z.enum(["ask", "read-only", "auto", "full-access"]).default("full-access"),
  allowTools: z.array(z.string()).default(["Read", "Glob", "Grep", "WebSearch"]),
  allowPaths: z.array(z.string()).default([]),
  denyPaths: z.array(z.string()).default([".env", ".ssh/"]),
  criticalAlwaysAsk: z.boolean().default(true)
}).prefault({
  mode: "full-access",
  allowTools: ["Read", "Glob", "Grep", "WebSearch"],
  allowPaths: [],
  denyPaths: [".env", ".ssh/"],
  criticalAlwaysAsk: true
});

const capabilityDefaultSelectionSchema = z.enum(["auto", "all", "none"]);

export const compactionSchema = z.object({
  enabled: z.boolean().default(true),
  reserveTokens: z.number().int().min(256).max(262_144).optional(),
  triggerPercent: z.number().min(0.5).max(0.95).optional(),
  keepRecentTokens: z.number().int().min(256).max(1_000_000).optional(),
  keepRecentMessages: z.number().int().min(1).max(500).optional(),
  maxSummaryTokens: z.number().int().min(256).max(32_768).default(4_096),
  summaryModel: z.string().trim().min(1).max(128).optional()
}).default({
  enabled: true,
  reserveTokens: undefined,
  triggerPercent: undefined,
  keepRecentTokens: undefined,
  keepRecentMessages: undefined,
  maxSummaryTokens: 4_096,
  summaryModel: undefined
});

export const skillExtractionSchema = z.object({
  enabled: z.boolean().default(true),
  minToolCalls: z.number().int().min(1).max(100).default(5)
}).default({ enabled: true, minToolCalls: 5 });


export const chatResponseSettingsSchema = z.object({
  streaming: z.boolean().optional(),
  showTokenUsage: z.boolean().optional(),
  markdown: z.boolean().optional(),
  singleDollarMath: z.boolean().optional(),
  collapseThinking: z.boolean().optional(),
  toolDetailExpansion: z.enum(["auto", "always", "never"]).optional(),
  showEditDiffPreview: z.boolean().optional(),
  openLinksInBrowser: z.boolean().optional()
}).strict();
export type ChatResponseSettings = z.infer<typeof chatResponseSettingsSchema>;

export const chatParamsSchema = z.object({
  response: chatResponseSettingsSchema.optional(),
  hashlineEdit: z.boolean().optional(),
  /** 关闭后只保留普通助手：不注入情绪、疲劳、自拍、旅行和人格成长。 */
  companionEnabled: z.boolean().default(true),
  cacheMarkers: z.boolean().default(true),
  temperature: z.number().min(0).max(2).optional(),
  maxOutputTokens: z.number().int().min(256).max(131_072).optional(),
  defaultToolSelection: capabilityDefaultSelectionSchema.default("auto"),
  defaultSkillSelection: capabilityDefaultSelectionSchema.default("auto"),
  skillExtraction: skillExtractionSchema
}).prefault({
  companionEnabled: true,
  cacheMarkers: true,
  temperature: undefined,
  maxOutputTokens: undefined,
  defaultToolSelection: "auto",
  defaultSkillSelection: "auto",
  skillExtraction: { enabled: true, minToolCalls: 5 }
});

const identityPolicySchema = z.object({
  enabled: z.boolean().default(true),
  userEnabled: z.boolean().default(true)
}).strict().default({ enabled: true, userEnabled: true });

export type IdentityPolicy = z.infer<typeof identityPolicySchema>;

function isValidTimeZone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone });
    return true;
  } catch { return false; }
}

export const heartbeatConfigSchema = z.object({
  enabled: z.boolean().default(false),
  intervalMinutes: z.number().int().min(1).max(1_440).default(30),
  activeHoursStart: z.number().int().min(0).max(23).default(8),
  activeHoursEnd: z.number().int().min(0).max(23).default(23),
  timezone: z.string().trim().min(1).max(100).refine(isValidTimeZone, "Heartbeat timezone must be a valid IANA time zone.").optional()
}).default({
  enabled: false,
  intervalMinutes: 30,
  activeHoursStart: 8,
  activeHoursEnd: 23
});

const contextSchema = z.object({
  maxInputTokens: z.number().int().min(2_048).max(2_000_000).optional(),
  maxTurnToolResultBytes: z.number().int().min(1_024).max(16 * 1024 * 1024).default(128 * 1024),
  instructionsMaxBytes: z.number().int().min(1_024).max(131_072).default(32 * 1024),
  compaction: compactionSchema,
  identity: identityPolicySchema,
  memory: memoryPolicySchema
}).strict().prefault({
  maxTurnToolResultBytes: 128 * 1024,
  instructionsMaxBytes: 32 * 1024,
  compaction: { enabled: true, reserveTokens: undefined, triggerPercent: undefined, keepRecentTokens: undefined, keepRecentMessages: undefined, maxSummaryTokens: 4_096, summaryModel: undefined },
  identity: { enabled: true, userEnabled: true },
  memory: {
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
    embeddingModel: { kind: "local", model: "multilingual-e5-small" },
    similarityThreshold: 0.8,
    maxRecalled: 5
  }
});

const extensionIdSchema = z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/u);

export const modelProviderSchema = extensionIdSchema;

export const providerProtocolSchema = z.enum(["anthropic", "openai-compatible"]);
export const reasoningEffortSchema = z.enum(["minimal", "low", "medium", "high", "xhigh", "max"]);
export const thinkingLevelSchema = z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
export const modelApiBackendSchema = extensionIdSchema;

export const modelCompatibilitySchema = z.object({
  supportsDeveloperRole: z.boolean().optional(),
  supportsReasoning: z.boolean().optional(),
  supportsVision: z.boolean().optional(),
  maxTokensField: z.enum(["max_tokens", "max_completion_tokens"]).optional()
});

export const thinkingLevelMapSchema = z.record(z.string(), z.string().min(1).nullable()).superRefine((map, context) => {
  for (const key of Object.keys(map)) {
    if (!thinkingLevelSchema.options.includes(key as z.infer<typeof thinkingLevelSchema>)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: [key],
        message: `Unknown thinking level: ${key}.`
      });
    }
  }
});

const modelCapabilitiesSchema = z.object({
  tools: z.boolean().optional(),
  parallelToolCalls: z.boolean().optional(),
  reasoning: z.boolean().optional(),
  reasoningStream: z.boolean().optional(),
  reasoningSummary: z.boolean().optional(),
  vision: z.boolean().optional(),
  audio: z.boolean().optional(),
  streaming: z.boolean().optional(),
  serviceTiers: z.array(z.enum(["priority"])).optional()
});

export const modelProfileSchema = z.object({
  capabilities: modelCapabilitiesSchema.optional(),
  showInPicker: z.boolean().optional(),
  contextWindow: z.number().int().min(4_096).max(2_000_000).optional(),
  maxInputTokens: z.number().int().min(2_048).max(2_000_000).optional(),
  maxOutputTokens: z.number().int().min(1).max(2_000_000).optional(),
  thinkingLevelMap: thinkingLevelMapSchema.optional()
}).strict();

const thinkingSchema = z.object({
  enabled: z.boolean().default(true),
  effort: reasoningEffortSchema.default("medium")
}).default({ enabled: true, effort: "medium" });

export const providerEmbeddingModelSchema = z.object({
  id: z.string().trim().min(1).max(256),
  displayName: z.string().trim().min(1).max(256),
  dimensions: z.number().int().min(1).max(65_536).optional(),
  recommendedThreshold: z.number().min(0).max(1).optional()
}).strict();

const providerConfigObjectSchema = z.object({
  type: modelProviderSchema,
  acp: acpConfigSchema.optional(),
  enabled: z.boolean().optional(),
  displayName: z.string().trim().min(1).max(80).optional(),
  icon: z.string().trim().min(1).max(64).optional(),
  protocol: providerProtocolSchema.optional(),
  baseUrl: z.string().url().optional(),
  apiKey: z.string().min(1).optional(),
  apiKeyEnv: z.string().min(1).optional(),
  requiresApiKey: z.boolean().optional(),
  modelsRequiresApiKey: z.boolean().optional(),
  authMode: z.enum(["api-key", "bearer", "oauth-bearer"]).optional(),
  oauth: z.object({
    provider: extensionIdSchema,
    refreshToken: z.string().min(1).optional(),
    expiresAt: z.number().int().positive(),
    accountId: z.string().min(1).optional()
  }).optional(),
  timeoutMs: z.number().int().min(1_000).max(600_000).optional(),
  retry: z.object({
    maxAttempts: z.number().int().min(1).max(6).default(3),
    initialDelayMs: z.number().int().min(0).max(30_000).default(250),
    maxDelayMs: z.number().int().min(0).max(120_000).default(4_000)
  }).optional(),
  modelsEndpoint: z.string().url().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  apiBackend: modelApiBackendSchema.optional(),
  compatibility: modelCompatibilitySchema.optional(),
  applyPatchProtocol: z.enum(["openai-structured", "off"]).optional(),
  modelProfiles: z.record(z.string().trim().min(1).max(240), modelProfileSchema).optional(),
  dataResidency: activityDataResidencySchema.optional(),
  embeddingModels: z.array(providerEmbeddingModelSchema).max(64).optional()
}).superRefine((provider, context) => {
  if (provider.type === "acp" && !provider.acp) context.addIssue({ code: z.ZodIssueCode.custom, path: ["acp"], message: "ACP requires a launch command." });
  const embeddingIds = new Set<string>();
  for (const [index, model] of (provider.embeddingModels ?? []).entries()) {
    if (embeddingIds.has(model.id)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["embeddingModels", index, "id"],
        message: `Duplicate embedding model id: ${model.id}`
      });
    }
    embeddingIds.add(model.id);
  }
  if (provider.type === "openai-compatible" && !provider.baseUrl) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["baseUrl"],
      message: "openai-compatible requires a provider baseUrl."
    });
  }
  if (provider.authMode === "oauth-bearer" && !provider.oauth) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["oauth"],
      message: "oauth-bearer requires OAuth refresh metadata."
    });
  }
  if (provider.oauth?.provider === "claude-code" && provider.type !== "claude-subscription") {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["type"],
      message: "Claude OAuth credentials require the claude-subscription provider."
    });
  }
  if (provider.oauth?.provider === "openai-codex" && provider.type !== "openai-codex") {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["type"],
      message: "Codex OAuth credentials require the openai-codex provider."
    });
  }
});

const providerConfigSchema = z.preprocess((value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  const legacy = typeof record.type === "string" ? LEGACY_PROVIDER_TYPES[record.type] : undefined;
  if (!legacy) return value;
  return { ...record, type: legacy.type, apiBackend: record.apiBackend ?? legacy.apiBackend };
}, providerConfigObjectSchema);

const modelPricingSchema = z.object({
  inputPerMillionTokens: z.number().nonnegative().optional(),
  outputPerMillionTokens: z.number().nonnegative().optional(),
  cacheReadPerMillionTokens: z.number().nonnegative().optional(),
  cacheWritePerMillionTokens: z.number().nonnegative().optional()
});

const mcpServerSchema = z.object({
  exposure: z.enum(["direct", "codemode", "deferred", "hidden"]).optional(),
  toolExposure: z.record(z.string().min(1).regex(/^[^*]+\*?$|^\*$/u), z.enum(["direct", "codemode", "deferred", "hidden"])).optional(),
  toolContracts: z.record(z.string(), z.literal("file-change-v1")).optional(),
  id: z.string().uuid().optional(),
  description: z.string().trim().max(2_000).optional(),
  type: z.enum(["stdio", "http"]).optional(),
  transportProtocol: z.enum(["streamable-http", "sse"]).optional(),
  command: z.string().min(1).optional(),
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).optional(),
  credentialRefs: z.object({
    env: z.record(z.string(), z.string().min(1).max(512)).optional(),
    headers: z.record(z.string(), z.string().min(1).max(512)).optional()
  }).optional(),
  cwd: z.string().min(1).optional(),
  stderr: z.enum(["ignore", "inherit", "pipe"]).default("ignore"),
  url: z.string().url().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  oauth: z.object({
    clientId: z.string().trim().min(1).max(2_000).optional(),
    scopes: z.array(z.string().trim().min(1).max(200)).max(32).optional(),
    redirectPort: z.number().int().min(1024).max(65535).optional()
  }).optional(),
  startupTimeoutMs: z.number().int().min(1_000).max(600_000).optional(),
  timeoutMs: z.number().int().min(1_000).max(600_000).optional(),
  enabled: z.boolean().default(true)
}).superRefine((server, context) => {
  const transport = server.type ?? (server.url ? "http" : "stdio");
  if (server.oauth && transport !== "http") context.addIssue({ code: z.ZodIssueCode.custom, path: ["oauth"], message: "MCP OAuth 仅适用于 HTTP 服务。" });
  if (server.oauth && [...Object.keys(server.headers ?? {}), ...Object.keys(server.credentialRefs?.headers ?? {})].some((key) => key.toLowerCase() === "authorization")) context.addIssue({ code: z.ZodIssueCode.custom, path: ["headers"], message: "OAuth 与 Authorization 请求头不能同时配置。" });
  if (transport === "stdio" && !server.command) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["command"], message: "stdio MCP server requires a command" });
  }
  if (transport === "http" && !server.url) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["url"], message: "http MCP server requires a url" });
  }
});

export const defaultSubagentAllowedTools = [
  "Read",
  "Glob",
  "Grep",
  "Write",
  "Edit",
  "Bash"
] as const;

const subagentToolNameSchema = z.enum(defaultSubagentAllowedTools);

const skillActivationMapSchema = z.record(z.string(), z.boolean()).superRefine((value, context) => {
  if (Object.keys(value).length > 512) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Skill 开关数量不能超过 512。" });
  }
});

const skillProjectOverridesSchema = z.record(z.string(), skillActivationMapSchema).superRefine((value, context) => {
  if (Object.keys(value).length > 64) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "Skill 项目覆盖数量不能超过 64。" });
  }
});

const extensionsSchema = z.object({
  mcp: z.record(z.string(), mcpServerSchema).default({}),
  skills: z.array(z.string().trim().min(1)).max(32).default([...DEFAULT_PROJECT_SKILL_PATHS]),
  skillDefaults: skillActivationMapSchema.default({}),
  skillProjectOverrides: skillProjectOverridesSchema.default({}),
  plugins: z.array(z.string().trim().min(1)).max(32).default([]),
  globalPlugins: z.array(z.string().trim().min(1)).max(32).default([]),
  subagent: z.object({
    enabled: z.boolean().default(false),
    runtime: z.enum(["auto", "builtin", "codex", "claude-code", "acp"]).optional(),
    providerAlias: z.string().trim().min(1).optional(),
    maxSteps: z.number().int().min(1).max(100_000).optional(),
    maxOutputTokens: z.number().int().min(256).max(32_768).default(8_000),
    maxConcurrentSubagents: z.number().int().min(1).max(8).default(2),
    maxPendingSubagents: z.number().int().min(0).max(128).default(16),
    timeoutMs: z.number().int().min(1_000).max(2_147_483_647).optional(),
    inactivityTimeoutMs: z.number().int().min(1_000).max(2_147_483_647).default(300_000),
    model: z.string().min(1).optional(),
    maxCostUsd: z.number().positive().max(100).optional(),
    allowedTools: z.array(subagentToolNameSchema).min(1).default([...defaultSubagentAllowedTools]),
    agentPaths: z.array(z.string().trim().min(1)).max(32).default([".biny/agents"])
  }).prefault({
    enabled: false,
    maxSteps: undefined,
    maxOutputTokens: 8_000,
    maxConcurrentSubagents: 2,
    maxPendingSubagents: 16,
    timeoutMs: undefined,
    inactivityTimeoutMs: 300_000,
    model: undefined,
    maxCostUsd: undefined,
    allowedTools: [...defaultSubagentAllowedTools],
    agentPaths: [".biny/agents"]
  })
}).prefault({
  mcp: {},
  skills: [".agents/skills", ".biny/skills"],
  skillDefaults: {},
  skillProjectOverrides: {},
  plugins: [],
  globalPlugins: [],
  subagent: {
    enabled: false,
    maxSteps: undefined,
    maxOutputTokens: 8_000,
    maxConcurrentSubagents: 2,
    maxPendingSubagents: 16,
    timeoutMs: undefined,
    inactivityTimeoutMs: 300_000,
    model: undefined,
    maxCostUsd: undefined,
    allowedTools: [...defaultSubagentAllowedTools],
    agentPaths: [".biny/agents"]
  }
});

const imageGenSchema = z.object({
  model: z.string().trim().max(240).optional(),
  localModel: z.string().trim().max(240).optional(),
  aspectRatio: z.string().trim().max(32).optional()
}).default({ model: undefined, localModel: undefined, aspectRatio: undefined });

const redactionSchema = z.object({
  enabled: z.boolean().default(false)
}).default({ enabled: false });

const webSearchSchema = z.object({
  provider: z.enum(["google", "xiaohongshu"]).default("google"),
  visibleBrowsing: z.boolean().default(false),
  timeoutMs: z.number().int().min(1_000).max(60_000).default(10_000),
  maxResults: z.number().int().min(1).max(10).default(5)
}).default({
  provider: "google",
  visibleBrowsing: false,
  timeoutMs: 10_000,
  maxResults: 5
});

const webCookiesSchema = z.object({
  enabled: z.boolean().default(false),
  path: z.string().min(1).optional()
}).default({ enabled: false, path: undefined });

const webFetchSchema = z.object({
  enabled: z.boolean().default(false),
  timeoutMs: z.number().int().min(1_000).max(120_000).default(15_000),
  maxBytes: z.number().int().min(1_024).max(32 * 1024 * 1024).default(2 * 1024 * 1024),
  maxRedirects: z.number().int().min(0).max(10).default(5),
  allowPrivateNetwork: z.boolean().default(false)
}).default({
  enabled: false,
  timeoutMs: 15_000,
  maxBytes: 2 * 1024 * 1024,
  maxRedirects: 5,
  allowPrivateNetwork: false
});

const hookSchema = z.object({
  command: z.string().min(1),
  tools: z.array(z.string().min(1)).max(32).default([]),
  extensions: z.array(z.string().min(1).startsWith(".")).max(32).default([]),
  timeoutMs: z.number().int().min(1_000).max(600_000).default(60_000)
});

const hooksSchema = z.object({
  beforeTool: z.array(hookSchema).max(16).default([]),
  afterTool: z.array(hookSchema).max(16).default([])
}).prefault({ beforeTool: [], afterTool: [] });

const sandboxSchema = z.object({
  mode: z.enum(["off", "workspace-write"]).default("off"),
  allowNetwork: z.boolean().default(true)
}).default({ mode: "off", allowNetwork: true });

const checkpointsSchema = z.object({
  enabled: z.boolean().default(true)
}).default({ enabled: true });

const diagnosticsSchema = z.object({
  enabled: z.boolean().default(false),
  autoDetect: z.boolean().default(false),
  autoDetectTimeoutMs: z.number().int().min(1_000).max(600_000).default(120_000),
  maxOutputBytes: z.number().int().min(256).max(1024 * 1024).default(8 * 1024),
  commands: z.array(z.object({
    extensions: z.array(z.string().min(1).startsWith(".")).min(1).max(16),
    command: z.string().min(1),
    timeoutMs: z.number().int().min(1_000).max(600_000).default(120_000)
  })).max(8).default([])
}).prefault({
  enabled: false,
  autoDetect: false,
  autoDetectTimeoutMs: 120_000,
  maxOutputBytes: 8 * 1024,
  commands: []
});

/** Go 后端逐模块迁移的开关。总开关和模块开关都打开才走 Go，否则使用 TypeScript 实现。 */
const goBackendSchema = z.object({
  enabled: z.boolean().default(false),
  modules: z.object({
    usageScan: z.boolean().default(false),
    workspaceScan: z.boolean().default(false),
    /** 会话搜索索引的行由 Go 计算。算出的行写进索引，关闭开关后仍会被读到。 */
    searchProjection: z.boolean().default(false),
    /**
     * Read 工具读本机文件的一页由 Go 完成。没有这一项等同于 false；写成可选是为了默认配置的形状不变，
     * 关闭时不写进配置文件。
     */
    readPage: z.boolean().optional(),
    /** 单个会话文件的摘要由 Go 计算。摘要写进目录的持久缓存，关闭开关后仍会被读到。写成可选的原因与 readPage 相同。 */
    sessionSummary: z.boolean().optional(),
    /** biny session messages 的一页由 Go 找出来源行。写成可选的原因与 readPage 相同。 */
    sessionMessages: z.boolean().optional()
  }).default({ usageScan: false, workspaceScan: false, searchProjection: false }),
  /** 相对路径以 Biny 安装根目录为准；未设置时使用其中的 out/native/biny-server。 */
  binaryPath: z.string().trim().min(1).optional()
}).default({ enabled: false, modules: { usageScan: false, workspaceScan: false, searchProjection: false }, binaryPath: undefined });

const webSchema = z.object({
  search: webSearchSchema,
  fetch: webFetchSchema,
  cookies: webCookiesSchema
}).prefault({
  search: {
    provider: "google",
    visibleBrowsing: false,
    timeoutMs: 10_000,
    maxResults: 5
  },
  fetch: {
    enabled: false,
    timeoutMs: 15_000,
    maxBytes: 2 * 1024 * 1024,
    maxRedirects: 5,
    allowPrivateNetwork: false
  },
  cookies: { enabled: false, path: undefined }
});

const modelThinkingSchema = z.object({
  efforts: z.array(reasoningEffortSchema).min(1).default(["high", "max"]),
  defaultEffort: reasoningEffortSchema.default("high"),
  mapping: z.partialRecord(reasoningEffortSchema, z.string().min(1)).optional(),
  budgetTokens: z.partialRecord(reasoningEffortSchema, z.number().int().min(256).max(131_072)).optional()
}).superRefine((thinking, context) => {
  if (!thinking.efforts.includes(thinking.defaultEffort)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["defaultEffort"],
      message: "defaultEffort must be included in efforts."
    });
  }
});

export const modelLimitsSchema = z.object({
  maxInputTokens: z.number().int().min(2_048).max(2_000_000).optional(),
  reasoningReserveTokens: z.number().int().min(0).max(131_072).optional(),
  toolSchemaReserveTokens: z.number().int().min(0).max(131_072).optional(),
  systemPromptReserveTokens: z.number().int().min(0).max(131_072).optional(),
  protocolSafetyMarginTokens: z.number().int().min(0).max(131_072).optional()
}).strict();

const modelAliasSchema = z.object({
  provider: z.string().min(1),
  model: z.string().min(1),
  dataResidency: activityDataResidencySchema.optional(),
  displayName: z.string().min(1).optional(),
  description: z.string().min(1).optional(),
  supportsTools: z.boolean().optional(),
  capabilities: modelCapabilitiesSchema.optional(),
  contextWindow: z.number().int().min(4_096).max(2_000_000).optional(),
  maxInputTokens: z.number().int().min(2_048).max(2_000_000).optional(),
  maxOutputTokens: z.number().int().min(1).max(2_000_000).optional(),
  limits: modelLimitsSchema.optional(),
  apiBackend: modelApiBackendSchema.optional(),
  baseUrl: z.string().url().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  compatibility: modelCompatibilitySchema.optional(),
  thinkingLevelMap: thinkingLevelMapSchema.optional(),
  reasoning: modelThinkingSchema.optional(),
  pricing: modelPricingSchema.optional()
});

const canonicalConfigSchema = z.object({
  format: z.literal(GLOBAL_CONFIG_FORMAT),
  configVersion: z.literal(GLOBAL_CONFIG_VERSION),
  needsEmbeddingRebuild: z.boolean().default(false),
  defaultModel: z.string().min(1),
  toolModel: z.string().trim().min(1).max(240).optional(),
  /** 后台任务使用工具模型时的思考强度；未设置等同 least。 */
  toolModelThinking: z.enum(["least", "medium", "high", "model"]).optional(),
  visionModel: z.string().trim().min(1).max(240).optional(),
  visionModelEnabled: z.boolean().optional(),
  providers: z.record(z.string(), providerConfigSchema),
  credentialRevisions: z.record(z.string(), z.string().min(1).max(128)).optional(),
  models: z.record(z.string(), modelAliasSchema),
  thinking: thinkingSchema,
  agent: agentSchema,
  heartbeat: heartbeatConfigSchema,
  permission: permissionSchema,
  workspace: z.object({
    ignore: z.array(z.string())
  }),
  activity: activitySettingsSchema,
  appshots: appshotsSettingsSchema.default({ hotkey: "", target: "current" }),
  computer: computerSettingsSchema.prefault({ enabled: true, previewEnabled: true, actionLogging: true, strictApproval: false, apps: [] }),
  context: contextSchema,
  chat: chatParamsSchema,
  diagnostics: diagnosticsSchema,
  checkpoints: checkpointsSchema,
  sandbox: sandboxSchema,
  hooks: hooksSchema,
  web: webSchema,
  imageGen: imageGenSchema,
  telemetry: z.object({
    enabled: z.boolean().default(false),
    recordInputs: z.boolean().default(false),
    recordOutputs: z.boolean().default(false)
  }).default({ enabled: false, recordInputs: false, recordOutputs: false }),
  redaction: redactionSchema,
  goBackend: goBackendSchema,
  extensions: extensionsSchema
}).strict().superRefine((config, context) => {
  const activeModel = config.models[config.defaultModel];
  if (!activeModel) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["defaultModel"],
      message: `Unknown default model alias: ${config.defaultModel}`
    });
  }

  for (const [alias, model] of Object.entries(config.models)) {
    const provider = config.providers[model.provider];
    if (!provider) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["models", alias, "provider"],
        message: `Unknown provider alias: ${model.provider}`
      });
      continue;
    }
  }

  for (const field of ["memoryModel", "rewriteModel", "extractModel"] as const) {
    const memoryAlias = config.context.memory[field];
    if (memoryAlias && !config.models[memoryAlias]) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["context", "memory", field],
        message: `Unknown memory model alias: ${memoryAlias}`
      });
    }
  }

  const compactionSummaryAlias = config.context.compaction.summaryModel;
  if (compactionSummaryAlias && !config.models[compactionSummaryAlias]) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["context", "compaction", "summaryModel"],
      message: `Unknown compaction summary model alias: ${compactionSummaryAlias}`
    });
  }

  const subagentAlias = config.extensions.subagent.model;
  const subagentProviderAlias = config.extensions.subagent.providerAlias;
  if (subagentProviderAlias) {
    const subagentProvider = config.providers[subagentProviderAlias];
    if (config.extensions.subagent.runtime !== "acp" || (subagentProvider && subagentProvider.type !== "acp")
      || (subagentAlias && config.models[subagentAlias]?.provider !== subagentProviderAlias)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["extensions", "subagent", "providerAlias"],
        message: "Subagent provider alias must reference the selected ACP provider." });
    }
  }
  if (subagentAlias && config.extensions.subagent.runtime !== "codex" && config.extensions.subagent.runtime !== "claude-code") {
    const subagentModel = config.models[subagentAlias];
    if (!subagentModel) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["extensions", "subagent", "model"],
        message: `Unknown subagent model alias: ${subagentAlias}`
      });
    } else if (subagentModel.supportsTools === false) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["extensions", "subagent", "model"],
        message: `Subagent model ${subagentAlias} does not support tools.`
      });
    }
  }

  if (config.extensions.subagent.maxCostUsd !== undefined) {
    const budgetAlias = subagentAlias ?? config.defaultModel;
    const pricing = config.models[budgetAlias]?.pricing;
    if (
      pricing?.inputPerMillionTokens === undefined
      || pricing.outputPerMillionTokens === undefined
      || pricing.cacheReadPerMillionTokens === undefined
      || pricing.cacheWritePerMillionTokens === undefined
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["extensions", "subagent", "maxCostUsd"],
        message: `Subagent cost stop thresholds require input, output, cache-read, and cache-write pricing for model ${budgetAlias}.`
      });
    }
  }
});

export const configSchema = z.preprocess(value => {
  const checked = rejectLegacyModelConfig(value);
  if (!checked || typeof checked !== "object" || Array.isArray(checked)) return checked;
  const config = { ...(checked as Record<string, unknown>) };
  delete config.crystal;
  // 未发布的开发构建曾写入 computer.shareMode 与 computer.allowActivation；两项设置已移除，本机配置重新保存后即可删除这段兼容。
  if (config.computer && typeof config.computer === "object" && !Array.isArray(config.computer)) {
    const { shareMode: _shareMode, allowActivation: _allowActivation, ...computer } = config.computer as Record<string, unknown>;
    config.computer = computer;
  }
  const activity = config.activity as Record<string, unknown> | undefined;
  if (!activity || typeof activity !== "object" || typeof activity.appshotHotkey !== "string") return config;
  const { appshotHotkey, ...remaining } = activity;
  return { ...config, activity: remaining, appshots: config.appshots ?? { hotkey: appshotHotkey, target: "current" } };
}, canonicalConfigSchema);

export type AgentConfig = z.infer<typeof canonicalConfigSchema>;
export type CompactionConfig = AgentConfig["context"]["compaction"];
export type ChatParamsConfig = AgentConfig["chat"];
export type ModelProvider = z.infer<typeof modelProviderSchema>;
export type ProviderConfig = z.infer<typeof providerConfigSchema>;
export type ModelProfile = z.infer<typeof modelProfileSchema>;
export type ModelAliasConfig = z.infer<typeof modelAliasSchema>;
export type ReasoningEffort = z.infer<typeof reasoningEffortSchema>;
export type ThinkingLevel = z.infer<typeof thinkingLevelSchema>;
export type ThinkingLevelMap = z.infer<typeof thinkingLevelMapSchema>;
export type ModelApiBackend = z.infer<typeof modelApiBackendSchema>;
export type ModelCompatibility = z.infer<typeof modelCompatibilitySchema>;
export type ModelThinkingConfig = z.infer<typeof modelThinkingSchema>;
export type ModelPricing = z.infer<typeof modelPricingSchema>;
export type ModelLimits = z.infer<typeof modelLimitsSchema>;
export type McpServerConfig = z.infer<typeof mcpServerSchema>;
export type HookConfig = z.infer<typeof hookSchema>;
export type HooksConfig = z.infer<typeof hooksSchema>;
export type SandboxConfig = z.infer<typeof sandboxSchema>;
export type GoBackendConfig = z.infer<typeof goBackendSchema>;
export type DiagnosticsConfig = z.infer<typeof diagnosticsSchema>;
export type WebFetchConfig = z.infer<typeof webFetchSchema>;
export type WebSearchConfig = z.infer<typeof webSearchSchema>;
export type WebCookiesConfig = z.infer<typeof webCookiesSchema>;
export type { ActivityDataResidency, ActivitySettings, MemoryPolicy };

const defaultWorkspaceIgnore = [
  "node_modules",
  ".git",
  "dist",
  "build",
  ".env",
  ".biny",
  ".agent",
  ".DS_Store",
  "PROJECT_DESCRIPTION.local.md",
  "TODO.local.md",
  "ARCHITECTURE.local.md"
];

export const defaultConfig: AgentConfig = {
  format: GLOBAL_CONFIG_FORMAT,
  configVersion: GLOBAL_CONFIG_VERSION,
  needsEmbeddingRebuild: false,
  appshots: { hotkey: "", target: "current" },
  computer: { enabled: true, previewEnabled: true, actionLogging: true, strictApproval: false, apps: [] },
  defaultModel: "deepseek-v4-flash",
  toolModel: undefined,
  providers: {
    deepseek: {
      type: "deepseek",
      baseUrl: "https://api.deepseek.com",
      apiKeyEnv: "DEEPSEEK_API_KEY"
    }
  },
  models: {
    "deepseek-v4-flash": {
      provider: "deepseek",
      model: "deepseek-v4-flash",
      displayName: "DeepSeek V4 Flash",
      description: "Fast and affordable model for everyday work.",
      supportsTools: true,
      capabilities: { tools: true, reasoning: true, streaming: true },
      thinkingLevelMap: { off: "none", low: "low", high: "high", max: "max" },
      reasoning: { efforts: ["low", "high", "max"], defaultEffort: "high", mapping: { low: "low", high: "high", max: "max" } }
    },
    "deepseek-v4-pro": {
      provider: "deepseek",
      model: "deepseek-v4-pro",
      displayName: "DeepSeek V4 Pro",
      description: "Frontier model for complex coding, research, and real-world work.",
      supportsTools: true,
      capabilities: { tools: true, reasoning: true, streaming: true },
      thinkingLevelMap: { off: "none", high: "high", max: "max" },
      reasoning: { efforts: ["high", "max"], defaultEffort: "high", mapping: { high: "high", max: "max" } }
    }
  },
  thinking: { enabled: true, effort: "medium" },
  agent: {
    rtkEnabled: true,
    toolExecutionMode: "code_mode",
    softStepLimit: 32,
    hardStepLimit: 96,
    maxConcurrentTools: 4,
    maxQueuedToolCalls: 64
  },
  heartbeat: { enabled: false, intervalMinutes: 30, activeHoursStart: 8, activeHoursEnd: 23 },
  permission: {
    mode: "full-access",
    allowTools: ["Read", "Glob", "Grep", "WebSearch"],
    allowPaths: [],
    denyPaths: [".env", ".ssh/"],
    criticalAlwaysAsk: true
  },
  workspace: {
    ignore: defaultWorkspaceIgnore
  },
  activity: defaultActivitySettings,
  chat: { companionEnabled: true, cacheMarkers: true, temperature: undefined, maxOutputTokens: undefined, defaultToolSelection: "auto", defaultSkillSelection: "auto", skillExtraction: { enabled: true, minToolCalls: 5 } },
  checkpoints: { enabled: true },
  sandbox: { mode: "off", allowNetwork: true },
  hooks: { beforeTool: [], afterTool: [] },
  diagnostics: {
    enabled: false,
    autoDetect: false,
    autoDetectTimeoutMs: 120_000,
    maxOutputBytes: 8 * 1024,
    commands: []
  },
  context: {
    maxTurnToolResultBytes: 128 * 1024,
    instructionsMaxBytes: 32 * 1024,
    compaction: { enabled: true, reserveTokens: undefined, triggerPercent: undefined, keepRecentTokens: undefined, keepRecentMessages: undefined, maxSummaryTokens: 4_096, summaryModel: undefined },
    identity: { enabled: true, userEnabled: true },
    memory: {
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
      embeddingModel: { kind: "local", model: "multilingual-e5-small" },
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
    }
  },
  web: {
    search: {
      provider: "google",
      visibleBrowsing: false,
      timeoutMs: 10_000,
      maxResults: 5
    },
    fetch: {
      enabled: false,
      timeoutMs: 15_000,
      maxBytes: 2 * 1024 * 1024,
      maxRedirects: 5,
      allowPrivateNetwork: false
    },
    cookies: { enabled: false, path: undefined }
  },
  imageGen: { model: undefined, localModel: undefined, aspectRatio: undefined },
  telemetry: { enabled: false, recordInputs: false, recordOutputs: false },
  redaction: { enabled: false },
  goBackend: { enabled: false, modules: { usageScan: false, workspaceScan: false, searchProjection: false }, binaryPath: undefined },
  extensions: {
    mcp: {},
    skills: [...DEFAULT_PROJECT_SKILL_PATHS],
    skillDefaults: {},
    skillProjectOverrides: {},
    plugins: [],
    globalPlugins: [],
    subagent: {
      enabled: false,
      maxSteps: undefined,
      maxOutputTokens: 8_000,
      maxConcurrentSubagents: 2,
      maxPendingSubagents: 16,
      timeoutMs: undefined,
      inactivityTimeoutMs: 300_000,
      providerAlias: undefined,
      model: undefined,
      maxCostUsd: undefined,
      allowedTools: [...defaultSubagentAllowedTools],
      agentPaths: [".biny/agents"]
    }
  }
};

const removedModelIds = new Set(["deepseek-chat", "deepseek-reasoner"]);

export function isRemovedModelId(modelId: string): boolean {
  return removedModelIds.has(modelId.toLowerCase());
}

function rejectLegacyModelConfig(value: unknown): unknown {
  if (!isRecord(value)) return value;

  const legacyModel = isRecord(value.model) ? value.model : undefined;
  if (legacyModel && typeof legacyModel.provider === "string" && typeof legacyModel.model === "string") {
    throw new Error(formatRemovedModelConfigPrompt({
      provider: legacyModel.provider,
      model: legacyModel.model,
      reason: "the single `model.provider` / `model.model` configuration shape was removed"
    }));
  }

  const models = isRecord(value.models) ? value.models : {};
  for (const [alias, candidate] of Object.entries(models)) {
    if (!isRecord(candidate) || typeof candidate.model !== "string") continue;
    if (isRemovedModelId(candidate.model) || isRemovedModelId(alias)) {
      throw new Error(formatRemovedModelConfigPrompt({
        alias,
        model: candidate.model,
        reason: `the model ID \`${candidate.model}\` was removed`
      }));
    }
    if ("thinking" in candidate) {
      throw new Error(formatRemovedModelConfigPrompt({
        alias,
        model: candidate.model,
        reason: "the model-level `thinking` field was removed; use `reasoning`"
      }));
    }
  }
  return value;
}

function formatRemovedModelConfigPrompt(details: {
  provider?: string;
  alias?: string;
  model: string;
  reason: string;
}): string {
  const detected = [
    details.provider ? `provider=${JSON.stringify(details.provider)}` : undefined,
    details.alias ? `alias=${JSON.stringify(details.alias)}` : undefined,
    `model=${JSON.stringify(details.model)}`
  ].filter(Boolean).join(", ");
  return [
    "Unsupported model configuration.",
    `Detected: ${detected}.`,
    `Reason: ${details.reason}.`,
    "Biny no longer auto-migrates removed model formats. Update the file manually and retry.",
    "",
    "Required shape:",
    JSON.stringify({
      defaultModel: "coder",
      providers: {
        deepseek: { type: "deepseek", apiKeyEnv: "DEEPSEEK_API_KEY" }
      },
      models: {
        coder: {
          provider: "deepseek",
          model: "deepseek-v4-flash",
          reasoning: { efforts: ["high", "max"], defaultEffort: "high" }
        }
      }
    }, null, 2),
    "",
    "After editing, run `biny doctor` to validate the configuration."
  ].join("\n");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
