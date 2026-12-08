import path from "node:path";
import { RemoteDaemon } from "./daemon.js";
import { cdScript, SshExecutor, type SshHost } from "./ssh.js";
import { readSshConfigHosts, type SshConfigHost } from "./sshConfig.js";
import { RemoteHostStore, type RemoteHostRecord } from "./store.js";

export interface RemoteHostStatus {
  state: "unknown" | "connected" | "error";
  checkedAt?: string;
  error?: string;
  latencyMs?: number;
}

export interface RemoteHostListItem extends RemoteHostRecord {
  status: RemoteHostStatus;
  projectCount: number;
}

export interface RemoteHostTestResult { home: string; platform: string; hostname: string; latencyMs: number }
export interface RemoteDirectoryListing { path: string; parent: string | null; entries: Array<{ name: string; isDirectory: boolean }> }

export class RemoteHostInUseError extends Error {
  constructor(readonly projectCount: number) { super(`还有 ${projectCount} 个项目使用这台主机，请先移除这些项目。`); this.name = "RemoteHostInUseError"; }
}

interface RemoteHostServiceOptions {
  store: RemoteHostStore;
  ssh: SshExecutor;
  /** 使用这台主机的项目数；删除前检查，避免项目指向不存在的主机。 */
  projectCount(hostId: string): number | Promise<number>;
  home?: string;
  now?(): Date;
  onStatus?(hostId: string, status: RemoteHostStatus): void;
}

const okMarker = "__BINY_OK__";
const listMarker = "__BINY_LS__";
const noDirMarker = "__BINY_NODIR__";
const windowsProbe = `powershell -NoProfile -NonInteractive -EncodedCommand ${Buffer.from("Write-Output __BINY_WIN__", "utf16le").toString("base64")}`;

/** 远程主机的登记、连通测试、目录浏览与状态；执行层（命令、文件助手）由这里按主机复用。 */
export class RemoteHostService {
  private readonly statuses = new Map<string, RemoteHostStatus>();
  private readonly daemons = new Map<string, RemoteDaemon>();

  constructor(private readonly options: RemoteHostServiceOptions) {}

  get ssh(): SshExecutor { return this.options.ssh; }

  async list(): Promise<RemoteHostListItem[]> {
    const hosts = await this.options.store.list();
    return await Promise.all(hosts.map(async host => ({ ...host, status: this.status(host.id), projectCount: await this.options.projectCount(host.id) })));
  }

  async require(id: string): Promise<RemoteHostRecord> {
    const host = await this.options.store.get(id);
    if (!host) throw new Error("这台远程主机已经不在登记列表里，请在设置里重新选择项目的主机。");
    return host;
  }

  status(id: string): RemoteHostStatus {
    return this.statuses.get(id) ?? { state: "unknown" };
  }

  /** ~/.ssh/config 里尚未登记的主机，供添加时选择。 */
  async sshConfigCandidates(): Promise<SshConfigHost[]> {
    const registered = new Set((await this.options.store.list()).map(host => host.sshTarget));
    return (await readSshConfigHosts(this.options.home)).filter(host => !registered.has(host.alias));
  }

  async create(input: { sshTarget: string; name?: string; port?: number; identityFile?: string; source?: string }): Promise<RemoteHostRecord> {
    return await this.options.store.create(input);
  }

  async remove(id: string): Promise<boolean> {
    const count = await this.options.projectCount(id);
    if (count > 0) throw new RemoteHostInUseError(count);
    const host = await this.options.store.get(id);
    // 先停掉文件助手和共享连接，再删除登记。
    this.daemons.get(id)?.dispose();
    this.daemons.delete(id);
    if (host) await this.options.ssh.resetControl(host);
    this.statuses.delete(id);
    return await this.options.store.remove(id);
  }

  async test(id: string): Promise<RemoteHostTestResult> {
    const host = await this.require(id);
    const started = Date.now();
    try {
      const result = await this.options.ssh.run(host, `printf '%s\\n' ${okMarker} "$HOME" "$(uname -s 2>/dev/null)" "$(hostname 2>/dev/null)"`, { timeoutMs: 15_000 });
      const lines = result.stdout.split(/\r?\n/u);
      const index = lines.indexOf(okMarker);
      if (index < 0) {
        if (await this.isWindows(host)) throw new Error(windowsMessage(host));
        throw new Error(result.stderr.trim() || "远程主机没有返回预期的结果。");
      }
      const tested = { home: lines[index + 1] ?? "", platform: lines[index + 2] ?? "", hostname: lines[index + 3] ?? "", latencyMs: Date.now() - started };
      this.setStatus(id, { state: "connected", latencyMs: tested.latencyMs });
      return tested;
    } catch (error) {
      this.setStatus(id, { state: "error", error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  }

  /** 列出远端目录；~ 开头相对远端 $HOME。只返回名称与是否目录，供选择项目文件夹。 */
  async browse(id: string, dir = "~"): Promise<RemoteDirectoryListing> {
    const host = await this.require(id);
    const script = `if ${cdScript(dir)} 2>/dev/null; then pwd; echo ${listMarker}; ls -1Ap 2>/dev/null; else echo ${noDirMarker}; exit 90; fi`;
    const result = await this.options.ssh.run(host, script, { timeoutMs: 20_000 });
    if (result.stdout.includes(noDirMarker)) throw new Error(`远程主机上没有这个目录：${dir}`);
    const split = result.stdout.indexOf(`${listMarker}\n`);
    if (split < 0) {
      if (await this.isWindows(host)) throw new Error(windowsMessage(host));
      throw new Error(result.stderr.trim() || `无法列出远程目录（退出码 ${result.exitCode}）。`);
    }
    const current = result.stdout.slice(0, split).trim().split(/\r?\n/u).pop() || "/";
    const entries = result.stdout.slice(split + listMarker.length + 1).split(/\r?\n/u).map(line => line.trimEnd()).filter(Boolean)
      .map(line => line.endsWith("/") ? { name: line.slice(0, -1), isDirectory: true } : { name: line, isDirectory: false });
    this.setStatus(id, { state: "connected" });
    return { path: current, parent: current === "/" ? null : path.posix.dirname(current), entries };
  }

  /** 这台主机的文件助手；按需启动，删除主机时结束。 */
  async daemon(id: string): Promise<RemoteDaemon> {
    const host = await this.require(id);
    let daemon = this.daemons.get(id);
    if (!daemon) { daemon = new RemoteDaemon(host, this.options.ssh); this.daemons.set(id, daemon); }
    return daemon;
  }

  dispose(): void {
    for (const daemon of this.daemons.values()) daemon.dispose();
    this.daemons.clear();
  }

  private async isWindows(host: SshHost): Promise<boolean> {
    try { return (await this.options.ssh.exec(host, windowsProbe, { timeoutMs: 15_000 })).stdout.includes("__BINY_WIN__"); }
    catch { return false; }
  }

  private setStatus(id: string, next: Omit<RemoteHostStatus, "checkedAt">): void {
    const status = { ...next, checkedAt: (this.options.now?.() ?? new Date()).toISOString() };
    const previous = this.statuses.get(id);
    this.statuses.set(id, status);
    if (previous?.state !== status.state || previous.error !== status.error) this.options.onStatus?.(id, status);
  }
}

function windowsMessage(host: SshHost): string {
  return `${host.name} 是 Windows 电脑：远程项目在那里运行 sh 脚本，而它的 OpenSSH 用 cmd 或 PowerShell 执行命令。要在那台电脑上工作，请在它上面安装 Biny 并用「远程访问」配对，或把它的 OpenSSH DefaultShell 设为 Git Bash 的 bash.exe。`;
}
