import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const BINY_AGENT_DIR_ENV = "BINY_AGENT_DIR";
export const DEFAULT_AGENT_DIR = path.join(".biny", "agent");
export const DEFAULT_CONFIG_DIR = path.join(".config", "biny");
export const GLOBAL_CONFIG_FILE = "config.json";
export const PROJECT_SETTINGS_FILE = "settings.json";
export const MODELS_STORE_FILE = "models-store.json";
export const GLOBAL_PLUGIN_DIR = "plugins";
export const AGENT_DATABASE_FILE = "agent.sqlite";

if (process.env.NODE_TEST_CONTEXT !== undefined || /\.test\.[cm]?[jt]s$/u.test(process.argv[1] ?? "")) {
  process.env.BINY_TEST_PROCESS = "1";
  process.env.BINY_TEST_SUPERVISOR_PID ??= String(process.pid);
}

const protectedTestStateRoots = [path.join(os.homedir(), DEFAULT_CONFIG_DIR), path.join(os.homedir(), ".biny")];

export function isTestProcess(): boolean {
  return process.env.BINY_TEST_PROCESS === "1";
}

export function assertTestStatePathIsolated(root: string): void {
  if (!isTestProcess()) return;
  const candidate = canonicalFuturePath(root);
  for (const protectedRoot of protectedTestStateRoots) {
    const relative = path.relative(canonicalFuturePath(protectedRoot), candidate);
    if (relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))) {
      throw new Error("Test processes must isolate Biny state outside the user directories; set BINY_AGENT_DIR to a temporary directory or pass an isolated config root.");
    }
  }
}

function canonicalFuturePath(root: string): string {
  let ancestor = path.resolve(root);
  const suffix: string[] = [];
  while (!existsSync(ancestor)) {
    suffix.unshift(path.basename(ancestor));
    const parent = path.dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }
  return path.join(realpathSync.native(ancestor), ...suffix);
}

export interface PathEnvironment {
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}

export function globalAgentDir(options: PathEnvironment = {}): string {
  const configured = (options.env ?? process.env)[BINY_AGENT_DIR_ENV];
  const root = configured?.trim() ? path.resolve(configured.trim()) : path.resolve(options.homeDir ?? os.homedir(), DEFAULT_AGENT_DIR);
  assertTestStatePathIsolated(root);
  return root;
}

export function globalConfigPath(options: PathEnvironment = {}): string {
  return path.join(globalConfigDir(options), GLOBAL_CONFIG_FILE);
}

export function globalConfigDir(options: PathEnvironment = {}): string {
  const configured = (options.env ?? process.env)[BINY_AGENT_DIR_ENV];
  const root = configured?.trim() ? path.resolve(configured.trim()) : path.resolve(options.homeDir ?? os.homedir(), DEFAULT_CONFIG_DIR);
  assertTestStatePathIsolated(root);
  return root;
}

export function globalModelsStorePath(options: PathEnvironment = {}): string {
  return path.join(globalConfigDir(options), MODELS_STORE_FILE);
}

export function globalPluginRoot(options: PathEnvironment = {}): string {
  return path.join(globalConfigDir(options), GLOBAL_PLUGIN_DIR);
}

export function projectSessionsDir(workspaceRoot: string, options: PathEnvironment = {}): string {
  return projectStateDir("sessions", workspaceRoot, options);
}

export function workspaceAgentDir(workspaceRoot: string, options: PathEnvironment = {}): string {
  const resolvedWorkspace = path.resolve(workspaceRoot);
  const canonicalWorkspace = existsSync(resolvedWorkspace) ? realpathSync.native(resolvedWorkspace) : resolvedWorkspace;
  return projectStateDir("workspaces", canonicalWorkspace, options);
}

function projectStateDir(kind: "sessions" | "workspaces", workspaceRoot: string, options: PathEnvironment): string {
  return path.join(projectStateParentDir(kind, options), projectStateDirName(workspaceRoot));
}

function projectStateParentDir(kind: "sessions" | "workspaces", options: PathEnvironment): string {
  const configuredRoot = globalAgentDir(options);
  const canonicalRoot = existsSync(configuredRoot) ? realpathSync.native(configuredRoot) : configuredRoot;
  return path.join(canonicalRoot, kind);
}

export function projectStateDirName(workspaceRoot: string): string {
  const resolved = path.resolve(workspaceRoot);
  return `${sanitizeProjectBaseName(path.basename(resolved))}-${projectPathHash(resolved)}`;
}

function projectPathHash(resolvedWorkspaceRoot: string): string {
  return createHash("sha256").update(resolvedWorkspaceRoot).digest("hex").slice(0, 8);
}

function sanitizeProjectBaseName(name: string): string {
  const cleaned = name
    .replace(/[^\p{L}\p{N}._-]+/gu, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[._-]+/, "")
    .replace(/[._-]+$/, "")
    .slice(0, 48)
    .replace(/[._-]+$/, "");
  return cleaned.length > 0 ? cleaned : "project";
}

export function projectBinyDir(workspaceRoot: string): string {
  return path.join(path.resolve(workspaceRoot), ".biny");
}

export function projectSettingsPath(workspaceRoot: string): string {
  return path.join(projectBinyDir(workspaceRoot), PROJECT_SETTINGS_FILE);
}
