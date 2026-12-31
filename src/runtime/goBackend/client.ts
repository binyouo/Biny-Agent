import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import type { z } from "zod";
import { redactSecrets } from "../../utils/redaction.js";
import { encodeFrame, FrameDecoder, GoBackendError, goBackendMethodRevisions, goBackendProtocolVersion, helloResultSchema, responseSchema, serverError } from "./protocol.js";

const maxTimerMs = 2_147_483_647;
/** 进程退出后，留给已写入管道的响应的读取时间。 */
const drainTimeoutMs = 200;
const killTimeoutMs = 1_000;
const maxStderrTail = 2_000;
/** 最多记住多少个本端已经超时、还在等迟到回复的请求。超出时丢掉最早的，它的回复晚到也不再算。 */
const maxOverdueRequests = 1_024;
/** 不继承调用方的环境，其中可能有模型密钥。只保留系统目录和临时目录。 */
const inheritedEnv = ["SystemRoot", "TMPDIR", "TEMP", "TMP"];

export interface GoBackendClientOptions {
  binaryPath: string;
  args?: string[];
  clientVersion: string;
  handshakeTimeoutMs?: number;
  /** 关闭标准输入后等待服务端自行退出的上限，默认略长于服务端 2 秒的收尾时间。 */
  closeTimeoutMs?: number;
  /** 连续多少次请求等不到回复后结束进程，默认 2。全部请求合计一次，每个方法再各计一次，见 countTimeout。 */
  maxConsecutiveTimeouts?: number;
  /** 服务端对某个业务请求回了话时调用：成功、带 id 的拒绝、它自己报告的超时都算，本端超时之后才到的也算。 */
  onReply?: (method: string, ok: boolean) => void;
  /**
   * 连接因失败而结束时调用一次，正常关闭不调用。ready 表示握手已经完成。
   * stalledMethod 是连续超时达到阈值的那个方法，其他原因的失败没有。
   */
  onFailure?: (error: GoBackendError, ready: boolean, stalledMethod?: string) => void;
}

export interface GoBackendRequestOptions {
  timeoutMs: number;
  signal?: AbortSignal;
}

type Hello = z.infer<typeof helloResultSchema>;

interface PendingRequest {
  method: string;
  resolve: (result: unknown) => void;
  reject: (error: unknown) => void;
}

