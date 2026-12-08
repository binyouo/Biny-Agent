import type { ToolRegistry } from "../tools/registry.js";
import type { ToolContext } from "../tools/types.js";
import { createRemoteWorkspaceTools } from "./tools.js";
import { RemoteDaemon } from "./daemon.js";
import { createRemoteHostStore, createSshExecutor, readRemoteWorkspaceBinding } from "./workspace.js";

const replacedTools = ["Read", "Glob", "Grep", "Write", "Edit", "Bash", "ProcessStatus", "KillShell"];

/**
 * 工作区是远程项目时，用 SSH 版本替换文件与命令工具；不是时什么都不做。
 * 主机登记被删除时启动即报错，避免工具悄悄落到本机的数据目录上执行。
 */
export async function attachRemoteWorkspaceTools(registry: ToolRegistry, context: ToolContext): Promise<{ prompt: string; dispose(): void } | undefined> {
  const binding = await readRemoteWorkspaceBinding(context.workspaceRoot);
  if (!binding) return undefined;
  const host = await createRemoteHostStore().get(binding.hostId);
  if (!host) throw new Error("这个远程项目对应的主机已经不在登记列表里，请在设置里重新添加主机后再打开项目。");
  const ssh = createSshExecutor();
  let daemon: RemoteDaemon | undefined;
  for (const name of replacedTools) registry.unregister(name);
  for (const tool of createRemoteWorkspaceTools(context, { host, root: binding.path }, { ssh, daemon: async () => (daemon ??= new RemoteDaemon(host, ssh)) })) registry.registerBuiltinTool(tool);
  return {
    prompt: [
      `REMOTE PROJECT: this project's files live on the SSH host "${host.name}" (${host.sshTarget}) in ${binding.path}.`,
      "Read, Write, Edit, Glob and Grep work on that directory; use paths relative to it. Bash runs on the host with that directory as the working directory.",
      "The current working directory shown above is only the local folder that stores this project's sessions and settings; do not read or write project files there.",
      "Background processes and worktrees are not available in remote projects."
    ].join("\n"),
    dispose: () => daemon?.dispose()
  };
}
