import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";

export interface SshHost {
  id: string;
  name: string;
  sshTarget: string;
  port?: number;
  identityFile?: string;
}

export interface SshRunOptions {
  timeoutMs?: number;
  stdin?: string | Uint8Array;
  signal?: AbortSignal;
  onStdout?(chunk: Buffer): void;
  onStderr?(chunk: Buffer): void;
  maxOutputBytes?: number;
}

export interface SshResult { stdout: string; stderr: string; exitCode: number; truncated?: boolean }

export class SshConnectionError extends Error {
  constructor(message: string, readonly mark: string) { super(message); this.name = "SshConnectionError"; }
}

export const defaultSshTimeoutMs = 30_000;
export const sshSignInGraceMs = 25_000;
const controlPersistSeconds = 600;
const controlCheckTimeoutMs = 3_000;
const defaultMaxOutputBytes = 16 * 1024 * 1024;

export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function cdScript(dir: string): string {
  if (dir === "~") return "cd \"$HOME\"";
  if (dir.startsWith("~/")) return `cd "$HOME"/${shellQuote(dir.slice(2))}`;
  return `cd ${shellQuote(dir)}`;
}

export function explainSshFailure(stderr: string): string {
  const text = stderr.trim();
  const lower = text.toLowerCase();
  if (lower.includes("permission denied")) return `${text} — 认证失败。远程项目只支持密钥登录（不会弹出密码输入），请检查 ssh-agent 或这台主机的 IdentityFile。`;
  if (lower.includes("host key verification failed") || lower.includes("remote host identification has changed")) return `${text} — 主机密钥已变化。请核实服务器后更新 ~/.ssh/known_hosts。`;
  if (lower.includes("could not resolve hostname")) return `${text} — 请检查主机名或网络。`;
  if (lower.includes("connection refused") || lower.includes("connection timed out") || lower.includes("no route to host") || lower.includes("network is unreachable")) {
    return `${text} — 主机不可达（网络断开、VPN 未连接或 sshd 未运行）。`;
  }
  return text;
}

export interface SshExecutorOptions {
  controlDir: string;
  sshBinary?: string;
  platform?: NodeJS.Platform;
}

export class SshExecutor {
  readonly binary: string;
  private readonly platform: NodeJS.Platform;
  private controlReady = false;

  constructor(private readonly options: SshExecutorOptions) {
    this.binary = options.sshBinary ?? process.env.BINY_SSH_BIN ?? "ssh";
    this.platform = options.platform ?? process.platform;
  }

  private get multiplexed(): boolean { return this.platform === "darwin" || this.platform === "linux"; }

  private controlPath(): string {
    if (!this.controlReady) {
      mkdirSync(this.options.controlDir, { recursive: true, mode: 0o700 });
      this.controlReady = true;
    }
    return path.join(this.options.controlDir, "%C");
  }

  args(host: SshHost, options: { tty?: boolean } = {}): string[] {
    const args = ["-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=4", "-o", "StrictHostKeyChecking=accept-new"];
    if (options.tty) args.push("-tt");
    else args.push("-o", "BatchMode=yes", "-T");
    if (this.multiplexed) args.push("-o", "ControlMaster=auto", "-o", `ControlPath=${this.controlPath()}`, "-o", `ControlPersist=${controlPersistSeconds}`);
    if (host.port) args.push("-p", String(host.port));
    if (host.identityFile) args.push("-i", host.identityFile);
    return args;
  }

  async controlAlive(host: SshHost): Promise<boolean> {
    if (!this.multiplexed) return false;
    const args = ["-o", `ControlPath=${this.controlPath()}`, ...(host.port ? ["-p", String(host.port)] : []), "-O", "check", host.sshTarget];
    return await new Promise<boolean>(resolve => {
      const child = spawn(this.binary, args, { stdio: "ignore", windowsHide: true });
      const timer = setTimeout(() => { child.kill("SIGKILL"); resolve(false); }, controlCheckTimeoutMs);
      child.once("error", () => { clearTimeout(timer); resolve(false); });
      child.once("close", code => { clearTimeout(timer); resolve(code === 0); });
    });
  }

  async resetControl(host: SshHost): Promise<void> {
    if (!this.multiplexed) return;
    const args = ["-o", `ControlPath=${this.controlPath()}`, ...(host.port ? ["-p", String(host.port)] : []), "-O", "exit", host.sshTarget];
    await new Promise<void>(resolve => {
      const child = spawn(this.binary, args, { stdio: "ignore", windowsHide: true });
      const timer = setTimeout(() => { child.kill("SIGKILL"); resolve(); }, 5_000);
      child.once("error", () => { clearTimeout(timer); resolve(); });
      child.once("close", () => { clearTimeout(timer); resolve(); });
    });
  }

