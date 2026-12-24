import { toNativeActionArgs, toNativeObservationArgs } from "./nativeArgs.js";
import { applicationPlaybook } from "./playbooks.js";
import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import { StringDecoder } from "node:string_decoder";
import { performance } from "node:perf_hooks";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import crypto from "node:crypto";
import os from "node:os";
import type { ComputerDriver, DriverReply } from "./controller.js";
import { windowTargetSchema, type ComputerMirrorRequest, type ComputerAction, type WindowObserve } from "./protocol.js";
import { ToolOutcomeUnknownError } from "../tools/types.js";

const maxIpcBytes = 2 * 1024 * 1024;
const maxPending = 32;
function socketKeyFor(binaryPath: string): string {
  try {
    return crypto.createHash("sha1").update(readFileSync(binaryPath)).digest("hex").slice(0, 8);
  } catch {
    return crypto.createHash("sha1").update(binaryPath).digest("hex").slice(0, 8);
  }
}

const adoptTimeoutMs = 400;
const requestTimeoutMs = 20_000;
const screenshotTimeoutMs = 30_000;
const screenshotCommands = new Set(["capture_screen", "get_app_state", "shot_display"]);
const shutdownTimeoutMs = 2_000;
const idleTimeoutMs = 900_000;
const maxImageBytes = 1_048_576;

class NativeCommandError extends Error {
  constructor(message: string, readonly inputNotDispatched?: boolean) { super(message); }
}

interface PendingJob {
  captureId?: string;
  resolve: (value: DriverReply) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  cleanup: () => void;
}

interface Host {
  child?: ChildProcess;
  socket: net.Socket;
  socketPath: string;
  buffer: Buffer;
  bufferStart: number;
  bufferEnd: number;
  bufferScan: number;
  bufferOverflowed: boolean;
  closed: boolean;
  connected: boolean;
  stdout: string;
  decoder: StringDecoder;
  lastActivityAt: number;
  idleExitPending?: boolean;
}

export interface NativeDriverOptions {
  binaryPath?: string;
  socketDir?: string;
  requestTimeoutMs?: number;
  idleTimeoutMs?: number;
}

function toCapture(data: Record<string, unknown>, windowId: number, captureId?: string): Record<string, unknown> {
  const elements = Array.isArray(data.elements) ? (data.elements as Record<string, unknown>[]) : [];
  const {
    screenshot: _screenshotPath, elements: _rawElements,
    screenshotWidth: _rawWidth, screenshotHeight: _rawHeight, ...rest
  } = data;
  return {
    ...rest,
    pid: data.pid,
    window_id: windowId,
    capture_id: captureId ?? data.capture_id,
    screenshot_width: data.screenshotWidth ?? 0,
    screenshot_height: data.screenshotHeight ?? 0,
    screenshot_frame_valid: true,
    elements: elements.map(element => ({
      element_token: typeof element.ref === "string" ? element.ref : undefined,
      role: element.role,
      title: element.title,
      description: element.description,
      role_description: element.role_description,
      subrole: element.subrole,
      value: element.value,
      frame: element.frame,
      focused: element.focused,
      enabled: element.enabled,
      selected: element.selected,
      actions: element.actions,
      children_count: element.children_count
    }))
  };
}

export class NativeProcessDriver implements ComputerDriver {
  private host?: Host;
  private readonly pending = new Map<string, PendingJob>();
  private starting?: { controller: AbortController; completion: Promise<void> };
  private stopping?: Promise<void>;
  private enabled = false;
  private disposed = false;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private lastPid?: number;
  private lastCapture?: { id: string; pid: number; windowId: number };
  private readonly clientId = crypto.randomUUID();
  private readonly socketPath: string;
  private readonly binaryPath: string;
  private readonly idleTimeout: number;
  private readonly requestTimeout: number;

  constructor(private readonly onExit: () => void, options: NativeDriverOptions = {}) {
    this.binaryPath = options.binaryPath ?? NativeProcessDriver.resolveBinary();
    this.idleTimeout = options.idleTimeoutMs ?? idleTimeoutMs;
    this.requestTimeout = options.requestTimeoutMs ?? requestTimeoutMs;
    this.socketPath = path.join(
      options.socketDir ?? path.join(os.homedir(), "Library", "Application Support", "biny"),
      `biny-computer-use-${socketKeyFor(this.binaryPath)}.sock`
    );
  }

