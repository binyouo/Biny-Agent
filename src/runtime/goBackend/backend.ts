import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { GoBackendConfig } from "../../config/schema.js";
import { GoBackendClient } from "./client.js";
import type { GoBackendFallback } from "./fallbackLog.js";
import { GoBackendError, type GoBackendFailureReason } from "./protocol.js";

/** base64 之后仍放得进一帧。 */
export const goBackendMaxInputBytes = 8 * 1024 * 1024;

export type GoBackendModule = keyof GoBackendConfig["modules"];

export interface GoBackendOptions {
  settings: GoBackendConfig;
  /** 默认是 Biny 自身的安装根目录，不是用户打开的工作区。 */
  projectRoot?: string;
  args?: string[];
  handshakeTimeoutMs?: number;
  closeTimeoutMs?: number;
  maxConsecutiveTimeouts?: number;
  /** 失败后多久不再尝试 Go，默认 30 秒。 */
  cooldownMs?: number;
  /** 单调时钟，单位毫秒。 */
  now?: () => number;
  /** 每次回退时调用，开关关闭时不调用。 */
  onFallback?: (fallback: GoBackendFallback) => void;
}

export interface GoBackendCall<T> {
  method: string;
  /** 开关打开后、启动进程之前调用。抛出 GoBackendError 表示 Go 处理不了这次输入，以它的原因回退。 */
  check?: () => void;
  /** 确定要发请求时才调用。 */
  params?: () => Record<string, unknown>;
  /** params 里 base64 内容编码前的字节数，超过 goBackendMaxInputBytes 时直接使用原有实现。 */
  inputBytes?: number;
  timeoutMs: number;
  signal?: AbortSignal;
  /** 校验并转换 Go 返回的 result，抛错时按 invalid_result 回退。 */
  parse: (result: unknown) => T | Promise<T>;
  /** 原有实现。Go 超时或中途退出后也会执行，因此只能接入可以安全重做的操作。 */
  typescript: () => T | Promise<T>;
}

export type GoBackendOutcome<T> =
  | { source: "go"; value: T }
  /** 模块开关关闭时没有 fallback。 */
  | { source: "typescript"; value: T; fallback?: { reason: GoBackendFailureReason; message: string } };

/** 模块调用 Go 后端的入口。首次需要时才启动子进程，之后复用；创建者负责 close。 */
export class GoBackend {
  private readonly clients = new Set<GoBackendClient>();
  private closed = false;
  private failuresSinceReply = 0;
  /** 进程异常退出或连接级错误的次数，只在收到成功的回复时清零：先回一条拒绝再崩溃的进程不算有用。 */
  private crashesSinceSuccess = 0;
  private serverVersion: string | undefined;
  private cooldown: { until: number; reason: GoBackendFailureReason } | undefined;
  /** 每个方法因连续等不到回复让进程被结束的次数，以及由此而来的暂停。这个方法收到任何回复就清除。 */
  private readonly stalls = new Map<string, { count: number; until?: number }>();

  constructor(private readonly options: GoBackendOptions) {}

  async run<T>(module: GoBackendModule, call: GoBackendCall<T>): Promise<GoBackendOutcome<T>> {
    const { settings } = this.options;
    if (!settings.enabled || !settings.modules[module]) return { source: "typescript", value: await call.typescript() };
    let failure: GoBackendError;
    try {
      call.signal?.throwIfAborted();
      if (call.inputBytes !== undefined && call.inputBytes > goBackendMaxInputBytes) {
        throw new GoBackendError("input_too_large", `Input is ${String(call.inputBytes)} bytes, over the ${String(goBackendMaxInputBytes)}-byte limit.`);
      }
      call.check?.();
      const client = this.connect(call.method);
      let result: unknown;
      try {
        result = await client.request(call.method, call.params?.() ?? {}, { timeoutMs: call.timeoutMs, signal: call.signal });
      } finally {
        this.serverVersion = client.serverVersion ?? this.serverVersion;
      }
      try {
        const value = await call.parse(result);
        call.signal?.throwIfAborted();
        return { source: "go", value };
      } catch (error) {
        throw new GoBackendError("invalid_result", `Go backend returned an unusable ${call.method} result.`, { cause: error });
      }
    } catch (error) {
      // 调用方自己取消时没有人需要结果，不回退。
      call.signal?.throwIfAborted();
      if (!(error instanceof GoBackendError)) throw error;
      failure = error;
    }
    this.options.onFallback?.({ module, reason: failure.reason, serverVersion: this.serverVersion });
    return { source: "typescript", value: await call.typescript(), fallback: { reason: failure.reason, message: failure.message } };
  }