/** 一个 biny-server 子进程及其连接。失败或关闭后不再复用，由 GoBackend 按需新建。 */
export class GoBackendClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly decoder = new FrameDecoder();
  private readonly pending = new Map<string, PendingRequest>();
  private readonly exited: Promise<void>;
  private readonly hello: Promise<Hello>;
  private readonly closeTimeoutMs: number;
  private readonly maxConsecutiveTimeouts: number;
  private readonly onFailure: GoBackendClientOptions["onFailure"];
  /** 握手完成后才有。 */
  serverVersion: string | undefined;
  private nextId = 1;
  private ready = false;
  private consecutiveTimeouts = 0;
  private timeoutsCountFrom = 0;
  private readonly onReply: GoBackendClientOptions["onReply"];
  /** 每个方法自己连续等不到回复的次数，这个方法收到任何回复都清零。 */
  private readonly methodTimeouts = new Map<string, { count: number; countFrom: number }>();
  /** 本端已经超时、服务端还没有回复的请求：id 到方法。 */
  private readonly overdue = new Map<string, string>();
  private stderrTail = "";
  private drainTimer: NodeJS.Timeout | undefined;
  private failure: GoBackendError | undefined;
  private stopping: Promise<void> | undefined;
  private stopped = false;

  constructor(options: GoBackendClientOptions) {
    this.closeTimeoutMs = options.closeTimeoutMs ?? 3_000;
    this.maxConsecutiveTimeouts = options.maxConsecutiveTimeouts ?? 2;
    this.onFailure = options.onFailure;
    this.onReply = options.onReply;
    try {
      this.child = spawn(options.binaryPath, options.args ?? [], {
        cwd: path.dirname(options.binaryPath), stdio: "pipe", windowsHide: true,
        env: Object.fromEntries(inheritedEnv.map(name => [name, process.env[name]]))
      });
    } catch (error) {
      throw spawnFailed(error);
    }
    const { child } = this;
    this.exited = new Promise(resolve => { child.once("exit", () => resolve()); });
    child.on("error", error => {
      // 启动之后的 error 只来自结束进程失败，由 stop 的等待上限处理。
      if (child.pid === undefined) this.fail(spawnFailed(error));
    });
    // 描述符耗尽时 Node 不创建标准流，只异步报告 error。
    if (child.pid !== undefined) this.attach();
    this.hello = this.handshake(options.clientVersion, options.handshakeTimeoutMs ?? 5_000);
    this.hello.catch(() => undefined);
  }

  get state(): "open" | "stopping" | "stopped" {
    return this.stopped ? "stopped" : this.failure ? "stopping" : "open";
  }

  /** signal 触发时以 signal.reason 拒绝，并通知服务端停止对应请求。 */
  async request(method: string, params: Record<string, unknown>, { timeoutMs, signal }: GoBackendRequestOptions): Promise<unknown> {
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > maxTimerMs) throw new RangeError(`Invalid Go backend timeout: ${String(timeoutMs)}`);
    const { methods, revisions } = await untilAborted(this.hello, signal);
    if (!methods.includes(method)) throw new GoBackendError("method_not_available", `Go backend does not provide ${method}.`);
    const expected = goBackendMethodRevisions[method];
    if (expected !== undefined && revisions?.[method] !== expected) {
      throw new GoBackendError("method_revision_mismatch", `Go backend provides ${method} revision ${String(revisions?.[method] ?? "unknown")}, expected ${String(expected)}.`);
    }
    return await this.send(method, params, timeoutMs, signal);
  }

  /** 关闭标准输入让服务端自行退出，超过上限才强制结束。重复调用等待同一次关闭。 */
  async close(): Promise<void> {
    this.end(new GoBackendError("client_closed", "Go backend client is closed."), this.closeTimeoutMs);
    await this.stopping;
  }

  private attach(): void {
    const { child } = this;
    child.stdout.on("data", (chunk: Buffer) => this.receive(chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-maxStderrTail);
    });
    // 版本不符等响应写完后进程随即退出，exit 可能先于这些数据到达，所以等管道读完（close）再判定失败。
    const drain = (): void => { if (!this.failure) this.drainTimer ??= setTimeout(() => this.failExited(), drainTimeoutMs); };
    child.once("exit", drain);
    child.once("close", () => this.failExited());
    child.stdout.once("close", drain).on("error", drain);
    child.stdin.on("error", drain);
    child.stderr.on("error", () => undefined);
  }

  private async handshake(clientVersion: string, timeoutMs: number): Promise<Hello> {
    try {
      const reply = await this.send("hello", { protocolVersion: goBackendProtocolVersion, clientVersion }, timeoutMs);
      const hello = helloResultSchema.safeParse(reply);
      if (!hello.success) throw new GoBackendError("handshake_failed", "Go backend sent an invalid hello result.", { cause: hello.error });
      if (hello.data.protocolVersion !== goBackendProtocolVersion) {
        throw new GoBackendError("protocol_version_mismatch", `Go backend speaks protocol ${String(hello.data.protocolVersion)}, expected ${String(goBackendProtocolVersion)}.`);
      }
      this.ready = true;
      this.serverVersion = hello.data.serverVersion;
      return hello.data;
    } catch (error) {
      // 连接已失败时保留那次的原因；服务端对 hello 的其他拒绝都归为握手失败。
      const known = error instanceof GoBackendError && ["protocol_version_mismatch", "handshake_timeout", "handshake_failed"].includes(error.reason);
      const failure = this.failure ?? (known ? error : new GoBackendError("handshake_failed", `Go backend rejected the handshake: ${error instanceof GoBackendError ? `${error.reason}: ${error.message}` : String(error)}`, { cause: error }));
      this.fail(failure);
      throw failure;
    }
  }

  private async send(method: string, params: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
    signal?.throwIfAborted();
    if (this.failure) throw this.failure;
    const id = String(this.nextId++);
    const isHello = method === "hello";
    const frame = encodeFrame({ id, method, params, deadlineMs: isHello ? undefined : timeoutMs });
    let timer: NodeJS.Timeout | undefined;
    let onAbort: (() => void) | undefined;
    let timedOut = false;
    try {
      return await new Promise<unknown>((resolve, reject) => {
        this.pending.set(id, { method, resolve, reject });
        timer = setTimeout(() => { timedOut = true; reject(new GoBackendError(isHello ? "handshake_timeout" : "deadline_exceeded", `Go backend did not answer ${method} within ${String(timeoutMs)} ms.`)); }, timeoutMs);
        onAbort = () => {
          reject(signal?.reason);
          // 不等确认。服务端对 cancel 和原请求的回复都对不上在途请求，会被忽略。
          if (!this.failure) this.child.stdin.write(encodeFrame({ id: String(this.nextId++), method: "cancel", params: { targetId: id } }));
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        // 启动失败时没有标准流，由 error 事件结束这次等待。
        if (this.child.pid !== undefined) this.child.stdin.write(frame);
      });
    } catch (error) {
      // 只有本端等不到回复才算。服务端自己报告的 deadline_exceeded 是一条回复，说明进程有反应。
      if (timedOut && !isHello) {
        this.overdue.set(id, method);
        const [oldest] = this.overdue.keys();
        if (this.overdue.size > maxOverdueRequests && oldest !== undefined) this.overdue.delete(oldest);
        this.countTimeout(method, Number(id));
      }
      throw error;
    } finally {
      clearTimeout(timer);
      if (onAbort) signal?.removeEventListener("abort", onAbort);
      this.pending.delete(id);
    }
  }

  /**
   * 上一次计数之前就已发出的请求属于同一批，一起超时只算一次。
   * 计两个数，任何一个达到阈值就结束进程：全部请求合计的，任何方法收到回复都清零，用来认出整个进程卡死；
   * 每个方法自己的，这个方法收到回复才清零。只有一个方法卡住而别的方法还有回复时，合计的那个永远到不了阈值。
   * 回复不看内容，见 replied。
   */
  private countTimeout(method: string, id: number): void {
    const own = this.methodTimeouts.get(method) ?? { count: 0, countFrom: 0 };
    this.methodTimeouts.set(method, own);
    if (id >= own.countFrom) {
      own.countFrom = this.nextId;
      own.count += 1;
    }
    if (id >= this.timeoutsCountFrom) {
      this.timeoutsCountFrom = this.nextId;
      this.consecutiveTimeouts += 1;
    }
    const stalled = own.count >= this.maxConsecutiveTimeouts;
    if (stalled) this.fail(new GoBackendError("process_unresponsive", `Go backend timed out ${String(own.count)} times in a row on ${method}.`), method);
    else if (this.consecutiveTimeouts >= this.maxConsecutiveTimeouts) {
      this.fail(new GoBackendError("process_unresponsive", `Go backend timed out ${String(this.consecutiveTimeouts)} times in a row.`));
    }
  }

  private receive(chunk: Buffer): void {
    if (this.failure) return;
    try {
      for (const message of this.decoder.push(chunk)) {
        const parsed = responseSchema.safeParse(message);
        if (!parsed.success) throw new GoBackendError("invalid_response", "Go backend sent an invalid response.", { cause: parsed.error });
        const response = parsed.data;
        if (response.id === "") {
          // 连接级错误，约定见 responseSchema。
          throw response.ok ? new GoBackendError("invalid_response", "Go backend sent a result without a request id.") : serverError(response.error);
        }
        // 超时或取消之后才到的回复没有对应的在途请求。
        const request = this.pending.get(response.id);
        const method = request?.method ?? this.overdue.get(response.id);
        if (method !== undefined && method !== "hello") this.replied(method, response.id, response.ok);
        if (response.ok) request?.resolve(response.result);
        else request?.reject(serverError(response.error));
      }
    } catch (error) {
      this.fail(error instanceof GoBackendError ? error : new GoBackendError("invalid_response", "Go backend response could not be read.", { cause: error }));
    }
  }

  /** 服务端对这个方法的一个请求回了话，不论内容：进程有反应，两个连续超时的计数都重新开始。 */
  private replied(method: string, id: string, ok: boolean): void {
    this.overdue.delete(id);
    this.consecutiveTimeouts = 0;
    // 只清次数，保留同一批的起点：只用一个方法时，两个计数的每一步都相同。
    const own = this.methodTimeouts.get(method);
    if (own) own.count = 0;
    this.onReply?.(method, ok);
  }

  private failExited(): void {
    const { exitCode, signalCode } = this.child;
    const log = redactSecrets(this.stderrTail.trim());
    this.fail(new GoBackendError("process_exited", `Go backend exited (${signalCode ?? `code ${String(exitCode)}`}).${log ? ` ${log}` : ""}`));
  }

  private fail(error: GoBackendError, stalledMethod?: string): void {
    if (this.failure) return;
    this.end(error, 0);
    this.onFailure?.(error, this.ready, stalledMethod);
  }

  private end(error: GoBackendError, graceMs: number): void {
    if (this.failure) return;
    this.failure = error;
    for (const request of this.pending.values()) request.reject(error);
    this.stopping = this.stop(graceMs);
    // 内部失败时没有人等待，结果留给之后的 close。
    this.stopping.catch(() => undefined);
  }

  private async stop(graceMs: number): Promise<void> {
    clearTimeout(this.drainTimer);
    const { child } = this;
    if (child.pid !== undefined) {
      child.stdin.end();
      let exited = await settledWithin(this.exited, graceMs);
      if (!exited) {
        child.kill("SIGKILL");
        exited = await settledWithin(this.exited, killTimeoutMs);
      }
      for (const stream of [child.stdin, child.stdout, child.stderr]) stream.destroy();
      if (!exited) {
        child.unref();
        throw new GoBackendError("close_timeout", `Go backend process ${String(child.pid)} did not exit after being killed.`);
      }
    }
    this.stopped = true;
  }
}

function spawnFailed(error: unknown): GoBackendError {
  return new GoBackendError("spawn_failed", `Go backend could not start: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
}

async function settledWithin(promise: Promise<void>, timeoutMs: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise.then(() => true),
      new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), timeoutMs); })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function untilAborted<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return await promise;
  signal.throwIfAborted();
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
      })
    ]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}
