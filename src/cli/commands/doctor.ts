/**
 * 环境诊断命令模块。
 *
 * `doctor` 做轻量本地检查，报告 Node、pnpm、git、配置文件和 `.biny` 目录状态，并验证当前项目的有效配置。
 * 它只读取环境，不创建或修改项目文件。
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import os from "node:os";
import path from "node:path";
import { CONFIG_FILE, loadConfig } from "../../config/loader.js";
import { untrustedProjectMaterial } from "../../config/projectTrust.js";
import { globalAgentDir, globalConfigDir, globalConfigPath, projectSettingsPath } from "../../config/paths.js";
import { providerDefinition } from "../../ai/provider.js";
import { pathExists } from "../../utils/fs.js";

const execFileAsync = promisify(execFile);

export async function doctorCommand(workspaceRoot: string): Promise<void> {
  // doctor 只做本地环境探测，不创建配置或 session。
  const checks = [
    ["node", process.version],
    ["pnpm", await commandVersion("pnpm", ["--version"])],
    ["git", await commandVersion("git", ["--version"])],
    [globalConfigPath(), (await pathExists(globalConfigPath())) ? "found" : "missing"],
    [projectSettingsPath(workspaceRoot), (await pathExists(projectSettingsPath(workspaceRoot))) ? "found" : "missing"],
    ["ignored legacy config", await legacyConfigStatus(workspaceRoot)],
    [".biny", (await pathExists(path.join(workspaceRoot, ".biny"))) ? "found" : "missing"]
  ];

  for (const [name, result] of checks) {
    console.log(`${name}: ${result}`);
  }
  const config = await loadConfig(workspaceRoot).catch((error: unknown) => {
    throw new Error(configurationErrorMessage(error));
  });
  console.log("configuration: valid");
  const untrusted = await untrustedProjectMaterial(workspaceRoot, config.extensions.subagent.agentPaths);
  const pending = [
    ...untrusted.settings?.diagnostics ? ["diagnostics"] : [],
    ...untrusted.settings?.sandbox ? ["sandbox loosening"] : [],
    ...untrusted.agents.map((agent) => `agent ${agent.name} (${agent.runtime ?? "builtin"} runtime)`)
  ];
  console.log(`project trust: ${pending.length
    ? `warning: not applied until trusted: ${pending.join(", ")}; review .biny and run \`biny config trust\``
    : "nothing pending"}`);
  console.log(`credentials: ${Object.values(config.providers).some((provider) => Boolean(provider.apiKey))
    ? `warning: inline API key found in ${CONFIG_FILE}; use apiKeyEnv and rotate the key`
    : "no inline API keys"}`);
  console.log(`default model credentials: ${await defaultModelCredentialStatus(config)}`);
}

async function defaultModelCredentialStatus(config: Awaited<ReturnType<typeof loadConfig>>): Promise<string> {
  const model = config.models[config.defaultModel];
  const provider = model ? config.providers[model.provider] : undefined;
  if (!model || !provider) return `missing (default model "${config.defaultModel}" is not mapped to a provider)`;
  const definition = providerDefinition(provider.type);
  if ((provider.requiresApiKey ?? definition.requiresApiKey) === false) return `${model.provider}: not required`;
  if (provider.apiKey?.trim()) return `${model.provider}: available (config/keychain)`;
  const envName = provider.apiKeyEnv ?? definition.apiKeyEnv;
  if (envName && process.env[envName]?.trim()) return `${model.provider}: available (${envName})`;
  if (await pathExists(path.join(globalConfigDir(), "credentials.enc"))) return `${model.provider}: managed by Biny Desktop (credentials.enc)`;
  return `${model.provider}: missing — export ${envName ?? "an API key env var"} or configure in Biny Desktop Settings`;
}

function sanitizeZodIssuePaths(message: string): string {
  // 只提取结构化字段路径与错误代码，严禁输出任何配置值或 JSON 原文片段。
  const jsonStart = message.indexOf("[");
  if (jsonStart === -1) return "";
  try {
    const parsed: unknown = JSON.parse(message.slice(jsonStart));
    if (!Array.isArray(parsed)) return "";
    const parts: string[] = [];
    for (const issue of parsed.slice(0, 5)) {
      if (typeof issue !== "object" || issue === null) continue;
      const pathField = (issue as { path?: unknown }).path;
      const code = (issue as { code?: unknown }).code;
      if (!Array.isArray(pathField) || typeof code !== "string") continue;
      if (!/^[a-z0-9_]+$/u.test(code)) continue;
      const safePath = pathField
        .filter((segment): segment is string | number => (typeof segment === "string" && /^[a-zA-Z0-9_.-]+$/u.test(segment)) || typeof segment === "number")
        .join(".");
      parts.push(safePath ? `${safePath} (${code})` : code);
    }
    return parts.length ? ` Fields: ${parts.join(", ")}.` : "";
  } catch {
    return "";
  }
}

function configurationErrorMessage(error: unknown): string {
  // 解析器错误可能包含配置值或 JSON 片段；诊断只显示固定的来源、脱敏字段路径和检查方向。
  const message = error instanceof Error ? error.message : "";
  const fields = sanitizeZodIssuePaths(message);
  if (message.startsWith("Invalid project .biny/settings.json:")) {
    return `Invalid project .biny/settings.json. Check JSON syntax and supported field values.${fields}`;
  }
  if (message.startsWith("Failed to load project .biny/settings.json:")) {
    return "Unable to read project .biny/settings.json. Check file access, file type and size.";
  }
  if (message.startsWith("Project defaultModel ")) {
    return "Project .biny/settings.json defaultModel must reference a model configured in global config.json.";
  }
  if (message.startsWith("Failed to load config.json:")) {
    return `Unable to read or validate global config.json. Check file access, JSON syntax, supported field values and model references.${fields}`;
  }
  return `Invalid effective configuration. Check field values and model references in global config.json and project .biny/settings.json.${fields}`;
}

async function legacyConfigStatus(workspaceRoot: string): Promise<string> {
  const projectPath = path.join(workspaceRoot, CONFIG_FILE);
  const desktopPath = process.platform === "darwin"
    ? path.join(os.homedir(), "Library", "Application Support", "Biny", "workspaces", "default", CONFIG_FILE)
    : path.join(globalAgentDir(), "..", "workspaces", "default", CONFIG_FILE);
  if (await pathExists(projectPath)) return `found at ${projectPath}; ignored and not loaded`
  if (await pathExists(desktopPath)) return `found at ${desktopPath}; ignored and not loaded`;
  return "none";
}

async function commandVersion(command: string, args: string[]): Promise<string> {
  // 缺失的外部命令以 not available 呈现，避免把 ENOENT 堆栈暴露给用户。
  try {
    const result = await execFileAsync(command, args);
    return result.stdout.trim();
  } catch {
    return "not available";
  }
}