  static resolveBinary(): string {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
    const inner = path.join("Contents", "MacOS", "computer-use");
    if (resourcesPath && existsSync(path.join(resourcesPath, "app.asar"))) {
      return path.join(resourcesPath, "native", "computer-use.app", inner);
    }
    const candidates: string[] = [
      path.resolve(here, "../../out/native/computer-use"),
      path.resolve(here, "../../../out/native/computer-use"),
      path.resolve(here, "../../out/native/computer-use.app", inner),
      path.resolve(process.cwd(), "out/native/computer-use"),
      path.resolve(process.cwd(), "out/native/computer-use.app", inner),
      ...(resourcesPath ? [
        path.join(resourcesPath, "native", "computer-use"),
        path.join(resourcesPath, "native", "computer-use.app", inner)
      ] : [])
    ];
    return candidates.find(candidate => existsSync(candidate)) ?? candidates[0]!;
  }

  workerPath(): string { return this.binaryPath; }

  private assertLive(): void {
    if (this.disposed) throw new Error("driver_disposed");
  }

  private armIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    const host = this.host;
    if (!host || host.closed || this.disposed || this.stopping) return;
    this.idleTimer = setTimeout(() => {
      if (this.host !== host || host.closed || this.disposed || this.stopping) return;
      this.idleTimer = undefined;
      if (this.pending.size > 0 || performance.now() - host.lastActivityAt < this.idleTimeout) {
        this.armIdle();
        return;
      }
      void this.stopHost(host).catch(() => {
        if (this.host === host && this.enabled) { this.enabled = false; this.onExit(); }
      });
    }, this.idleTimeout);
  }

  private spawnHost(): Host {
    const child = spawn(this.binaryPath, ["daemon", "--socket", this.socketPath, "--idle-seconds", "900"], {
      stdio: ["ignore", "pipe", "pipe"]
    });
    child.stderr?.resume();
    const socket = new net.Socket();
    const host: Host = { child, socket, socketPath: this.socketPath, buffer: Buffer.alloc(0), bufferStart: 0, bufferEnd: 0, bufferScan: 0, bufferOverflowed: false, closed: false, connected: false, stdout: "", decoder: new StringDecoder("utf8"), lastActivityAt: performance.now() };
    child.stdout?.on("data", (chunk: Buffer) => { host.stdout += chunk.toString(); });
    socket.on("data", chunk => this.onData(host, chunk));
    socket.on("error", error => { if (host.connected) this.failAndRetire(host, `driver_socket_error: ${error.message}`); });
    socket.on("close", () => { if (host.connected && !host.closed) this.failAndRetire(host, "driver_process_disconnected; outcome may be unknown"); });
    child.on("error", error => this.failAndRetire(host, `driver_sdk_missing_or_crashed: ${error.message}`));
    child.once("exit", (code, signal) => {
      if (host.idleExitPending) {
        host.idleExitPending = false;
        const active = this.host === host;
        if (active) this.host = undefined;
        if ((code !== 0 || signal) && this.enabled && active) { this.enabled = false; this.onExit(); }
        return;
      }
      if (host.closed) return;
      const active = this.host === host;
      const idle = this.isExpectedIdle(host);
      this.failHost(host, `driver_process_exited: ${String(code ?? signal)}; outcome may be unknown`);
      if (active) { this.host = undefined; if (this.enabled && !idle) { this.enabled = false; this.onExit(); } }
    });
    return host;
  }

  private adoptExisting(): Promise<Host | undefined> {
    return new Promise(resolve => {
      const socket = new net.Socket();
      const host: Host = { socket, socketPath: this.socketPath, buffer: Buffer.alloc(0), bufferStart: 0, bufferEnd: 0, bufferScan: 0, bufferOverflowed: false, closed: false, connected: false, stdout: "", decoder: new StringDecoder("utf8"), lastActivityAt: performance.now() };
      const giveUp = (): void => {
        socket.removeAllListeners();
        socket.destroy();
        resolve(undefined);
      };
      const timer = setTimeout(giveUp, adoptTimeoutMs);
      socket.once("connect", () => {
        clearTimeout(timer);
        socket.removeAllListeners("error");
        socket.on("data", chunk => this.onData(host, chunk));
        socket.on("error", error => { if (host.connected) this.failAndRetire(host, `driver_socket_error: ${error.message}`); });
        socket.on("close", () => { if (host.connected && !host.closed) this.failAndRetire(host, "driver_process_disconnected; outcome may be unknown"); });
        host.connected = true;
        resolve(host);
      });
      socket.once("error", () => { clearTimeout(timer); giveUp(); });
      socket.connect(this.socketPath);
    });
  }

  private connectAfterReady(host: Host, signal: AbortSignal): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let connecting = false;
      const finish = (error?: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer); clearInterval(poll);
        signal.removeEventListener("abort", aborted);
        host.child?.off("error", failed); host.child?.off("exit", exited);
        host.socket.off("error", failed); host.socket.off("connect", connected);
        if (error) reject(error); else resolve();
      };
      const failed = (error: Error): void => finish(error);
      const exited = (code: number | null): void => finish(new Error(`driver_sdk_missing_or_crashed: daemon exited ${String(code)}`));
      const aborted = (): void => finish(signal.reason);
      const connected = (): void => { host.connected = true; finish(); };
      const connectNow = (): void => {
        if (host.closed || connecting || settled) return;
        connecting = true;
        host.socket.once("connect", connected);
        host.socket.connect(this.socketPath);
      };
      const timer = setTimeout(() => finish(new Error("driver_sdk_missing_or_crashed: daemon did not become ready")), 8_000);
      const poll = setInterval(() => { if (host.stdout.includes("ready")) connectNow(); }, 20);
      host.child?.once("error", failed); host.child?.once("exit", exited);
      host.socket.once("error", failed);
      signal.addEventListener("abort", aborted, { once: true });
      if (signal.aborted) aborted();
    });
  }

  private onData(host: Host, chunk: Buffer): void {
    const pendingBytes = host.bufferEnd - host.bufferStart;
    const requiredBytes = pendingBytes + chunk.length;
    if (host.bufferOverflowed || requiredBytes > maxIpcBytes) {
      host.bufferOverflowed = true;
      host.buffer = Buffer.alloc(0);
      host.bufferStart = host.bufferEnd = host.bufferScan = 0;
      this.failAndRetire(host, "driver_ipc_budget_exceeded");
      return;
    }
    if (host.bufferEnd + chunk.length > host.buffer.length) {
      if (requiredBytes > host.buffer.length) {
        const capacity = Math.min(maxIpcBytes, Math.max(requiredBytes, 1024, host.buffer.length * 2));
        const grown = Buffer.allocUnsafeSlow(capacity);
        host.buffer.copy(grown, 0, host.bufferStart, host.bufferEnd);
        host.buffer = grown;
      } else {
        host.buffer.copy(host.buffer, 0, host.bufferStart, host.bufferEnd);
      }
      host.bufferScan -= host.bufferStart;
      host.bufferStart = 0;
      host.bufferEnd = pendingBytes;
    }
    chunk.copy(host.buffer, host.bufferEnd);
    host.bufferEnd += chunk.length;
    let index = host.buffer.subarray(0, host.bufferEnd).indexOf(10, host.bufferScan);
    while (index >= 0) {
      const line = host.decoder.write(host.buffer.subarray(host.bufferStart, index));
      host.bufferStart = index + 1;
      host.bufferScan = host.bufferStart;
      if (line) this.onReply(line);
      index = host.buffer.subarray(0, host.bufferEnd).indexOf(10, host.bufferScan);
    }
    host.bufferScan = host.bufferEnd;
    if (host.bufferStart === host.bufferEnd) {
      host.buffer = Buffer.alloc(0);
      host.bufferStart = host.bufferEnd = host.bufferScan = 0;
    }
  }

  private readonly eventListeners = new Set<(event: string, data: unknown) => void>();
  onNativeEvent(listener: (event: string, data: unknown) => void): () => void { this.eventListeners.add(listener); return () => this.eventListeners.delete(listener); }
  private onReply(line: string): void {
    let parsed: { id?: string | number; ok?: boolean; data?: unknown; error?: { code?: string; message?: string; inputNotDispatched?: unknown }; event?: string };
    try { parsed = JSON.parse(line); } catch { return; }
    if (typeof parsed.event === "string") { for (const listener of this.eventListeners) listener(parsed.event, parsed.data); return; }
    const id = parsed.id === undefined || parsed.id === null ? undefined : String(parsed.id);
    if (!id) return;
    const job = this.pending.get(id);
    if (!job) {
      const screenshot = (parsed.data as { screenshot?: unknown } | undefined)?.screenshot;
      if (typeof screenshot === "string") rmSync(screenshot, { force: true });
      return;
    }
    this.pending.delete(id);
    clearTimeout(job.timer);
    job.cleanup();
    if (parsed.ok === false) {
      const inputNotDispatched = parsed.error?.inputNotDispatched;
      job.reject(new NativeCommandError(parsed.error?.code ?? parsed.error?.message ?? "native_action_failed", typeof inputNotDispatched === "boolean" ? inputNotDispatched : undefined));
      return;
    }
    job.resolve(this.shape(parsed.data, job.captureId));
    this.armIdle();
  }

  private shape(raw: unknown, captureId?: string): DriverReply {
    const data = (raw ?? {}) as Record<string, unknown>;
    if (Array.isArray(data.apps)) return { data, images: [] };
    if (data.screenshot && Array.isArray(data.elements)) {
      const windowId = typeof data.windowId === "number" ? data.windowId : Number(data.windowId ?? 0);
      let imageError: string | undefined;
      const image = this.readImage(data.screenshot, reason => { imageError = reason; });
      const capture = toCapture(data, windowId, captureId);
      if (!image) { capture.screenshot_frame_valid = false; capture.screenshot_error = imageError ?? "screenshot_read_failed"; }
      return { data: capture, images: image ? [image] : [] };
    }
    return { data, images: [] };
  }

  private readImage(path: unknown, onFailure?: (reason: string) => void): { mimeType: "image/jpeg"; dataBase64: string } | undefined {
    if (typeof path !== "string" || !path) { onFailure?.("screenshot_read_failed"); return undefined; }
    try {
      const bytes = readFileSync(path);
      if (bytes.byteLength > maxImageBytes) { onFailure?.("screenshot_too_large"); return undefined; }
      const base64 = bytes.toString("base64");
      if (base64.length > Math.ceil(maxImageBytes / 3) * 4) { onFailure?.("screenshot_too_large"); return undefined; }
      return { mimeType: "image/jpeg", dataBase64: base64 };
    } catch {
      onFailure?.("screenshot_read_failed");
      return undefined;
    } finally { rmSync(path, { force: true }); }
  }

  private failHost(host: Host, reason: string): void {
    for (const [, job] of this.pending) { clearTimeout(job.timer); job.cleanup(); job.reject(new Error(reason)); }
    this.pending.clear();
    host.closed = true;
  }

  private isExpectedIdle(host: Host): boolean {
    return this.pending.size === 0 && !host.child?.signalCode && (host.child?.exitCode == null || host.child.exitCode === 0) && performance.now() - host.lastActivityAt >= this.idleTimeout;
  }

  private failAndRetire(host: Host, reason: string): void {
    if (host.closed) return;
    const active = this.host === host;
    const idle = this.isExpectedIdle(host);
    if (active && idle && this.enabled && host.child && host.child.exitCode === null && host.child.signalCode === null) {
      this.failHost(host, reason); host.idleExitPending = true; return;
    }
    this.failHost(host, reason);
    if (active) this.host = undefined;
    try { host.child?.kill("SIGTERM"); } catch {}
    if (active && this.enabled && !idle) { this.enabled = false; this.onExit(); }
  }

  private async call(cmd: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<DriverReply> {
    let dispatched = false;
    try {
      this.assertLive();
      await this.ensureHost();
      const host = this.host;
      if (!host) throw new Error("driver_sdk_missing_or_crashed: no host");
      if (this.pending.size >= maxPending) throw new Error("driver_busy: IPC request budget reached");
      const id = crypto.randomUUID();
      const captureId = cmd === "get_app_state" ? crypto.randomUUID() : undefined;
      if (captureId) args = { ...args, capture_id: captureId };
      signal?.throwIfAborted();
      const frame = `${JSON.stringify({ id, cmd, args })}\n`;
      return await new Promise<DriverReply>((resolve, reject) => {
        const cancelNative = (): void => {
          if (!dispatched || host.closed || !host.socket.writable) return;
          try { host.socket.write(`${JSON.stringify({ cmd: "cancel", args: { request_id: id } })}\n`); }
          catch { host.socket.destroy(); }
        };
        const timer = setTimeout(() => {
          this.pending.delete(id);
          cleanup();
          cancelNative();
          reject(new Error("driver_request_timeout; outcome may be unknown"));
        }, screenshotCommands.has(cmd) ? screenshotTimeoutMs : this.requestTimeout);
        const onAbort = () => { this.pending.delete(id); clearTimeout(timer); cleanup(); cancelNative(); reject(new Error("driver_request_aborted")); };
        const cleanup = () => signal?.removeEventListener("abort", onAbort);
        signal?.addEventListener("abort", onAbort, { once: true });
        this.pending.set(id, { resolve, reject, timer, cleanup, captureId });
        host.lastActivityAt = performance.now();
        dispatched = true;
        host.socket.write(frame);
      });
    } catch (error) {
      if (!dispatched && !(error instanceof NativeCommandError)) throw new NativeCommandError(error instanceof Error ? error.message : String(error), true);
      throw error;
    }
  }

  private async ensureHost(): Promise<void> {
    if (this.stopping) await this.stopping;
    this.assertLive();
    if (this.host && !this.host.closed) return;
    if (!this.starting) {
      const controller = new AbortController();
      const completion = Promise.resolve().then(async () => {
        let candidate: Host | undefined;
        try {
          controller.signal.throwIfAborted();
          if (this.host?.closed) await this.stopHost();
          candidate = await this.adoptExisting();
          controller.signal.throwIfAborted();
          if (!candidate) {
            candidate = this.spawnHost();
            await this.connectAfterReady(candidate, controller.signal);
          }
          controller.signal.throwIfAborted();
          this.assertLive();
          this.host = candidate;
          this.armIdle();
        } catch (error) {
          if (candidate) {
            if (controller.signal.reason?.message === "driver_detached") this.detachHost(candidate);
            else await this.stopHost(candidate);
          }
          throw error;
        }
      });
      const attempt = { controller, completion };
      this.starting = attempt;
      void completion.finally(() => { if (this.starting === attempt) this.starting = undefined; }).catch(() => undefined);
    }
    await this.starting.completion;
  }

  async start(): Promise<void> {
    this.assertLive();
    this.enabled = true;
    await this.ensureHost();
  }

  detach(): void {
    this.disposed = true;
    this.starting?.controller.abort(new Error("driver_detached"));
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = undefined; }
    const host = this.host;
    this.host = undefined;
    if (host) this.detachHost(host);
  }

  private detachHost(host: Host): void {
    this.failHost(host, "driver_detached");
    host.child?.unref();
    host.child?.stdout?.destroy();
    host.child?.stderr?.destroy();
    host.socket.destroy();
  }

  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.enabled = false;
    const starting = this.starting;
    starting?.controller.abort(new Error("driver_stopped"));
    const stopping = Promise.resolve().then(async () => {
      await starting?.completion.catch(() => undefined);
      await this.stopHost();
    }).finally(() => { if (this.stopping === stopping) this.stopping = undefined; });
    this.stopping = stopping;
    return stopping;
  }

  private async stopHost(host = this.host): Promise<void> {
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = undefined; }
    if (!host) return;
    if (this.host === host) this.host = undefined;
    host.socket.destroy();
    if (!host.closed) this.failHost(host, "driver_stopped");
    const child = host.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    try {
      await new Promise<void>((resolve, reject) => {
        const finish = (error?: Error): void => {
          clearTimeout(force); clearTimeout(deadline);
          child.off("exit", exited);
          if (error) reject(error); else resolve();
        };
        const exited = (): void => finish();
        const kill = (signal: NodeJS.Signals): void => {
          try { child.kill(signal); }
          catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
        };
        const force = setTimeout(() => kill("SIGKILL"), shutdownTimeoutMs);
        const deadline = setTimeout(() => finish(new Error("driver_shutdown_timeout: daemon did not exit")), shutdownTimeoutMs * 2);
        child.once("exit", exited);
        kill("SIGTERM");
      });
    } catch (error) {
      if (!this.host) this.host = host;
      throw error;
    }
  }

  dispose(): Promise<void> {
    this.disposed = true;
    return this.stop();
  }

  async captureWindow(pid?: number): Promise<DriverReply> {
    const target = pid ?? this.lastPid;
    if (target === undefined) return { data: {}, images: [] };
    return await this.capturePreview({ pid: target });
  }

  async capturePreview(target?: { pid: number; windowId?: string }, signal?: AbortSignal, options: { maxWidth?: number; quality?: number } = {}): Promise<DriverReply> {
    signal?.throwIfAborted();
    const out = path.join(os.tmpdir(), `biny-cu-preview-${crypto.randomUUID()}.jpg`);
    try {
      const reply = await this.call("shot_display", {
        out, pid: target?.pid, window_id: target?.windowId === undefined ? undefined : Number(target.windowId),
        max_width: options.maxWidth, quality: options.quality
      });
      signal?.throwIfAborted();
      const image = this.readImage(out);
      const { path: _path, ...data } = reply.data;
      return { data, images: image ? [image] : [] };
    } finally { rmSync(out, { force: true }); }
  }

  grantAccessibility(): Promise<DriverReply> { return this.call("grant", {}); }

  async launchApp(bundle: string, signal?: AbortSignal): Promise<DriverReply> {
    let reply: DriverReply;
    try { reply = await this.call("launch_app", { bundle }, signal); }
    catch (error) {
      if (!(error instanceof NativeCommandError)) throw error;
      if (error.message.startsWith("computer_launch_outcome_unknown:")) throw new ToolOutcomeUnknownError("interrupted", error.message);
      return { data: {}, images: [], errorCode: error.message };
    }
    if (!windowTargetSchema.shape.pid.safeParse(reply.data.pid).success) {
      throw new ToolOutcomeUnknownError("interrupted", "应用启动结果未知，请先查询是否已运行，不要重复启动。");
    }
    return reply;
  }

  async observeRaw(args: Record<string, unknown>, signal?: AbortSignal): Promise<DriverReply> {
    this.lastCapture = undefined;
    if (typeof args.pid === "number") this.lastPid = args.pid;
    const reply = await this.call("get_app_state", { ...args, client_id: this.clientId }, signal);
    if (reply.images.length === 1 && typeof reply.data.capture_id === "string") this.lastCapture = { id: reply.data.capture_id, pid: Number(reply.data.pid), windowId: Number(reply.data.window_id) };
    const observed = (reply.data as { pid?: unknown }).pid;
    if (typeof observed === "number" && observed > 0) this.lastPid = observed;
    return { ...reply, data: { ...reply.data, playbook: applicationPlaybook(reply.data.bundleId ?? reply.data.bundle) || undefined } };
  }

  actRaw(action: string, params: Record<string, unknown>, pid?: number, signal?: AbortSignal): Promise<DriverReply> {
    const target = pid ?? this.lastPid;
    return this.input(action, { ...params, pid: target, client_id: this.clientId, capture_id: this.lastCapture?.id, window_id: params.window_id ?? this.lastCapture?.windowId }, signal);
  }

  /** 截取主屏幕。给出 pid 时画面里只有这个应用的窗口。 */
  async captureScreen(pid?: number): Promise<DriverReply> {
    const out = path.join(os.tmpdir(), `biny-cu-screen-${Date.now()}.jpg`);
    const reply = await this.call("capture_screen", { out, pid });
    const image = this.readImage(out);
    return { data: reply.data, images: image ? [image] : [] };
  }

  diagnostics(): Promise<DriverReply> { return this.call("doctor", {}); }
  daemonCommand(cmd: string, args: Record<string, unknown> = {}, signal?: AbortSignal): Promise<DriverReply> {
    return this.call(cmd, args, signal);
  }

  mirror(operation: ComputerMirrorRequest["operation"], args: Record<string, unknown>): Promise<DriverReply> {
    return this.call(`pip_${operation}`, args);
  }

  list(_session: string, pid: number | undefined, signal?: AbortSignal, days?: number): Promise<DriverReply> {
    return this.call("list_apps", { pid, recent_days: days }, signal);
  }

  async observe(_session: string, target: WindowObserve, signal?: AbortSignal): Promise<DriverReply> {
    this.lastPid = target.pid;
    const args = toNativeObservationArgs(target);
    const reply = await this.call("get_app_state", { ...args, client_id: this.clientId }, signal);
    return { ...reply, data: { ...reply.data, playbook: applicationPlaybook(reply.data.bundleId ?? reply.data.bundle) || undefined } };
  }

  private async input(command: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<DriverReply> {
    try {
      const reply = await this.call(command, args, signal);
      const data = reply.data;
      const attributeWrite = ["type", "type_text", "set_value", "select_text"].includes(command);
      const accepted = !attributeWrite && (data.route === "ax" || data.route === "ax-page");
      return { ...reply, data: { ...data, effect: data.effect ?? (accepted && !data.warning && !data.verification_note ? "confirmed" : "unverifiable") } };
    } catch (error) {
      if (error instanceof NativeCommandError && error.inputNotDispatched === true) {
        return { data: { effect: "refused", code: error.message }, images: [], errorCode: error.message };
      }
      throw new ToolOutcomeUnknownError(error instanceof NativeCommandError ? "interrupted" : "transport_error", error instanceof Error ? error.message : String(error));
    }
  }

  async act(_session: string, action: ComputerAction, signal?: AbortSignal): Promise<DriverReply> {
    return await this.input(action.action, {
      ...toNativeActionArgs(action), client_id: this.clientId, capture_id: action.captureId
    }, signal);
  }
}
