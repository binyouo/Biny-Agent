import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { remoteDaemonSource } from "./daemonSource.js";
import { SshConnectionError, shellQuote, type SshExecutor, type SshHost } from "./ssh.js";

/** 远端文件助手报告的错误；code 沿用 Node 的 errno 名称（ENOENT、EEXIST、ECHANGED 等）。 */
export class RemoteFileError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = "RemoteFileError"; }
}

const daemonName = `biny-remote-${createHash("sha256").update(remoteDaemonSource).digest("hex").slice(0, 12)}.mjs`;
const daemonPath = `"$HOME"/.cache/biny/${daemonName}`;
const startTimeoutMs = 30_000;
const defaultCallTimeoutMs = 60_000;

// 非交互登录 shell 里 PATH 往往不含版本管理器安装的 node；依次查常见位置，最后问用户的交互 shell。
const findRuntime = [
  "RUNTIME=$(command -v node || command -v nodejs || command -v bun)",
  "if [ -z \"$RUNTIME\" ]; then for c in \"$HOME\"/.cache/biny/node/bin/node /usr/local/bin/node /opt/homebrew/bin/node /home/linuxbrew/.linuxbrew/bin/node /snap/bin/node \"$HOME\"/.volta/bin/node \"$HOME\"/.bun/bin/bun \"$HOME\"/.nodenv/shims/node \"$HOME\"/.asdf/shims/node \"$HOME\"/.local/share/mise/shims/node \"$HOME\"/.nvm/versions/node/*/bin/node \"$HOME\"/.local/share/fnm/node-versions/*/installation/bin/node; do [ -x \"$c\" ] && RUNTIME=$c; done; fi",
  "if [ -z \"$RUNTIME\" ] && [ -n \"$SHELL\" ]; then for f in -ic -lic; do RUNTIME=$(\"$SHELL\" $f 'printf __BINY_RT__; node -p process.execPath 2>/dev/null || bun -p process.execPath' </dev/null 2>/dev/null | sed -n 's/^.*__BINY_RT__//p' | tail -n1); case $RUNTIME in /*) [ -x \"$RUNTIME\" ] && break;; esac; RUNTIME=; done; fi"
].join("; ");

interface Pending { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }

/**
 * 每台远程主机一个常驻文件助手进程，请求按 id 复用一条 SSH 会话。超时时结束进程，共享连接没有回应才重置，
 * 下一次调用重新启动；远端没有 Node/Bun 时报错说明，命令类工具不受影响。
 */
export class RemoteDaemon {
  private child?: ChildProcessWithoutNullStreams;
  private starting?: Promise<ChildProcessWithoutNullStreams>;
  private readonly pending = new Map<number, Pending>();
  private nextId = 1;
  private stderrTail = "";
  private disposed = false;
  home?: string;
  platform?: string;

  constructor(private readonly host: SshHost, private readonly ssh: SshExecutor) {}

  async call<T>(method: string, params: Record<string, unknown> = {}, timeoutMs = defaultCallTimeoutMs): Promise<T> {
    const child = await this.start();
    return await this.send<T>(child, method, params, timeoutMs);
  }

  private async send<T>(child: ChildProcessWithoutNullStreams, method: string, params: Record<string, unknown>, timeoutMs: number): Promise<T> {
    this.assertActive();
    if (this.child !== child) throw new SshConnectionError("与远程文件助手的连接已重置。", "remote helper reset");
    const id = this.nextId++;
    const request = JSON.stringify({ id, method, params });
    return await new Promise<T>((resolve, reject) => {
      // 只有派发后失去回执的变更才是结果未知，启动失败和助手明确返回的错误仍按原样报告。
      const fail = (error: Error) => {
        if (!(error instanceof RemoteFileError) && (method === "writeFile" || method === "rm" || method === "rename")) {
          reject(new RemoteFileError("EUNCERTAIN", error.message + " 操作结果未知，请先确认远程文件状态。"));
        } else reject(error);
      };
      const timer = setTimeout(() => {
        this.pending.delete(id);
        fail(new SshConnectionError(`远程文件操作超时（${method}）：SSH 连接可能已经断开。`, "remote file operation timed out"));
        this.restart();
      }, timeoutMs);
      this.pending.set(id, { resolve: value => resolve(value as T), reject: fail, timer });
      child.stdin.write(`${request}\n`);
    });
  }

  dispose(): void {
    this.disposed = true;
    this.stop(new Error("远程主机已移除。"));
  }

