import { z } from "zod";

export const activityDataResidencySchema = z.enum(["local", "external"]);

/** 默认值表示“当前数据目录下的 activity-records”，读取时按实际数据目录解析，不固定指向主目录。 */
export const defaultActivityDirectory = "~/.biny/agent/activity-records";

export const defaultActivitySettings = {
  enabled: false,
  captureDebounceMs: 4_000,
  heartbeatMs: 120_000,
  idleTimeoutMs: 30_000,
  inputPauseMs: 1_200,
  visualPollMs: 12_000,
  browserPollIntervalMs: 12_000,
  jpegQuality: 55,
  histogramChangeThreshold: 0.05,
  pixelDiffThreshold: 0.02,
  pixelTolerance: 30,
  ocrEnabled: true,
  inputMonitoringEnabled: true,
  ocrLanguages: ["en-US", "zh-Hans", "zh-Hant", "ja"],
  ocrEveryNFrames: 3,
  sensitiveApplications: [
    "com.apple.keychainaccess",
    "com.1password.1password",
    "com.agilebits.onepassword7",
    "org.bitwarden.desktop",
    "com.lastpass.LastPass",
    "com.dashlane.dashlanephonefinal"
  ],
  maxStorageMb: 10_240,
  outputDirectory: defaultActivityDirectory,
};

interface ActivitySettingsNormalizationFields {
  captureDebounceMs: number;
  heartbeatMs: number;
  idleTimeoutMs: number;
  inputPauseMs: number;
  visualPollMs: number;
  browserPollIntervalMs: number;
  jpegQuality: number;
  ocrEveryNFrames: number;
}

function normalizeActivitySettingsValue<T extends ActivitySettingsNormalizationFields>(value: T): T {
  const requiredInterval = (current: number, fallback: number, minimum: number): number =>
    Math.max(minimum, Math.round(current || fallback));
  const optionalInterval = (current: number, minimum: number): number =>
    current > 0 ? Math.max(minimum, Math.round(current)) : 0;
  return {
    ...value,
    captureDebounceMs: requiredInterval(value.captureDebounceMs, 4_000, 3_000),
    heartbeatMs: requiredInterval(value.heartbeatMs, 120_000, 60_000),
    idleTimeoutMs: requiredInterval(value.idleTimeoutMs, 30_000, 10_000),
    inputPauseMs: requiredInterval(value.inputPauseMs, 1_200, 800),
    visualPollMs: optionalInterval(value.visualPollMs, 10_000),
    browserPollIntervalMs: optionalInterval(value.browserPollIntervalMs, 10_000),
    jpegQuality: Math.max(30, Math.min(95, Math.round(value.jpegQuality || 55))),
    ocrEveryNFrames: Math.max(1, Math.min(20, Math.round(value.ocrEveryNFrames || 3)))
  } as T;
}

const deprecatedActivitySettingKeys = new Set(["activityRecallEnabled", "analysisModel", "externalPolicy", "externalConfirmed", "analysisPolicy", "analysisExternalConfirmed", "appshotHotkey"]);

function stripDeprecatedActivitySettings(value: unknown): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  const record: Record<string, unknown> = { ...(value as Record<string, unknown>) };
  for (const key of deprecatedActivitySettingKeys) delete record[key];
  return record;
}

const activitySettingsObjectSchema = z.object({
  enabled: z.boolean().default(defaultActivitySettings.enabled),
  captureDebounceMs: z.number().int().min(0).max(30_000).default(4_000),
  heartbeatMs: z.number().int().min(0).max(300_000).default(120_000),
  idleTimeoutMs: z.number().int().min(0).max(600_000).default(30_000),
  inputPauseMs: z.number().int().min(0).max(5_000).default(1_200),
  visualPollMs: z.number().int().min(0).max(30_000).default(12_000),
  browserPollIntervalMs: z.number().int().min(0).max(600_000).default(12_000),
  jpegQuality: z.number().int().min(0).max(100).default(55),
  histogramChangeThreshold: z.number().min(0).max(1).default(0.05),
  pixelDiffThreshold: z.number().min(0).max(1).default(0.02),
  pixelTolerance: z.number().int().min(0).max(255).default(30),
  ocrEnabled: z.boolean().default(true),
  inputMonitoringEnabled: z.boolean().default(true),
  ocrLanguages: z.array(z.string().trim().min(2).max(32)).min(1).max(16).default(["en-US", "zh-Hans", "zh-Hant", "ja"]),
  ocrEveryNFrames: z.number().int().min(0).max(20).default(3),
  sensitiveApplications: z.array(z.string().trim().min(1).max(256)).max(256).default([
    "com.apple.keychainaccess",
    "com.1password.1password",
    "com.agilebits.onepassword7",
    "org.bitwarden.desktop",
    "com.lastpass.LastPass",
    "com.dashlane.dashlanephonefinal"
  ]),
  maxStorageMb: z.number().int().min(100).max(200_000).default(10_240),
  outputDirectory: z.string().trim().min(1).max(2_048).default(defaultActivityDirectory),
}).strict();

export const activitySettingsInputSchema = z.preprocess(
  stripDeprecatedActivitySettings,
  activitySettingsObjectSchema
).transform(normalizeActivitySettingsValue);

export const activitySettingsPatchSchema = z.preprocess(
  stripDeprecatedActivitySettings,
  activitySettingsObjectSchema.required().partial()
);

export const activitySettingsSchema = z.preprocess(
  stripDeprecatedActivitySettings,
  activitySettingsObjectSchema
).transform(normalizeActivitySettingsValue).prefault(defaultActivitySettings);

export type ActivityDataResidency = z.infer<typeof activityDataResidencySchema>;
export type ActivitySettings = z.infer<typeof activitySettingsSchema>;
export type ActivitySettingsInput = ActivitySettings;
export type ActivitySettingsPatch = Partial<ActivitySettingsInput>;
