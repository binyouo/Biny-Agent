import { createHash, randomBytes } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { loadSubagentDefinitions, type SubagentDefinition } from "../extensions/agents.js";
import { moveIntoPlace } from "../utils/fs.js";
import { assertTestStatePathIsolated, globalConfigDir } from "./paths.js";
import { loadProjectSettings, type ProjectSettings } from "./projectSettings.js";
import { stableJson } from "./versioned.js";
import { withLocalFileWriteLock } from "../utils/localFileLock.js";

export const PROJECT_TRUST_FILE = "trusted-projects.json";
const maxTrustFileBytes = 1024 * 1024;

const trustFileSchema = z.object({
  version: z.literal(1),
  workspaces: z.record(z.string(), z.object({
    settings: z.string().optional(),
    agents: z.record(z.string(), z.string()),
    trustedAt: z.string()
  }).strict())
}).strict();

type TrustFile = z.infer<typeof trustFileSchema>;

export type SensitiveProjectSettings = Pick<ProjectSettings, "diagnostics" | "sandbox">;

export type ProjectTrustAgent = Pick<SubagentDefinition, "name" | "description" | "prompt" | "tools" | "model" | "runtime" | "isolation" | "path">;

export interface ProjectTrustMaterial {
  settings?: SensitiveProjectSettings;
  agents: ProjectTrustAgent[];
}

export function splitProjectSettingsByTrust(settings: ProjectSettings): { safe: ProjectSettings; sensitive?: SensitiveProjectSettings } {
  const { diagnostics, sandbox, ...rest } = settings;
  const safe: ProjectSettings = rest;
  const sensitive: SensitiveProjectSettings = {};
  if (diagnostics) {
    const runsChecks = diagnostics.enabled === true || diagnostics.autoDetect === true || (diagnostics.commands?.length ?? 0) > 0;
    if (runsChecks) sensitive.diagnostics = diagnostics;
    else safe.diagnostics = diagnostics;
  }
  if (sandbox) {
    const tighter: NonNullable<ProjectSettings["sandbox"]> = {};
    const looser: NonNullable<ProjectSettings["sandbox"]> = {};
    if (sandbox.mode === "workspace-write") tighter.mode = "workspace-write";
    if (sandbox.mode === "off") looser.mode = "off";
    if (sandbox.allowNetwork === false) tighter.allowNetwork = false;
    if (sandbox.allowNetwork === true) looser.allowNetwork = true;
    if (Object.keys(tighter).length) safe.sandbox = tighter;
    if (Object.keys(looser).length) sensitive.sandbox = looser;
  }
  return { safe, sensitive: Object.keys(sensitive).length ? sensitive : undefined };
}

export function projectAgentNeedsTrust(definition: Pick<SubagentDefinition, "scope" | "runtime">): boolean {
  return definition.scope === "project" && definition.runtime !== undefined && definition.runtime !== "builtin";
}

function agentFingerprint({ name, description, prompt, tools, model, runtime, isolation }: ProjectTrustAgent): string {
  return fingerprint({ name, description, prompt, tools, model, runtime, isolation });
}

