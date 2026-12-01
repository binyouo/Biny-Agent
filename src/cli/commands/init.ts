/**
 * 初始化命令模块。
 *
 * `init` 是一个幂等命令，用来初始化全局运行数据并在缺失时写入默认配置文件。
 * 已存在的用户配置不会被覆盖。
 */
import { ensureConfig, loadConfig } from "../../config/loader.js";
import { globalConfigPath } from "../../config/paths.js";
import { providerDefinition } from "../../ai/provider.js";
import { ensureAgentDirs } from "../../session/store.js";

export async function initCommand(workspaceRoot: string): Promise<void> {
  // init 是幂等操作：目录可重复创建，配置文件只在缺失时写入。
  await ensureAgentDirs(workspaceRoot);
  await ensureConfig(workspaceRoot);
  const config = await loadConfig(workspaceRoot);
  const defaultModel = config.defaultModel;
  const modelEntry = config.models[defaultModel];
  const providerAlias = modelEntry?.provider;
  const provider = providerAlias ? config.providers[providerAlias] : undefined;
  const envName = provider ? (provider.apiKeyEnv ?? providerDefinition(provider.type).apiKeyEnv) : undefined;
  console.log(`Initialized agent config and global workspace data.`);
  console.log(`Config: ${globalConfigPath()}`);
  if (providerAlias) {
    console.log(`Default model: ${defaultModel} (provider: ${providerAlias})`);
    const hasKey = Boolean(provider?.apiKey?.trim() || (envName && process.env[envName]?.trim()) || provider?.requiresApiKey === false);
    if (!hasKey && envName) {
      console.log(`Next step: set ${envName} (e.g. export ${envName}=your_key) or run \`biny doctor\` to check setup.`);
    }
  }
}
