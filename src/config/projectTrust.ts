/**
 * 项目信任记录。
 *
 * 工作区里的 `.biny` 随仓库一起进入本机，不能等同于用户本人的配置。其中会在权限检查之外
 * 执行命令或放宽隔离的内容——诊断命令、关闭沙箱或开放网络、选择外部 runtime 的项目子代理——
 * 只有用户对当前内容执行 `biny config trust` 后才生效。记录的是内容指纹，内容变化后需要重新
 * 确认；记录保存在全局配置目录，不写进工作区。其余项目设置不受信任状态影响。
 */
import { createHash, randomBytes } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { loadSubagentDefinitions, type SubagentDefinition } from "../extensions/agents.js";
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

/** 需要信任才生效的项目设置片段。 */
export type SensitiveProjectSettings = Pick<ProjectSettings, "diagnostics" | "sandbox">;

/** 选择外部 runtime 的项目子代理；它们不经过 Biny 的权限检查与 denyPaths。 */
export type ProjectTrustAgent = Pick<SubagentDefinition, "name" | "description" | "prompt" | "tools" | "model" | "runtime" | "isolation" | "path">;

export interface ProjectTrustMaterial {
  settings?: SensitiveProjectSettings;
  agents: ProjectTrustAgent[];
}

/**
 * 拆出需要信任的项目设置。诊断只要会启用检查（enabled、autoDetect 或任何命令）就整体需要
 * 信任；沙箱只有关闭隔离或开放网络需要信任，收紧隔离的值始终生效。
 * 拆分结果直接参与 deepMerge，未出现的字段必须省略而不是写成 undefined。
 */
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

/** 项目子代理是否由项目文件自己选择了外部 runtime；未声明时沿用用户全局设置，无需信任。 */
export function projectAgentNeedsTrust(definition: Pick<SubagentDefinition, "scope" | "runtime">): boolean {
  return definition.scope === "project" && definition.runtime !== undefined && definition.runtime !== "builtin";
}

/** 指纹覆盖会影响外部 worker 行为的全部定义内容，包括正文提示词。 */
function agentFingerprint({ name, description, prompt, tools, model, runtime, isolation }: ProjectTrustAgent): string {
  return fingerprint({ name, description, prompt, tools, model, runtime, isolation });
}

function fingerprint(value: unknown): string {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

/** 只保留已信任的项目设置；未信任的敏感片段原样返回，供诊断说明。 */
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

/** 工作区当前需要信任的内容；agentPaths 来自全局配置，项目设置不能修改它。 */
export async function currentProjectTrustMaterial(workspaceRoot: string, agentPaths: string[]): Promise<ProjectTrustMaterial> {
  const { sensitive } = splitProjectSettingsByTrust(await loadProjectSettings(workspaceRoot));
  const definitions = await loadSubagentDefinitions({ workspaceRoot, projectPaths: agentPaths });
  const agents = definitions.filter(projectAgentNeedsTrust)
    .map(({ name, description, prompt, tools, model, runtime, isolation, path: displayPath }) => ({ name, description, prompt, tools, model, runtime, isolation, path: displayPath }));
  return { settings: sensitive, agents };
}

/** 当前内容中尚未被信任、因此不会生效的部分。 */
export async function untrustedProjectMaterial(workspaceRoot: string, agentPaths: string[], configRoot = globalConfigDir()): Promise<ProjectTrustMaterial> {
  const material = await currentProjectTrustMaterial(workspaceRoot, agentPaths);
  if (!material.settings && !material.agents.length) return material;
  const entry = await readWorkspaceTrust(workspaceRoot, configRoot);
  return {
    settings: material.settings && entry?.settings !== fingerprint(material.settings) ? material.settings : undefined,
    agents: material.agents.filter((agent) => entry?.agents[agent.name] !== agentFingerprint(agent))
  };
}

/** 用当前内容替换该工作区的信任记录；之前信任过但已不存在的内容随之失效。 */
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

/** 记录缺失即未信任；记录损坏时报错而不是当作未信任，避免用户不知道信任为何失效。 */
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
    await fs.rename(temporaryPath, target);
  } catch (error) {
    await fs.rm(temporaryPath, { force: true });
    throw error;
  }
}