function fingerprint(value: unknown): string {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

export async function trustedProjectSettings(
  workspaceRoot: string,
  settings: ProjectSettings,
  configRoot = globalConfigDir()
): Promise<{ settings: ProjectSettings; untrusted?: SensitiveProjectSettings }> {
  const { safe, sensitive } = splitProjectSettingsByTrust(settings);
  if (!sensitive) return { settings };
  const entry = await readWorkspaceTrust(workspaceRoot, configRoot);
  if (entry?.settings === fingerprint(sensitive)) return { settings };
  return { settings: safe, untrusted: sensitive };
}

export async function isProjectAgentTrusted(workspaceRoot: string, agent: ProjectTrustAgent, configRoot = globalConfigDir()): Promise<boolean> {
  const entry = await readWorkspaceTrust(workspaceRoot, configRoot);
  return entry?.agents[agent.name] === agentFingerprint(agent);
}

export async function currentProjectTrustMaterial(workspaceRoot: string, agentPaths: string[]): Promise<ProjectTrustMaterial> {
  const { sensitive } = splitProjectSettingsByTrust(await loadProjectSettings(workspaceRoot));
  const definitions = await loadSubagentDefinitions({ workspaceRoot, projectPaths: agentPaths });
  const agents = definitions.filter(projectAgentNeedsTrust)
    .map(({ name, description, prompt, tools, model, runtime, isolation, path: displayPath }) => ({ name, description, prompt, tools, model, runtime, isolation, path: displayPath }));
  return { settings: sensitive, agents };
}

export async function untrustedProjectMaterial(workspaceRoot: string, agentPaths: string[], configRoot = globalConfigDir()): Promise<ProjectTrustMaterial> {
  const material = await currentProjectTrustMaterial(workspaceRoot, agentPaths);
  if (!material.settings && !material.agents.length) return material;
  const entry = await readWorkspaceTrust(workspaceRoot, configRoot);
  return {
    settings: material.settings && entry?.settings !== fingerprint(material.settings) ? material.settings : undefined,
    agents: material.agents.filter((agent) => entry?.agents[agent.name] !== agentFingerprint(agent))
  };
}

export async function recordProjectTrust(workspaceRoot: string, material: ProjectTrustMaterial, configRoot = globalConfigDir()): Promise<void> {
  assertTestStatePathIsolated(configRoot);
  const workspace = await fs.realpath(path.resolve(workspaceRoot));
  await fs.mkdir(configRoot, { recursive: true, mode: 0o700 });
  await withLocalFileWriteLock(configRoot, ".trusted-projects.write.lock", async () => {
    const current = await readTrustFile(configRoot) ?? { version: 1, workspaces: {} };
    const next: TrustFile = { version: 1, workspaces: { ...current.workspaces } };
    if (!material.settings && !material.agents.length) delete next.workspaces[workspace];
    else {
      next.workspaces[workspace] = {
        settings: material.settings ? fingerprint(material.settings) : undefined,
        agents: Object.fromEntries(material.agents.map((agent) => [agent.name, agentFingerprint(agent)])),
        trustedAt: new Date().toISOString()
      };
    }
    await writeTrustFile(configRoot, next);
  });
}

async function readWorkspaceTrust(workspaceRoot: string, configRoot: string): Promise<TrustFile["workspaces"][string] | undefined> {
  const workspace = await fs.realpath(path.resolve(workspaceRoot));
  return (await readTrustFile(configRoot))?.workspaces[workspace];
}

async function readTrustFile(configRoot: string): Promise<TrustFile | undefined> {
  const filePath = path.join(configRoot, PROJECT_TRUST_FILE);
  let raw: string;
  try {
    const stat = await fs.lstat(filePath);
    if (!stat.isFile()) throw new Error("it must be a regular file");
    if (stat.size > maxTrustFileBytes) throw new Error(`it exceeds the ${String(maxTrustFileBytes)}-byte size limit`);
    raw = await fs.readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`Failed to read ${PROJECT_TRUST_FILE}: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    return trustFileSchema.parse(JSON.parse(raw));
  } catch {
    throw new Error(`Invalid ${PROJECT_TRUST_FILE} in ${configRoot}; remove it and run \`biny config trust\` again in each trusted workspace.`);
  }
}

async function writeTrustFile(configRoot: string, value: TrustFile): Promise<void> {
  const target = path.join(configRoot, PROJECT_TRUST_FILE);
  const temporaryPath = `${target}.${String(process.pid)}.${randomBytes(8).toString("hex")}.tmp`;
  const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
  try {
    const handle = await fs.open(temporaryPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | noFollow, 0o600);
    try {
      await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await moveIntoPlace(temporaryPath, target);
  } catch (error) {
    await fs.rm(temporaryPath, { force: true });
    throw error;
  }
}
