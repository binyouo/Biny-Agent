import { spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

/** 一台经 SSH 访问的主机；sshTarget 是 ~/.ssh/config 别名或 user@host，主机名和用户由 ssh 自己解析。 */
export interface SshHost {
  id: string;
  name: string;
  sshTarget: string;
  port?: number;
  identityFile?: string;
}

export interface SshRunOptions {
  /** 命令本身的时长上限；连接尚未建立时另加登录宽限。 */
  timeoutMs?: number;
  stdin?: string | Uint8Array;
  signal?: AbortSignal;
  /** 输出到达时回调，供长命令流式展示；返回结果仍包含完整输出。 */
  onStdout?(chunk: Buffer): void;
  onStderr?(chunk: Buffer): void;
  /** 输出上限（字节），超出后截断并结束命令。 */
  maxOutputBytes?: number;
}

export interface SshResult { stdout: string; stderr: string; exitCode: number; truncated?: boolean }

/** 连接失败（ssh 退出码 255）或超时；message 是给用户看的说明，output 是超时前已经收到的输出。 */
export class SshConnectionError extends Error {
  constructor(message: string, readonly mark: string, readonly output?: { stdout: string; stderr: string }) { super(message); this.name = "SshConnectionError"; }
}

export const defaultSshTimeoutMs = 30_000;
/** 首次连接需要用户批准密钥、碰安全密钥或等服务器反查地址，单独给这段时间。 */
export const sshSignInGraceMs = 25_000;
const controlPersistSeconds = 600;
const controlCheckTimeoutMs = 3_000;
const defaultMaxOutputBytes = 16 * 1024 * 1024;
/** 请远端结束命令后等它回应的时间；远端先发 TERM，2 秒后再发 KILL。 */
const stopGraceMs = 5_000;

/**
 * 只结束本机的 ssh 并不会结束远端命令，所以命令（$1）放在自己的进程组里，旁边留一个看守读标准输入：
 * 收到 stop，或连接断开而命令还在时，结束整组。命令正常结束后，它留在后台的进程不受影响。
 */
const supervisor = "exec 3<&0 </dev/null; (trap '' TERM; read -r word <&3; [ \"$word\" = stop ] || kill -0 $$ || exit 0; "
  + "kill -TERM -$$ || kill -TERM $$; sleep 2; kill -KILL -$$ || kill -KILL $$) >/dev/null 2>&1 & exec 3<&-; exec sh -c \"$1\"";
/** 用 setsid 建立进程组；macOS 没有这个命令，改用 sh 的作业控制（不支持的 shell 会报错退出，先在子 shell 里试）。 */
const launcher = "if command -v setsid >/dev/null 2>&1; then setsid sh -c \"$2\" sh \"$1\"; else (set -m) 2>/dev/null && set -m 2>/dev/null; sh -c \"$2\" sh \"$1\"; fi; exit $?";

/** POSIX sh 单引号转义。 */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

/** 进入远端目录的 sh 片段：~ 与 ~/x 相对 $HOME 展开，其余路径原样引用。 */
export function cdScript(dir: string): string {
  if (dir === "~") return "cd \"$HOME\"";
  if (dir.startsWith("~/")) return `cd "$HOME"/${shellQuote(dir.slice(2))}`;
  return `cd ${shellQuote(dir)}`;
}

/** 把 ssh 的 stderr 归成用户能处理的几类原因；未识别的原样返回。 */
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
  /** ControlMaster 套接字目录；同一主机的命令复用一条已登录的连接。 */
  controlDir: string;
  sshBinary?: string;
  platform?: NodeJS.Platform;
}

