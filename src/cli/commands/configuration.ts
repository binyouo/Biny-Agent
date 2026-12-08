import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Command } from "commander";
import { globalConfigDir } from "../../config/paths.js";
import { createFileConfigStore, type AgentConfigStore } from "../../config/store.js";
import { requestDesktopCommand } from "./desktop.js";

// 延迟加载 ModelManager / projectTrust 等重依赖，避免 `biny --help` 冷启动被拖慢；
// 包装函数放在顶层，保持 registerConfigurationCommands 函数体不含动态 import。
async function executeConfigurationCommand(
  store: AgentConfigStore,
  action: string,
  input: Record<string, unknown>,
  configRoot?: string
): Promise<unknown> {
  const { executeConfigurationCommand: run } = await import("../../config/commands.js");
  return await run(store, action, input, configRoot);
}

async function loadGlobalConfig() {
  const { loadGlobalConfig: load } = await import("../../config/loader.js");
  return await load();
}

async function currentProjectTrustMaterial(workspaceRoot: string, agentPaths: string[]) {
  const { currentProjectTrustMaterial: collect } = await import("../../config/projectTrust.js");
  return await collect(workspaceRoot, agentPaths);
}

async function recordProjectTrust(workspaceRoot: string, material: Awaited<ReturnType<typeof currentProjectTrustMaterial>>) {
  const { recordProjectTrust: record } = await import("../../config/projectTrust.js");
  return await record(workspaceRoot, material);
}

export function registerConfigurationCommands(program: Command, wrap: (action: () => Promise<void>) => () => Promise<void>): void {
  const configRoot = globalConfigDir();
  const isSecretConfigPath = (key: unknown): boolean => typeof key === "string"
    && key.split(".").some((part) => /(apikey|secret|token|password|authorization|credential)/iu.test(part));
  const canFallbackLocally = (action: string, input: Record<string, unknown>): boolean => {
    if (action === "config.get" || action === "provider.list" || action === "model.list" || action === "model.set") return true;
    if (action === "config.set") return !isSecretConfigPath(input.path);
    return false;
  };
  const execute = async (action: string, input: Record<string, unknown>, json?: boolean): Promise<void> => {
    let value: unknown;
    if (existsSync(path.join(configRoot, "credentials.enc"))) {
      try {
        value = await requestDesktopCommand("configuration", { operation: action, input });
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (message.includes("Start Biny Desktop") && canFallbackLocally(action, input)) {
          value = await executeConfigurationCommand(createFileConfigStore(configRoot), action, input);
        } else {
          throw error;
        }
      }
    } else {
      value = await executeConfigurationCommand(createFileConfigStore(configRoot), action, input);
    }
    console.log(JSON.stringify(value === undefined ? null : value, null, json ? undefined : 2));
  };
  const config = program.command("config").description("Read and update global settings");
  config.command("get").argument("[path]", "dot-separated setting; omit for global Agent configuration")
    .option("--json", "print JSON").action((key: string | undefined, options: { json?: boolean }) => wrap(async () => {
      if (key && desktopPreferencePath(key)) console.log(JSON.stringify(await requestDesktopCommand("preferences.get", { path: key }), null, options.json ? undefined : 2));
      else await execute("config.get", { path: key }, options.json);
    })());
  config.command("set").argument("<path>", "dot-separated setting").argument("<value>", "JSON value, or unquoted text")
    .option("--json", "print JSON").action((key: string, raw: string, options: { json?: boolean }) => wrap(async () => {
      let value: unknown;
      try { value = JSON.parse(raw); } catch { value = raw; }
      if (desktopPreferencePath(key)) console.log(JSON.stringify(await requestDesktopCommand("preferences.set", { path: key, value }), null, options.json ? undefined : 2));
      else await execute("config.set", { path: key, value }, options.json);
    })());
  config.command("trust")
    .description("Allow this workspace's .biny diagnostics commands, sandbox loosening and external-runtime agents as they are now; any later change needs trust again")
    .option("--json", "print JSON").action((options: { json?: boolean }) => wrap(async () => {
      const workspaceRoot = process.cwd();
      const material = await currentProjectTrustMaterial(workspaceRoot, (await loadGlobalConfig()).extensions.subagent.agentPaths);
      await recordProjectTrust(workspaceRoot, material);
      const trusted = { workspace: workspaceRoot, settings: material.settings,
        agents: material.agents.map(({ name, runtime, path: agentPath }) => ({ name, runtime, path: agentPath })) };
      console.log(JSON.stringify(trusted, null, options.json ? undefined : 2));
    })());
  const provider = program.command("provider").description("Manage configured Provider connections");
  provider.command("list").option("--json", "print JSON").action((options: { json?: boolean }) => wrap(async () => await execute("provider.list", {}, options.json))());
  provider.command("add").argument("<alias>")
    .option("--file <path>", "JSON Provider configuration file")
    .option("--type <type>", "provider type (e.g. openai, anthropic, google, deepseek, openai-compatible)")
    .option("--base-url <url>", "custom API base URL")
    .option("--api-key-env <env>", "environment variable name holding the API key")
    .option("--json", "print JSON").action((alias: string, options: { file?: string; type?: string; baseUrl?: string; apiKeyEnv?: string; json?: boolean }) => wrap(async () => {
      let definition: unknown;
      if (options.file) {
        const text = await readFile(options.file, "utf8");
        try { definition = JSON.parse(text); } catch { throw new Error("Provider configuration file must contain valid JSON."); }
      } else if (options.type) {
        definition = {
          type: options.type,
          baseUrl: options.baseUrl,
          apiKeyEnv: options.apiKeyEnv
        };
      } else {
        throw new Error("Provide either --file <path> or --type <type> (for example: biny provider add my-openai --type openai --api-key-env OPENAI_API_KEY).");
      }
      await execute("provider.add", { alias, definition }, options.json);
    })());
  provider.command("remove").argument("<alias>").option("--json", "print JSON")
    .action((alias: string, options: { json?: boolean }) => wrap(async () => await execute("provider.remove", { alias }, options.json))());
  const model = program.command("model").description("List models and select the global default");
  model.command("list").option("--provider <alias>", "filter one Provider").option("--json", "print JSON")
    .action((options: { provider?: string; json?: boolean }) => wrap(async () => await execute("model.list", { provider: options.provider }, options.json))());
  model.command("set").argument("<alias>", "configured or catalog model alias").option("--json", "print JSON")
    .action((alias: string, options: { json?: boolean }) => wrap(async () => await execute("model.set", { alias }, options.json))());
}

function desktopPreferencePath(key: string): boolean {
  return ["themePreference", "fontPreference"].includes(key.split(".")[0]!);
}