  async run(host: SshHost, script: string, options: SshRunOptions = {}): Promise<SshResult> {
    return await this.exec(host, `sh -c ${shellQuote(script)}`, options);
  }

  async exec(host: SshHost, remoteCommand: string, options: SshRunOptions = {}): Promise<SshResult> {
    if (options.signal?.aborted) throw abortError();
    const signingIn = !(await this.controlAlive(host));
    const timeoutMs = (options.timeoutMs ?? defaultSshTimeoutMs) + (signingIn ? sshSignInGraceMs : 0);
    const maxOutput = options.maxOutputBytes ?? defaultMaxOutputBytes;
    return await new Promise<SshResult>((resolve, reject) => {
      const child = spawn(this.binary, [...this.args(host), host.sshTarget, remoteCommand], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let outputBytes = 0;
      let truncated = false;
      let settled = false;
      const finish = (action: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", abort);
        action();
      };
      const collect = (target: Buffer[], chunk: Buffer, listener?: (chunk: Buffer) => void): void => {
        listener?.(chunk);
        if (truncated) return;
        outputBytes += chunk.length;
        if (outputBytes > maxOutput) {
          truncated = true;
          target.push(chunk.subarray(0, Math.max(0, chunk.length - (outputBytes - maxOutput))));
          child.kill("SIGKILL");
          return;
        }
        target.push(chunk);
      };
      const abort = (): void => { child.kill("SIGKILL"); finish(() => reject(abortError())); };
      options.signal?.addEventListener("abort", abort, { once: true });
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
        void (async () => {
          const kind = !this.multiplexed ? "unknown" : signingIn && !(await this.controlAlive(host)) ? "sign-in" : "command";
          await this.resetControl(host);
          finish(() => reject(timeoutError(host, Math.round(timeoutMs / 1000), kind)));
        })();
      }, timeoutMs);
      child.stdout.on("data", (chunk: Buffer) => collect(stdout, chunk, options.onStdout));
      child.stderr.on("data", (chunk: Buffer) => collect(stderr, chunk, options.onStderr));
      child.once("error", (error: NodeJS.ErrnoException) => finish(() => reject(error.code === "ENOENT"
        ? new SshConnectionError("这台电脑上找不到 ssh 命令。请安装 OpenSSH 客户端后再使用远程主机。", "ssh not found")
        : error)));
      child.once("close", code => {
        if (timedOut) return;
        const errorText = Buffer.concat(stderr).toString("utf8");
        if (code === 255 && !truncated) {
          finish(() => reject(new SshConnectionError(`无法通过 SSH 连接 ${host.name}：${explainSshFailure(errorText) || "连接失败。"}`, "connection failed")));
          return;
        }
        finish(() => resolve({ stdout: Buffer.concat(stdout).toString("utf8"), stderr: errorText, exitCode: code ?? -1, truncated: truncated ? true : undefined }));
      });
      child.stdin.on("error", () => undefined);
      if (options.stdin !== undefined) child.stdin.end(options.stdin);
      else child.stdin.end();
    });
  }
}

function timeoutError(host: SshHost, seconds: number, kind: "sign-in" | "command" | "unknown"): SshConnectionError {
  if (kind === "sign-in") {
    return new SshConnectionError(`SSH 登录 ${host.name} 在 ${seconds} 秒后超时。请在终端运行 ssh ${host.sshTarget} 看卡在哪一步：可能需要在密钥管理器里批准、触碰安全密钥，或改用密钥登录；如果只是慢，服务器可能在反查地址，在 sshd 配置里设置 UseDNS no 可以解决。`,
      `SSH sign-in timed out after ${seconds}s`);
  }
  if (kind === "command") {
    return new SshConnectionError(`已连接 ${host.name}，但命令在 ${seconds} 秒内没有完成。Biny 已重置这条连接，请重试；如果反复出现，检查远端 shell 启动文件（~/.bashrc、~/.zshenv 等）或较慢的网络磁盘。`,
      `SSH command timed out after ${seconds}s`);
  }
  return new SshConnectionError(`SSH 命令在 ${seconds} 秒后超时。请在终端运行 ssh ${host.sshTarget} 确认是登录慢还是命令慢。`, `SSH command timed out after ${seconds}s`);
}

function abortError(): Error {
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
}