  private restart(): void {
    this.stop(new SshConnectionError("与远程文件助手的连接已重置。", "remote helper reset"));
    // 其他会话也在用这条共享连接：用一条空命令试一下，没有回应时 run 会关闭它。
    void this.ssh.run(this.host, ":", { timeoutMs: 5_000 }).catch(() => undefined);
  }

  private stop(reason: Error): void {
    const child = this.child;
    this.child = undefined;
    this.starting = undefined;
    child?.kill("SIGTERM");
    for (const [id, entry] of this.pending) { clearTimeout(entry.timer); entry.reject(reason); this.pending.delete(id); }
  }

  private assertActive(): void {
    if (this.disposed) throw new Error("远程主机已移除。");
  }

  private async start(): Promise<ChildProcessWithoutNullStreams> {
    this.assertActive();
    if (this.starting) return await this.starting;
    if (this.child) return this.child;
    const starting = this.starting = this.launch();
    try {
      return await starting;
    } catch (error) {
      if (this.starting === starting) this.stop(error instanceof Error ? error : new Error(String(error)));
      throw error;
    } finally {
      if (this.starting === starting) this.starting = undefined;
    }
  }

  private async upload(): Promise<void> {
    const present = await this.ssh.run(this.host, `[ -f ${daemonPath} ] && echo __BINY_PRESENT__ || echo __BINY_MISSING__`, { timeoutMs: 20_000 });
    this.assertActive();
    if (present.stdout.includes("__BINY_PRESENT__")) return;
    const written = await this.ssh.run(this.host, `mkdir -p "$HOME"/.cache/biny && cat > ${daemonPath}.$$.tmp && mv ${daemonPath}.$$.tmp ${daemonPath}`, { stdin: remoteDaemonSource, timeoutMs: 30_000 });
    if (written.exitCode !== 0) throw new Error(`无法把文件助手上传到 ${this.host.name}：${written.stderr.trim() || `退出码 ${written.exitCode}`}`);
  }

  private async launch(): Promise<ChildProcessWithoutNullStreams> {
    await this.upload();
    this.assertActive();
    const script = `${findRuntime}; [ -n "$RUNTIME" ] || { echo __BINY_NO_RUNTIME__ >&2; exit 95; }; exec "$RUNTIME" ${daemonPath} --stdio`;
    const child = spawn(this.ssh.binary, [...this.ssh.args(this.host), this.host.sshTarget, `sh -lc ${shellQuote(script)}`], { cwd: process.env.SystemRoot, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    this.child = child;
    this.stderrTail = "";
    child.stderr.on("data", (chunk: Buffer) => { this.stderrTail = (this.stderrTail + chunk.toString("utf8")).slice(-4000); });
    child.stdin.on("error", () => undefined);
    const ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new SshConnectionError(`启动 ${this.host.name} 上的文件助手超时。`, "remote helper start timed out")); }, startTimeoutMs);
      const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
      lines.on("line", line => {
        let message: { id?: number | null; event?: string; result?: unknown; error?: { code?: string; message?: string } };
        try { message = JSON.parse(line); } catch { return; }
        if (message.event === "ready") { clearTimeout(timer); resolve(); return; }
        if (typeof message.id !== "number") return;
        const entry = this.pending.get(message.id);
        if (!entry) return;
        this.pending.delete(message.id);
        clearTimeout(entry.timer);
        if (message.error) entry.reject(new RemoteFileError(message.error.code ?? "EUNKNOWN", message.error.message ?? "远程文件操作失败。"));
        else entry.resolve(message.result);
      });
      child.once("error", error => { clearTimeout(timer); reject(error); });
      child.once("close", code => {
        clearTimeout(timer);
        if (this.child === child) this.stop(new SshConnectionError(`与 ${this.host.name} 的文件助手连接已断开。`, "remote helper closed"));
        if (code === 95 || this.stderrTail.includes("__BINY_NO_RUNTIME__")) {
          reject(new Error(`${this.host.name} 上没有 Node.js 或 Bun，读写文件的工具不可用；命令仍可执行。请在远程主机上安装 Node.js 16 以上版本。`));
        } else reject(new SshConnectionError(`${this.host.name} 上的文件助手启动失败：${this.stderrTail.trim() || `退出码 ${code}`}`, "remote helper failed"));
      });
    });
    await ready;
    const hello = await this.send<{ home: string; platform: string }>(child, "hello", {}, 15_000);
    this.home = hello.home;
    this.platform = hello.platform;
    return child;
  }
}
