import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { globalAgentDir, globalConfigDir, type PathEnvironment } from "../config/paths.js";
import { SshExecutor } from "./ssh.js";
import { RemoteHostStore } from "./store.js";

export interface RemoteWorkspaceBinding { hostId: string; path: string }

const bindingFile = path.join(".biny", "remote-workspace.json");
const bindingSchema = z.object({ version: z.literal(1), hostId: z.string().uuid(), path: z.string().min(1).max(4096) }).strict();

export function remoteHostsFile(options: PathEnvironment = {}): string {
  return path.join(globalConfigDir(options), "remote-hosts.json");
}

export function sshControlDir(options: PathEnvironment = {}): string {
  return path.join(globalAgentDir(options), "ssh-cm");
}

export function createRemoteHostStore(options: PathEnvironment = {}): RemoteHostStore {
  return new RemoteHostStore(remoteHostsFile(options));
}

export function createSshExecutor(options: PathEnvironment = {}): SshExecutor {
  return new SshExecutor({ controlDir: sshControlDir(options) });
}

export async function readRemoteWorkspaceBinding(workspaceRoot: string): Promise<RemoteWorkspaceBinding | undefined> {
  let text: string;
  try { text = await readFile(path.join(workspaceRoot, bindingFile), "utf8"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  const parsed = bindingSchema.safeParse(JSON.parse(text));
  if (!parsed.success) throw new Error(`远程项目绑定文件无效：${path.join(workspaceRoot, bindingFile)}`);
  return { hostId: parsed.data.hostId, path: parsed.data.path };
}

export function remoteWorkspaceLocalRoot(binding: RemoteWorkspaceBinding, options: PathEnvironment = {}): string {
  const digest = createHash("sha256").update(`${binding.hostId}\0${binding.path}`).digest("hex").slice(0, 12);
  const base = path.posix.basename(binding.path).replace(/[^\p{L}\p{N}._-]+/gu, "-").slice(0, 48) || "root";
  return path.join(globalAgentDir(options), "remote-workspaces", `${base}-${digest}`);
}

export async function ensureRemoteWorkspace(binding: RemoteWorkspaceBinding, options: PathEnvironment = {}): Promise<string> {
  if (!path.posix.isAbsolute(binding.path)) throw new Error("远程项目目录必须是绝对路径。");
  const root = remoteWorkspaceLocalRoot(binding, options);
  await mkdir(path.join(root, ".biny"), { recursive: true });
  await writeFile(path.join(root, bindingFile), `${JSON.stringify({ version: 1, hostId: binding.hostId, path: binding.path }, null, 2)}\n`, { mode: 0o600 });
  return root;
}
