import { createHash } from "node:crypto";
import { withLocalFileWriteLock, type LocalFileWriteLockOptions } from "../utils/localFileLock.js";
import type { AgentConfig } from "./schema.js";
import { assertTestStatePathIsolated } from "./paths.js";

export interface VersionedConfigSnapshot {
  config: AgentConfig;
  revision: string;
}

export class ConfigRevisionConflictError extends Error {
  readonly name = "ConfigRevisionConflictError";

  constructor(
    readonly expectedRevision: string,
    readonly actualRevision: string
  ) {
    super(`Global config revision conflict: expected ${expectedRevision}, actual ${actualRevision}.`);
  }
}

export function configDocumentRevision(config: AgentConfig): string {
  const publicConfig = structuredClone(config) as AgentConfig;
  for (const provider of Object.values(publicConfig.providers)) {
    delete provider.apiKey;
    if (provider.oauth) delete provider.oauth.refreshToken;
  }
  for (const server of Object.values(publicConfig.extensions.mcp)) {
    for (const key of Object.keys(server.credentialRefs?.env ?? {})) delete server.env?.[key];
    for (const key of Object.keys(server.credentialRefs?.headers ?? {})) delete server.headers?.[key];
  }
  return `sha256:${createHash("sha256").update(stableJson(publicConfig)).digest("hex")}`;
}

export function assertConfigRevision(expectedRevision: string, config: AgentConfig): void {
  const actualRevision = configDocumentRevision(config);
  if (actualRevision !== expectedRevision) {
    throw new ConfigRevisionConflictError(expectedRevision, actualRevision);
  }
}

export async function withGlobalConfigWriteLock<T>(root: string, operation: () => Promise<T>, options?: LocalFileWriteLockOptions): Promise<T> {
  assertTestStatePathIsolated(root);
  return await withLocalFileWriteLock(root, ".config.write.lock", operation, options);
}

export function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => stableJson(item === undefined ? null : item)).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).filter((key) => object[key] !== undefined).sort().map((key) => `${JSON.stringify(key)}:${stableJson(object[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

const RESTART_RELEVANT_CONFIG_FIELDS: readonly string[] = [
  "format",
  "configVersion",
  "defaultModel",
  "toolModel",
  "toolModelThinking",
  "providers",
  "credentialRevisions",
  "models",
  "thinking",
  "agent",
  "heartbeat",
  "permission",
  "workspace",
  "context",
  "sandbox",
  "hooks",
  "diagnostics",
  "checkpoints",
  "web",
  "telemetry",
  "extensions"
];

export function restartRelevantConfig(config: AgentConfig, skillProjectKey?: string): AgentConfig {
  const projection = structuredClone(config) as unknown as Record<string, unknown>;
  for (const key of Object.keys(projection)) {
    if (!RESTART_RELEVANT_CONFIG_FIELDS.includes(key)) delete projection[key];
  }
  delete (projection.context as AgentConfig["context"]).compaction.summaryModel;
  delete (projection.context as Partial<AgentConfig["context"]>).memory;
  for (const provider of Object.values(projection.providers as AgentConfig["providers"])) {
    delete provider.icon;
    for (const [model, profile] of Object.entries(provider.modelProfiles ?? {})) {
      delete profile.showInPicker;
      if (Object.values(profile).every(value => value === undefined)) delete provider.modelProfiles![model];
    }
    if (provider.modelProfiles && Object.keys(provider.modelProfiles).length === 0) delete provider.modelProfiles;
  }
  if (skillProjectKey !== undefined) {
    const extensions = projection.extensions as AgentConfig["extensions"];
    extensions.skillProjectOverrides = { [skillProjectKey]: extensions.skillProjectOverrides[skillProjectKey] ?? {} };
  }
  return projection as unknown as AgentConfig;
}

export function configChangeRequiresRuntimeRestart(before: AgentConfig, after: AgentConfig, skillProjectKey?: string): boolean {
  return configDocumentRevision(restartRelevantConfig(after, skillProjectKey)) !== configDocumentRevision(restartRelevantConfig(before, skillProjectKey));
}

export function isProjectSkillOverrideChange(before: AgentConfig, after: AgentConfig, projectKey: string): boolean {
  const candidate = structuredClone(after);
  if (before.extensions.skillProjectOverrides[projectKey] === undefined) delete candidate.extensions.skillProjectOverrides[projectKey];
  else candidate.extensions.skillProjectOverrides[projectKey] = structuredClone(before.extensions.skillProjectOverrides[projectKey]);
  return configDocumentRevision(before) === configDocumentRevision(candidate);
}