/** 以 BatchMode 运行 ssh：不弹密码，首次自动接受主机密钥、之后密钥变化即失败，并复用 ControlMaster 连接。 */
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

  /** 已登录的共享连接是否还在；不支持多路复用的平台总是 false。 */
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

  /** 关闭共享连接；超时或出错时下一次命令会重新登录。 */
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

  /** 在远端以 sh -c 执行脚本；远端登录 shell 不同也按 POSIX sh 解释。停止和超时会结束远端命令；标准输入要传数据时留不出这条通道。 */
  async run(host: SshHost, script: string, options: SshRunOptions = {}): Promise<SshResult> {
    if (options.stdin !== undefined) return await this.exec(host, `sh -c ${shellQuote(script)}`, options);
    return await this.exec(host, `sh -c ${[launcher, "sh", script, supervisor].map(shellQuote).join(" ")}`, options, true);
  }

  /** 执行原样的远端命令行（由远端登录 shell 解释）；连接失败抛 SshConnectionError，命令失败按退出码返回。 */
  async exec(host: SshHost, remoteCommand: string, options: SshRunOptions = {}, supervised = false): Promise<SshResult> {
    if (options.signal?.aborted) throw abortError();
    const signingIn = !(await this.controlAlive(host));
    if (options.signal?.aborted) throw abortError();
    const timeoutMs = (options.timeoutMs ?? defaultSshTimeoutMs) + (signingIn ? sshSignInGraceMs : 0);
    const maxOutput = options.maxOutputBytes ?? defaultMaxOutputBytes;
    return await new Promise<SshResult>((resolve, reject) => {
      const child = spawn(this.binary, [...this.args(host), host.sshTarget, remoteCommand], { cwd: process.env.SystemRoot, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let outputBytes = 0;
      let truncated = false;
      let settled = false;
      const text = (chunks: Buffer[]): string => Buffer.concat(chunks).toString("utf8");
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
      const closed = new Promise<true>(done => child.once("close", () => done(true)));
      // 先标记再结束进程：随后的 close 事件不能把停止和超时当成普通退出交出去。
      let stopping = false;
      /** 结束命令并返回原因：command 表示远端已确认结束；其余是没有等到回应，按是否登录过区分。 */
      const stop = async (): Promise<"command" | "sign-in" | "stalled" | "unknown"> => {
        const signedIn = !signingIn || await this.controlAlive(host);
        let answered = false;
        if (supervised && (signedIn || !this.multiplexed)) {
          child.stdin.end("stop\n");
          answered = await Promise.race([closed, delay(stopGraceMs, false, { ref: false })]);
        }
        child.kill("SIGKILL");
        return answered ? "command" : !this.multiplexed ? "unknown" : signedIn ? "stalled" : "sign-in";
      };
      const abort = (): void => {
        if (stopping) return;
        stopping = true;
        void stop().then(() => finish(() => reject(abortError())));
      };
      options.signal?.addEventListener("abort", abort, { once: true });
      const timer = setTimeout(() => {
        if (stopping) return;
        stopping = true;
        void (async () => {
          const kind = await stop();
          // 其他会话也在用这条共享连接，只有它没有回应时才关闭。
          if (kind !== "command") await this.resetControl(host);
          finish(() => reject(timeoutError(host, Math.round(timeoutMs / 1000), kind, { stdout: text(stdout), stderr: text(stderr) })));
        })();
      }, timeoutMs);
      child.stdout.on("data", (chunk: Buffer) => collect(stdout, chunk, options.onStdout));
      child.stderr.on("data", (chunk: Buffer) => collect(stderr, chunk, options.onStderr));
      child.once("error", (error: NodeJS.ErrnoException) => finish(() => reject(error.code === "ENOENT"
        ? new SshConnectionError("这台电脑上找不到 ssh 命令。请安装 OpenSSH 客户端后再使用远程主机。", "ssh not found")
        : error)));
      child.once("close", code => {
        if (stopping) return;
        const errorText = text(stderr);
        if (code === 255 && !truncated) {
          finish(() => reject(new SshConnectionError(`无法通过 SSH 连接 ${host.name}：${explainSshFailure(errorText) || "连接失败。"}`, "connection failed")));
          return;
        }
        finish(() => resolve({ stdout: text(stdout), stderr: errorText, exitCode: code ?? -1, truncated: truncated ? true : undefined }));
      });
      child.stdin.on("error", () => undefined);
      if (!supervised) child.stdin.end(options.stdin);
    });
  }
}

function timeoutError(host: SshHost, seconds: number, kind: "sign-in" | "command" | "stalled" | "unknown", output: { stdout: string; stderr: string }): SshConnectionError {
  if (kind === "sign-in") {
    return new SshConnectionError(`SSH 登录 ${host.name} 在 ${seconds} 秒后超时。请在终端运行 ssh ${host.sshTarget} 看卡在哪一步：可能需要在密钥管理器里批准、触碰安全密钥，或改用密钥登录；如果只是慢，服务器可能在反查地址，在 sshd 配置里设置 UseDNS no 可以解决。`,
      `SSH sign-in timed out after ${seconds}s`);
  }
  if (kind === "command") return new SshConnectionError(`命令在 ${seconds} 秒内没有完成，已在 ${host.name} 上停止。`, `SSH command timed out after ${seconds}s`, output);
  if (kind === "stalled") {
    return new SshConnectionError(`已连接 ${host.name}，但命令在 ${seconds} 秒内没有完成。Biny 已重置这条连接，请重试；如果反复出现，检查远端 shell 启动文件（~/.bashrc、~/.zshenv 等）或较慢的网络磁盘。`,
      `SSH command timed out after ${seconds}s`, output);
  }
  return new SshConnectionError(`SSH 命令在 ${seconds} 秒后超时。请在终端运行 ssh ${host.sshTarget} 确认是登录慢还是命令慢。`, `SSH command timed out after ${seconds}s`, output);
}

function abortError(): Error {
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
}
