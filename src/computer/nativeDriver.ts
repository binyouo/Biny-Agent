import { decodeReply, decodeWindow, encodeRequest, nativeFailure, screenPoint, screenshotMapping, type ScreenshotMapping } from "./almaProtocol.js";
import { WindowMirrors } from "./windowMirrors.js";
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

// 引擎每次返回完整控件树和菜单快捷键，元素多的网页应用会有数兆字节。
const maxIpcBytes = 16 * 1024 * 1024;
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
const screenshotCommands = new Set(["get_app_state", "shot", "shot_display"]);
/** 会改变目标应用的命令。中断时要让守护进程停下。 */
const inputCommands = new Set(["click", "type_text", "press_key", "scroll", "scroll_at", "drag", "perform_secondary_action", "ax_action", "set_value", "select_text", "select_range", "insert_text", "type", "press"]);
/** 引擎保留最近一次动作位置的时间，超过后不再画指针。 */
const cursorLifetimeMs = 8_000;
const shutdownTimeoutMs = 2_000;
const idleTimeoutMs = 900_000;
const maxImageBytes = 1_048_576;

class NativeCommandError extends Error {
  constructor(message: string, readonly inputNotDispatched?: boolean) { super(message); }
}

interface PendingJob {
  resolve: (value: Record<string, unknown>) => void;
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
    screenshot: _screenshotPath, screenshot_error: _screenshotError, elements: _rawElements,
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
  private lastCapture?: { pid: number; windowId: number };
  private readonly observed = new Map<number, { mapping?: ScreenshotMapping; visual: Map<string, { x: number; y: number }> }>();
  private lastAction?: { id: number; pid?: number; action: "click" | "drag" | "type" | "scroll"; at: number };
  private readonly mirrors = new WindowMirrors(
    async (cmd, args, signal) => await this.request(cmd, args, signal),
    async target => { const reply = await this.capturePreview(target); return { image: reply.images[0], cursor: reply.data.cursor }; }
  );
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
    let parsed: { id?: string | number; ok?: boolean; data?: unknown; error?: { code?: string; message?: string; hint?: string | null }; event?: string; evt?: boolean; topic?: string; payload?: unknown };
    try { parsed = JSON.parse(line); } catch { return; }
    if (typeof parsed.event === "string") { for (const listener of this.eventListeners) listener(parsed.event, parsed.data); return; }
    if (parsed.evt === true) { if (typeof parsed.topic === "string") for (const listener of this.eventListeners) listener(parsed.topic, parsed.payload); return; }
    const id = parsed.id === undefined || parsed.id === null ? undefined : String(parsed.id);
    if (!id) return;
    const job = this.pending.get(id);
    const data = (parsed.data ?? {}) as Record<string, unknown>;
    if (!job) {
      const file = (data.screenshot as { path?: unknown } | undefined)?.path;
      if (typeof file === "string") rmSync(file, { force: true });
      return;
    }
    this.pending.delete(id);
    clearTimeout(job.timer);
    job.cleanup();
    if (parsed.ok === false) {
      const failure = nativeFailure(parsed.error);
      job.reject(new NativeCommandError(failure.message, failure.inputNotDispatched));
      return;
    }
    job.resolve(data);
    this.armIdle();
  }

  private shapeObservation(data: Record<string, unknown>, args: Record<string, unknown>): DriverReply {
    if (args.no_shot === true) return { data, images: [] };
    const windowId = typeof data.windowId === "number" ? data.windowId : Number(data.windowId ?? 0);
    const capture = toCapture(data, windowId, crypto.randomUUID());
    let imageError = typeof data.screenshot_error === "string" ? data.screenshot_error : undefined;
    const image = data.screenshot === undefined ? undefined : this.readImage(data.screenshot, reason => { imageError = reason; });
    if (!image) { capture.screenshot_frame_valid = false; capture.screenshot_error = imageError ?? "screenshot_read_failed"; }
    return { data: capture, images: image ? [image] : [] };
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
    this.mirrors.reset();
    this.observed.clear();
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

  /** 另开一条连接发送。守护进程按连接逐条处理，取消要赶在正在执行的输入前面，等用户确认时也不能挡住别的请求。 */
  private aside(cmd: string, args: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const socket = net.connect(this.socketPath), decoder = new StringDecoder("utf8");
      let buffer = "";
      const finish = (error?: Error, data?: Record<string, unknown>): void => {
        clearTimeout(timer); socket.destroy();
        if (error) reject(error); else resolve(data ?? {});
      };
      const timer = setTimeout(() => finish(new Error("driver_request_timeout; outcome may be unknown")), timeoutMs);
      socket.once("connect", () => socket.write(`${JSON.stringify({ id: crypto.randomUUID(), cmd, args })}\n`));
      socket.on("error", error => finish(error));
      socket.on("close", () => finish(new Error("driver_process_disconnected; outcome may be unknown")));
      socket.on("data", chunk => {
        buffer += decoder.write(chunk);
        const end = buffer.indexOf("\n");
        if (end < 0) return;
        try {
          const reply = JSON.parse(buffer.slice(0, end)) as { ok?: boolean; data?: Record<string, unknown>; error?: { code?: string; message?: string } };
          if (reply.ok === false) finish(new NativeCommandError(nativeFailure(reply.error).message)); else finish(undefined, reply.data);
        } catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
      });
    });
  }

  private async request(cmd: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    let dispatched = false;
    try {
      this.assertLive();
      await this.ensureHost();
      const host = this.host;
      if (!host) throw new Error("driver_sdk_missing_or_crashed: no host");
      if (this.pending.size >= maxPending) throw new Error("driver_busy: IPC request budget reached");
      const id = crypto.randomUUID();
      signal?.throwIfAborted();
      const frame = `${JSON.stringify({ id, cmd, args })}\n`;
      return await new Promise<Record<string, unknown>>((resolve, reject) => {
        const cancelNative = (): void => {
          if (!dispatched || host.closed || !inputCommands.has(cmd)) return;
          void this.aside("cancel_input", { request_id: id }, adoptTimeoutMs).catch(() => undefined);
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
        this.pending.set(id, { resolve, reject, timer, cleanup });
        host.lastActivityAt = performance.now();
        dispatched = true;
        host.socket.write(frame);
      });
    } catch (error) {
      if (!dispatched && !(error instanceof NativeCommandError)) throw new NativeCommandError(error instanceof Error ? error.message : String(error), true);
      throw error;
    }
  }

  /** Biny 命令的入口：换算成引擎的请求，再把回包换算回来；一条命令对应多条请求的也在这里组合。 */
  private async call(cmd: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<DriverReply> {
    const plain = (data: Record<string, unknown>): DriverReply => ({ data, images: [] });
    switch (cmd) {
      case "get_app_state": return await this.observeWindow(args, signal);
      case "list_apps": return plain(args.pid === undefined ? await this.requestDecoded(cmd, args, signal) : { apps: await this.applicationWindows(Number(args.pid), signal) });
      case "doctor": return plain(await this.doctor(signal));
      case "status": return plain(await this.status(signal));
      case "capture_screen": return plain(await this.captureFile(args, signal));
      case "lens": {
        const reply = await this.requestDecoded(cmd, args, signal);
        return plain(args.mode !== undefined && args.mode !== "toggle" || typeof reply.enabled !== "boolean" ? reply : await this.request("lens", { enabled: !reply.enabled }, signal));
      }
      case "pip_open": return plain(await this.mirrors.open(args, signal));
      case "pip_frame": return plain(await this.mirrors.frame(args));
      case "pip_list": return plain(await this.mirrors.list(args, signal));
      case "pip_close": return plain(await this.mirrors.close(args, signal));
      case "remote_consent": {
        await this.ensureHost();
        return plain(await this.aside(cmd, args, Number(args.timeout_ms ?? 30_000) + 5_000));
      }
      default: return plain(inputCommands.has(cmd) ? await this.performInput(cmd, args, signal) : await this.requestDecoded(cmd, args, signal));
    }
  }

  private async requestDecoded(cmd: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const native = encodeRequest(cmd, args);
    return decodeReply(cmd, args, await this.request(native.cmd, native.args, signal));
  }

  private async observeWindow(input: Record<string, unknown>, signal?: AbortSignal): Promise<DriverReply> {
    const args = { ...input, out: path.join(os.tmpdir(), `biny-cu-state-${crypto.randomUUID()}.jpg`) };
    const native = encodeRequest("get_app_state", args);
    const raw = await this.request(native.cmd, native.args, signal);
    const data = decodeReply("get_app_state", args, raw);
    const visual = new Map((data.elements as { ref?: unknown; frame?: { x: number; y: number; w: number; h: number } }[])
      .flatMap(item => typeof item.ref === "string" && item.ref.startsWith("v") && item.frame ? [[item.ref, { x: item.frame.x + item.frame.w / 2, y: item.frame.y + item.frame.h / 2 }] as const] : []));
    if (typeof data.pid === "number") this.observed.set(data.pid, { mapping: screenshotMapping(raw) ?? this.observed.get(data.pid)?.mapping, visual });
    return this.shapeObservation(data, args);
  }

  private async applicationWindows(pid: number, signal?: AbortSignal): Promise<Record<string, unknown>[]> {
    let app: Record<string, unknown>;
    try { app = await this.request("app_identity", { pid }, signal); }
    catch (error) { if (error instanceof NativeCommandError && !error.inputNotDispatched) return []; throw error; }
    const { windows } = await this.request("windows", { pid }, signal);
    return [{ ...app, windows: Array.isArray(windows) ? (windows as Record<string, unknown>[]).map(decodeWindow) : [] }];
  }

  private async doctor(signal?: AbortSignal): Promise<Record<string, unknown>> {
    const permissions = await this.request("permissions", {}, signal), info = await this.request("daemon_info", {}, signal);
    const guard = permissions.focus_guard as { arm_failures?: number } | undefined;
    return {
      accessibility: permissions.accessibility === true ? "granted" : "denied",
      screenRecording: permissions.screen_recording === true ? "granted" : "denied",
      version: info.version, uptime: info.uptime_s,
      // 焦点保护在第一次输入时才启动，只有启动失败过才算不可用。
      focusGuard: permissions.accessibility === true && !guard?.arm_failures ? "armed" : "unavailable"
    };
  }

  private async status(signal?: AbortSignal): Promise<Record<string, unknown>> {
    const doctor = await this.doctor(signal);
    const bundle = /^(.*\.app)\/Contents\/MacOS\/[^/]+$/u.exec(this.binaryPath)?.[1] ?? this.binaryPath;
    return {
      helper: bundle, helperPresent: existsSync(bundle), version: doctor.version, uptimeSeconds: doctor.uptime,
      idleSeconds: idleTimeoutMs / 1000, socket: this.socketPath,
      accessibility: doctor.accessibility === "granted", screenRecording: doctor.screenRecording === "granted"
    };
  }

  /** 给出应用时截它的一个窗口，并附上窗口在屏幕上的位置；否则截主屏幕。 */
  private async captureFile(args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const out = args.out ?? path.join(os.tmpdir(), `biny-cu-screen-${crypto.randomUUID()}.jpg`), target = { pid: args.pid, bundle: args.bundle };
    if (args.pid === undefined && args.bundle === undefined && args.window_id === undefined) return await this.request("shot_display", { out, max_width: args.max_width ?? 1280 }, signal);
    // 指定了窗口时由守护进程核对它属于哪个进程。
    const shoot = async (windowId: unknown): Promise<Record<string, unknown>> => ({ ...await this.request("shot", { out, pid: args.pid, window_id: windowId, max_width: args.max_width ?? 1280 }, signal), windowId });
    if (args.window_id !== undefined) return await shoot(args.window_id);
    const windows = ((await this.request("windows", target, signal)).windows as Record<string, unknown>[] | undefined ?? []).map(decodeWindow);
    const window = windows.find(item => item.focused === true) ?? windows[0];
    if (!window) throw new Error("capture_window_not_found");
    return { ...await shoot(window.window_id), frame: window.frame };
  }

  private async performInput(cmd: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    let args = input;
    const pid = typeof args.pid === "number" ? args.pid : undefined;
    if (cmd === "click" && args.strategy === "ax" && args.ref === undefined) throw new NativeCommandError("invalid_arg: strategy \"ax\" requires an element ref", true);
    if (cmd === "scroll" && (args.ref === undefined || String(args.ref).startsWith("v"))) args = { ...args, ref: undefined, ...await this.scrollPoint(args, signal) };
    if (cmd === "click" || cmd === "drag" || cmd === "perform_secondary_action") args = this.toScreen(args);
    const native = encodeRequest(cmd, args);
    const at = Date.now();
    const data = await this.request(native.cmd, native.args, signal);
    if (data.delivered === false) throw new NativeCommandError(String(data.delivery_note ?? "press_key_not_delivered"), true);
    const action = cmd === "drag" ? "drag" : cmd === "scroll" ? "scroll" : cmd === "click" || cmd === "perform_secondary_action" ? "click" : "type";
    this.lastAction = { id: (this.lastAction?.id ?? 0) + 1, pid, action, at };
    return data;
  }

  /**
   * 引擎按进程只记最近一次截图。几个调用方观察同一应用的不同窗口时会互相覆盖，
   * 所以截图坐标和文字识别引用按本调用方自己的观察换成屏幕点；没有观察过的（例如单次命令行）交给引擎换算。
   */
  private toScreen(args: Record<string, unknown>): Record<string, unknown> {
    const known = this.observed.get(Number(args.pid));
    const visual = typeof args.ref === "string" ? known?.visual.get(args.ref) : undefined;
    if (visual) return { ...args, ref: undefined, ...visual, coord_space: "screen" };
    if (!known?.mapping || args.ref !== undefined || args.coord_space === "screen") return args;
    const next = { ...args, coord_space: "screen" } as Record<string, unknown>;
    for (const [x, y] of [["x", "y"], ["x1", "y1"], ["x2", "y2"]] as const) {
      if (typeof args[x] !== "number" || typeof args[y] !== "number") continue;
      const point = screenPoint(known.mapping, args[x], args[y]);
      next[x] = point.x; next[y] = point.y;
    }
    return next;
  }

  /** 引擎的滚动只接受控件引用；没有引用时按坐标滚动，坐标统一换成屏幕点。 */
  private async scrollPoint(args: Record<string, unknown>, signal?: AbortSignal): Promise<{ x: number; y: number }> {
    const pid = Number(args.pid), known = this.observed.get(pid);
    if (args.ref !== undefined) {
      const point = known?.visual.get(String(args.ref));
      if (!point) throw new NativeCommandError(`element_not_found: ${String(args.ref)}`, true);
      return point;
    }
    if (typeof args.x === "number" && typeof args.y === "number") {
      if (args.coord_space === "screen") return { x: args.x, y: args.y };
      if (!known?.mapping) throw new NativeCommandError("computer_observation_required: 按截图坐标滚动前请先观察窗口", true);
      return screenPoint(known.mapping, args.x, args.y);
    }
    const windows = ((await this.request("windows", { pid: args.pid, bundle: args.bundle }, signal)).windows as Record<string, unknown>[] | undefined ?? []).map(decodeWindow);
    const frame = (windows.find(item => args.window_id === undefined ? item.focused === true : item.window_id === args.window_id) ?? (args.window_id === undefined ? windows[0] : undefined))?.frame as { x: number; y: number; w: number; h: number } | undefined;
    if (!frame) throw new NativeCommandError("scroll_window_not_found", true);
    return { x: frame.x + frame.w / 2, y: frame.y + frame.h / 2 };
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
      const raw = target
        ? await this.captureFile({ out, pid: target.pid, window_id: target.windowId === undefined ? undefined : Number(target.windowId), max_width: options.maxWidth })
        : await this.request("shot_display", { out, max_width: options.maxWidth ?? 1280, ...(options.quality === undefined ? {} : { quality: options.quality }) });
      signal?.throwIfAborted();
      const image = this.readImage(out);
      const { path: _path, frame: _frame, cursor, ...data } = raw;
      return { data: { ...data, ...this.previewCursor(cursor, target?.pid) }, images: image ? [image] : [] };
    } finally { rmSync(out, { force: true }); }
  }

  /** 引擎只给出位置；剩余显示时间和动作种类由最近一次输入补上。 */
  private previewCursor(value: unknown, pid?: number): { cursor?: Record<string, unknown> } {
    const cursor = value as { x?: unknown; y?: unknown } | undefined, last = this.lastAction;
    if (typeof cursor?.x !== "number" || typeof cursor.y !== "number" || cursor.x < 0 || cursor.x > 1 || cursor.y < 0 || cursor.y > 1) return {};
    const known = last && (pid === undefined || last.pid === undefined || last.pid === pid) ? last : undefined;
    const remainingMs = known ? cursorLifetimeMs - (Date.now() - known.at) : 1_000;
    return remainingMs > 0 ? { cursor: { x: cursor.x, y: cursor.y, remainingMs, ...(known ? { eventId: known.id, action: known.action } : {}) } } : {};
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
    const reply = await this.call("get_app_state", args, signal);
    if (reply.images.length === 1 && typeof reply.data.capture_id === "string") this.lastCapture = { pid: Number(reply.data.pid), windowId: Number(reply.data.window_id) };
    const observed = (reply.data as { pid?: unknown }).pid;
    if (typeof observed === "number" && observed > 0) this.lastPid = observed;
    return { ...reply, data: { ...reply.data, playbook: applicationPlaybook(reply.data.bundleId ?? reply.data.bundle) || undefined } };
  }

  actRaw(action: string, params: Record<string, unknown>, pid?: number, signal?: AbortSignal): Promise<DriverReply> {
    const target = pid ?? this.lastPid;
    return this.input(action, { ...params, pid: target, window_id: params.window_id ?? (this.lastCapture?.pid === target ? this.lastCapture?.windowId : undefined) }, signal);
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
    const reply = await this.call("get_app_state", args, signal);
    return { ...reply, data: { ...reply.data, playbook: applicationPlaybook(reply.data.bundleId ?? reply.data.bundle) || undefined } };
  }

  private async input(command: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<DriverReply> {
    try {
      const reply = await this.call(command, args, signal);
      const data = reply.data;
      // 引擎读回确认过文字落入目标才算完成；其余动作只能说明已经发出。
      return { ...reply, data: { ...data, effect: data.verified === true && !data.warning ? "confirmed" : "unverifiable" } };
    } catch (error) {
      if (error instanceof NativeCommandError && error.inputNotDispatched === true) {
        return { data: { effect: "refused", code: error.message }, images: [], errorCode: error.message };
      }
      throw new ToolOutcomeUnknownError(error instanceof NativeCommandError ? "interrupted" : "transport_error", error instanceof Error ? error.message : String(error));
    }
  }

  async act(_session: string, action: ComputerAction, signal?: AbortSignal): Promise<DriverReply> {
    return await this.input(action.action, toNativeActionArgs(action), signal);
  }
}
