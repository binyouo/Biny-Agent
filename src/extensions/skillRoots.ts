import os from "node:os";
import path from "node:path";
import { BINY_AGENT_DIR_ENV, DEFAULT_CONFIG_DIR, globalConfigDir } from "../config/paths.js";

export type SkillRootEngine = "biny" | "codex" | "claude" | "pi";
export type SkillRootSource = "biny" | "agents" | "builtin";
export type SkillRootScope = "builtin" | "global" | "project";

export interface SkillRootConvention {
  relativePath: string;
  engines: readonly SkillRootEngine[];
  source: SkillRootSource;
  allowExternalSymlinks?: boolean;
}

export const PROJECT_SKILL_ROOT_CONVENTIONS: readonly SkillRootConvention[] = [
  { relativePath: ".biny/skills", engines: ["biny"], source: "biny" },
  { relativePath: ".agents/skills", engines: ["codex", "pi"], source: "agents", allowExternalSymlinks: true }
];

export const GLOBAL_SKILL_ROOT_CONVENTIONS: readonly SkillRootConvention[] = [
  ...PROJECT_SKILL_ROOT_CONVENTIONS,
  { relativePath: ".claude/skills", engines: ["claude"], source: "agents", allowExternalSymlinks: true },
  { relativePath: ".codex/skills", engines: ["codex"], source: "agents", allowExternalSymlinks: true },
  { relativePath: ".pi/agent/skills", engines: ["pi"], source: "agents", allowExternalSymlinks: true },
  { relativePath: ".cc-switch/skills", engines: ["claude", "codex", "pi"], source: "agents", allowExternalSymlinks: true }
];

export const DEFAULT_PROJECT_SKILL_PATHS = PROJECT_SKILL_ROOT_CONVENTIONS.map(({ relativePath }) => relativePath);

export function skillRootPrecedence(scope: SkillRootScope, configuredPath: string, homeDir?: string): number {
  if (scope === "builtin") return 300;
  const conventions = scope === "project" ? PROJECT_SKILL_ROOT_CONVENTIONS : GLOBAL_SKILL_ROOT_CONVENTIONS;
  let relativePath = path.normalize(configuredPath).split(path.sep).join("/");
  if (scope === "global") {
    if (isBinyGlobalSkillRoot(configuredPath, homeDir)) {
      relativePath = ".biny/skills";
    } else if (path.isAbsolute(configuredPath)) {
      relativePath = path.relative(homeDir ?? os.homedir(), path.resolve(configuredPath)).split(path.sep).join("/");
    }
  }
  const index = conventions.findIndex((convention) => convention.relativePath === relativePath);
  const fallback = conventions.length + 1;
  return (scope === "project" ? 0 : 100) + (index === -1 ? fallback : index);
}

export function isBinyGlobalSkillRoot(configuredPath: string, homeDir?: string): boolean {
  const configuredAgentDir = process.env[BINY_AGENT_DIR_ENV]?.trim();
  const configRoot = homeDir === undefined
    ? configuredAgentDir ? path.resolve(configuredAgentDir) : path.resolve(os.homedir(), DEFAULT_CONFIG_DIR)
    : globalConfigDir({ env: {}, homeDir });
  return path.resolve(configuredPath) === path.resolve(configRoot, "skills");
}

export function defaultGlobalSkillRoots(homeDir?: string): string[] {
  const resolvedHome = homeDir ?? os.homedir();
  const configRoot = homeDir === undefined
    ? globalConfigDir()
    : globalConfigDir({ env: {}, homeDir });
  return GLOBAL_SKILL_ROOT_CONVENTIONS.map(({ relativePath }) => {
    if (relativePath === ".biny/skills") return path.join(configRoot, "skills");
    return path.isAbsolute(relativePath) ? relativePath : path.join(resolvedHome, relativePath);
  });
}