  /** 等待所有子进程退出并释放句柄。之后的调用以 client_closed 回退。 */
  async close(): Promise<void> {
    this.closed = true;
    const failed = (await Promise.allSettled([...this.clients].map(async client => await client.close()))).find(result => result.status === "rejected");
    if (failed) throw failed.reason;
  }

  private connect(method: string): GoBackendClient {
    if (this.closed) throw new GoBackendError("client_closed", "Go backend is closed.");
    if (this.cooldown && this.now() < this.cooldown.until) throw new GoBackendError("cooling_down", `Go backend is paused after ${this.cooldown.reason}.`);
    const stalledUntil = this.stalls.get(method)?.until;
    if (stalledUntil !== undefined && this.now() < stalledUntil) throw new GoBackendError("cooling_down", `Go backend ${method} is paused after process_unresponsive.`);
    for (const client of this.clients) {
      if (client.state === "open") return client;
      if (client.state === "stopped") this.clients.delete(client);
    }
    const { settings, projectRoot, args, handshakeTimeoutMs, closeTimeoutMs, maxConsecutiveTimeouts } = this.options;
    const binaryPath = resolveBinary(projectRoot ?? installRoot(), settings.binaryPath);
    try {
      const client = new GoBackendClient({
        binaryPath, args, clientVersion: installedVersion(), handshakeTimeoutMs, closeTimeoutMs, maxConsecutiveTimeouts,
        onFailure: (error, ready, stalledMethod) => this.recordFailure(error, ready, stalledMethod),
        onReply: (method, ok) => this.recordReply(method, ok)
      });
      this.clients.add(client);
      return client;
    } catch (error) {
      if (error instanceof GoBackendError) this.recordFailure(error, false);
      throw error;
    }
  }

  /**
   * 没能启动或握手就立即冷却。已经可用的进程失败时先重建一次，新进程在收到任何业务请求的回复之前又失败才冷却。
   * 异常退出和连接级错误再单独计一次，只有成功的回复才让它重新计数：每个进程都先回一条拒绝再崩溃时，
   * 上面的计数每次都被清零，靠这个计数在第二次时冷却。
   * 一个方法连续等不到回复让进程被结束时另记在这个方法上：别的方法还有回复，上面的计数会被清零，整体永远不冷却。
   * 同一个方法第二次这样，就只暂停这个方法，其他方法照常使用 Go。
   */
  private recordFailure(error: GoBackendError, ready: boolean, stalledMethod?: string): void {
    const until = this.now() + (this.options.cooldownMs ?? 30_000);
    this.failuresSinceReply += 1;
    // 等不到回复而被结束的进程另算：它只看有没有回复，见 recordReply。
    if (error.reason !== "process_unresponsive") this.crashesSinceSuccess += 1;
    if (!ready || this.failuresSinceReply >= 2 || this.crashesSinceSuccess >= 2) this.cooldown = { until, reason: error.reason };
    if (stalledMethod === undefined) return;
    const stall = this.stalls.get(stalledMethod) ?? { count: 0 };
    this.stalls.set(stalledMethod, stall);
    stall.count += 1;
    if (stall.count >= 2) stall.until = until;
  }

  /**
   * 进程对这个方法回了话，内容不论（成功、拒绝、它自己报告的超时）：它有反应，按「等不到回复」计的两个数都重新开始。
   * 异常退出的计数只在回复成功时重新开始。
   */
  private recordReply(method: string, ok: boolean): void {
    this.failuresSinceReply = 0;
    if (ok) this.crashesSinceSuccess = 0;
    this.stalls.delete(method);
  }

  private now(): number {
    return this.options.now?.() ?? performance.now();
  }
}

/** 配置了 binaryPath 就只用它，写错时报 binary_not_found，不悄悄换成默认位置的另一个版本。 */
function resolveBinary(root: string, configured?: string): string {
  const file = path.resolve(root, configured ?? `out/native/biny-server${process.platform === "win32" ? ".exe" : ""}`);
  if (!statSync(file, { throwIfNoEntry: false })?.isFile()) throw new GoBackendError("binary_not_found", `Go backend binary not found: ${file}`);
  return file;
}

/** 源码、dist 和打包后的 out/main 离根目录的层数不同，因此向上找最近的 package.json。 */
function installRoot(): string {
  const start = path.dirname(fileURLToPath(import.meta.url));
  for (let directory = start; ; directory = path.dirname(directory)) {
    if (existsSync(path.join(directory, "package.json"))) return directory;
    if (directory === path.dirname(directory)) return start;
  }
}

function installedVersion(): string {
  try {
    const { version } = JSON.parse(readFileSync(path.join(installRoot(), "package.json"), "utf8")) as { version?: unknown };
    return typeof version === "string" ? version : "unknown";
  } catch {
    return "unknown";
  }
}
