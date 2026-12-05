import { readdir } from "node:fs/promises";
import path from "node:path";
import type { Command } from "commander";
import { globalAgentDir } from "../../config/paths.js";
import { RemoteHostService } from "../../remoteHosts/service.js";
import { parseSshTarget } from "../../remoteHosts/sshConfig.js";
import { createRemoteHostStore, createSshExecutor, ensureRemoteWorkspace, readRemoteWorkspaceBinding } from "../../remoteHosts/workspace.js";

async function workspaceCount(hostId: string): Promise<number> {
  const root = path.join(globalAgentDir(), "remote-workspaces");
  const names = await readdir(root).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return [] as string[]; throw error; });
  let count = 0;
  for (const name of names) if ((await readRemoteWorkspaceBinding(path.join(root, name)).catch(() => undefined))?.hostId === hostId) count++;
  return count;
}

function service(): RemoteHostService {
  return new RemoteHostService({ store: createRemoteHostStore(), ssh: createSshExecutor(), projectCount: workspaceCount });
}

async function resolveHost(hosts: RemoteHostService, value: string): Promise<string> {
  const matches = (await hosts.list()).filter(host => host.id === value || host.name === value);
  if (matches.length === 1) return matches[0]!.id;
  if (matches.length > 1) throw new Error(`有多台主机叫「${value}」，请改用 ID（biny remote-host list）。`);
  throw new Error(`找不到远程主机：${value}`);
}

const print = (json: boolean | undefined, value: unknown, text: string): void => { console.log(json ? JSON.stringify(value) : text); };

export function registerRemoteHostCommands(program: Command, wrap: (action: () => Promise<void>) => () => Promise<void>): void {
  const group = program.command("remote-host").description("Manage SSH hosts whose directories can be opened as Biny projects");

  group.command("list").description("List registered hosts and the ~/.ssh/config hosts not added yet")
    .option("--json", "print JSON")
    .action((options: { json?: boolean }) => wrap(async () => {
      const hosts = service();
      const [items, candidates] = await Promise.all([hosts.list(), hosts.sshConfigCandidates()]);
      const added = new Set(items.map(item => item.sshTarget));
      const available = candidates.filter(candidate => !added.has(candidate.alias));
      print(options.json, { hosts: items, sshConfig: available }, [
        ...items.map(item => `${item.id}  ${item.name}  ${item.sshTarget}${item.port ? `:${item.port}` : ""}  ${item.projectCount} 个项目`),
        ...(items.length ? [] : ["还没有添加远程主机。"]),
        ...(available.length ? ["", "~/.ssh/config 中可以添加：", ...available.map(item => `  ${item.alias}${item.hostname ? `  (${item.user ? `${item.user}@` : ""}${item.hostname})` : ""}`)] : [])
      ].join("\n"));
    })());

  group.command("add").description("Register an SSH host (an alias from ~/.ssh/config, user@host, or ssh://user@host:port)")
    .argument("<target>", "SSH target")
    .option("--name <name>", "display name (default: the target)")
    .option("--identity <file>", "private key file passed to ssh -i")
    .option("--json", "print JSON")
    .action((target: string, options: { name?: string; identity?: string; json?: boolean }) => wrap(async () => {
      const parsed = parseSshTarget(target);
      const record = await service().create({ sshTarget: parsed.target, port: parsed.port, name: options.name, identityFile: options.identity });
      print(options.json, record, `已添加 ${record.name}（${record.id}）。用 biny remote-host test ${record.name} 检查连接。`);
    })());

  group.command("remove").description("Remove a host that no project uses anymore")
    .argument("<host>", "host ID or name")
    .action((host: string) => wrap(async () => {
      const hosts = service();
      await hosts.remove(await resolveHost(hosts, host));
      console.log("已移除。");
    })());

  group.command("test").description("Connect over SSH and report the remote home directory and system")
    .argument("<host>", "host ID or name")
    .option("--json", "print JSON")
    .action((host: string, options: { json?: boolean }) => wrap(async () => {
      const hosts = service();
      try {
        const result = await hosts.test(await resolveHost(hosts, host));
        print(options.json, result, `已连接 ${result.hostname}（${result.platform}），主目录 ${result.home}，往返 ${result.latencyMs} ms。`);
      } finally { hosts.dispose(); }
    })());

  group.command("browse").description("List a directory on the host")
    .argument("<host>", "host ID or name")
    .argument("[path]", "remote directory", "~")
    .option("--json", "print JSON")
    .action((host: string, dir: string, options: { json?: boolean }) => wrap(async () => {
      const hosts = service();
      try {
        const listing = await hosts.browse(await resolveHost(hosts, host), dir);
        print(options.json, listing, [listing.path, ...listing.entries.map(entry => `  ${entry.name}${entry.isDirectory ? "/" : ""}`)].join("\n"));
      } finally { hosts.dispose(); }
    })());

  group.command("open").description("Prepare a local project directory bound to a remote directory and print its path; run biny there to work on the host")
    .argument("<host>", "host ID or name")
    .argument("<path>", "absolute directory on the host")
    .option("--json", "print JSON")
    .action((host: string, dir: string, options: { json?: boolean }) => wrap(async () => {
      const hosts = service();
      try {
        const id = await resolveHost(hosts, host);
        const listing = await hosts.browse(id, dir);
        const root = await ensureRemoteWorkspace({ hostId: id, path: listing.path });
        print(options.json, { workspaceRoot: root, hostId: id, path: listing.path }, root);
      } finally { hosts.dispose(); }
    })());
}
