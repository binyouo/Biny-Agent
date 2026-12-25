import { acpProgramMissing } from "../acp/launch.js";
import type { AgentConfig } from "../config/schema.js";
import type { PermissionMode } from "../permission/PermissionManager.js";
import type { SubagentDefinition } from "./agents.js";
import { findSubagentCli } from "./subagentCli.js";

export type ExternalWorkerRuntime = "codex" | "claude-code" | "acp";

export interface CoderRuntime {
  runtime: "builtin" | ExternalWorkerRuntime;
  /** 由 Agent 定义指定。指定的无法使用时直接报错，不换成别的。 */
  explicit: boolean;
  command?: string;
  /** 设置里选择的 Agent 这次用不了，改用了内置 Agent。 */
  fallback?: string;
}

/**
 * 决定一个子任务由谁执行。Agent 定义自己指定的运行方式或模型优先；
 * 设置里的 Coding Agent 只接手会改动工作区的任务，用不了时退回内置 Agent 并说明原因。
 * “自动”就是内置 Agent，使用当前对话的模型。
 */
export async function resolveCoderRuntime(options: {
  config: AgentConfig;
  workspaceRoot: string;
  definition?: SubagentDefinition;
  accessMode: "read-only" | "workspace";
  permissionMode: PermissionMode;
  sessionGoal: boolean;
  resume: boolean;
}): Promise<CoderRuntime> {
  const { config, definition } = options;
  const definitionModel = definition?.model ? config.models[definition.model] : undefined;
  if (definition?.runtime !== undefined && definition.runtime !== "auto") return { runtime: definition.runtime, explicit: true };
  if (definitionModel && config.providers[definitionModel.provider]?.type === "acp") return { runtime: "acp", explicit: true };
  if (definition?.runtime === "auto" || definitionModel) return { runtime: "builtin", explicit: true };

  const selected = config.extensions.subagent.runtime;
  // 内置与外部 Agent 的检查点不通用，恢复时只接着跑内置任务；外部任务会因记录不符而被拒绝，不会重做。
  if (selected === undefined || selected === "auto" || selected === "builtin" || options.accessMode !== "workspace" || options.resume) {
    return { runtime: "builtin", explicit: false };
  }
  const { name, unavailable, command } = await selectedAgent(config, selected, options.workspaceRoot);
  const blocked = unavailable
    ?? (options.permissionMode !== "full-access" ? `${name} 需要完全访问权限` : undefined)
    ?? externalRestriction(config, selected, definition, options.sessionGoal);
  return blocked === undefined ? { runtime: selected, explicit: false, command }
    : { runtime: "builtin", explicit: false, fallback: `${blocked}，本次改用内置 Agent。` };
}

async function selectedAgent(config: AgentConfig, runtime: ExternalWorkerRuntime, workspaceRoot: string): Promise<{ name: string; unavailable?: string; command?: string }> {
  const settings = config.extensions.subagent;
  if (runtime === "codex" && !settings.model) return { name: "Codex", unavailable: "Codex 没有指定模型" };
  if (runtime !== "acp") {
    const name = runtime === "codex" ? "Codex" : "Claude Code";
    const command = await findSubagentCli(runtime === "codex" ? "codex" : "claude");
    return { name, command, unavailable: command ? undefined : `本机没有找到 ${name}` };
  }
  const alias = settings.providerAlias ?? (settings.model ? config.models[settings.model]?.provider : undefined);
  const provider = alias ? config.providers[alias] : undefined;
  const name = provider?.displayName ?? alias ?? "ACP Agent";
  return { name, unavailable: provider?.type !== "acp" || !provider.acp ? `ACP 连接“${name}”已不存在`
    : provider.enabled === false ? `ACP 连接“${name}”已停用`
    : acpProgramMissing(provider.acp, workspaceRoot) ? `本机没有找到 ACP 连接“${name}”的程序` : undefined };
}

function externalRestriction(config: AgentConfig, runtime: ExternalWorkerRuntime, definition: SubagentDefinition | undefined, sessionGoal: boolean): string | undefined {
  const settings = config.extensions.subagent;
  if (config.sandbox.mode !== "off" || !config.sandbox.allowNetwork) return "外部 Agent 无法遵守沙箱或网络限制";
  if (runtime !== "claude-code" && config.permission.denyPaths.length) return "外部 Agent 无法遵守拒绝路径";
  if (definition?.tools) return `Agent“${definition.name}”限制了可用工具，外部 Agent 无法遵守`;
  if (settings.maxCostUsd !== undefined || settings.maxSteps !== undefined || sessionGoal) return "外部 Agent 无法遵守步数、费用或目标预算";
  return undefined;
}

/** 设置里的模型属于所选的外部 Agent 时，内置 Agent 使用当前对话的模型。 */
export function builtinSubagentModel(config: AgentConfig): string | undefined {
  const { runtime, model } = config.extensions.subagent;
  return runtime === undefined || runtime === "builtin" || runtime === "auto" ? model : undefined;
}
