import type { RemotePairing } from "./address.js";
import type { RemoteDeviceInfo, RemoteRequest, RemoteRunningItem, RemoteView } from "./api.js";
import { initiateRemoteHandshake, RemoteHandshakeError, RemotePairingReplacedError, routingToken, type RemoteCipher, type RemoteFrame } from "./crypto.js";
import type { TimelineTurn } from "../desktop/renderer/src/sessionTimeline.js";

type WithoutId<T> = T extends unknown ? Omit<T, "id"> : never;
export type RemoteRequestInput = WithoutId<RemoteRequest>;
export interface RemoteUpdate { view: RemoteView; event?: string }
export interface RemoteTurnUpdate { sessionId: string; turn: TimelineTurn }
export interface RemoteRunningPush { items: RemoteRunningItem[] }
export type RemoteScreenPush = { t: "screen"; seq: number; [key: string]: unknown } | { t: "screen.end"; reason: string } | { t: "rtc"; kind: string; [key: string]: unknown };

export class RemoteOutcomeUnknownError extends Error {}
export { RemotePairingReplacedError };

export interface RemoteHostConnection {
  readonly hostName?: string;
  readonly attachmentThumbnails?: boolean;
  readonly lan?: boolean;
  readonly screenRtc?: boolean;
  readonly route: "relay" | "direct";
  idle(): boolean;
  request<T>(input: RemoteRequestInput, call?: { id?: string }): Promise<T>;
  onUpdate(listener: (update: RemoteUpdate) => void): () => void;
  onTurn(listener: (update: RemoteTurnUpdate) => void): () => void;
  onScreen(listener: (push: RemoteScreenPush) => void): () => void;
  onRunning(listener: (push: RemoteRunningPush) => void): () => void;
  probe(timeoutMs?: number): Promise<boolean>;
  readonly closed: Promise<string | undefined>;
  close(): void;
}

export interface ConnectOptions {
  direct?: { host: string; port: number };
  device?: RemoteDeviceInfo;
  WebSocket?: typeof WebSocket;
  handshakeTimeoutMs?: number;
  requestTimeoutMs?: number;
  probeTimeoutMs?: number;
  slowProbeMs?: number;
  transferFloorBytesPerSecond?: number;
  heartbeatMs?: number;
  heartbeatTimeoutMs?: number;
}

function remoteClientSocketUrl(relay: string, token: string): string {
  const url = new URL(relay);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = `/c/${token}/__biny_e2e__`;
  return url.href;
}

export function remoteDirectSocketUrl(host: string, port: number): string {
  return `ws://${host.includes(":") ? `[${host}]` : host}:${port}/__biny_e2e__`;
}

export async function connectRemoteHost(pairing: RemotePairing, options: ConnectOptions = {}): Promise<RemoteHostConnection> {
  const Socket = options.WebSocket ?? globalThis.WebSocket;
  const socket = new Socket(options.direct ? remoteDirectSocketUrl(options.direct.host, options.direct.port) : remoteClientSocketUrl(pairing.relay, await routingToken(pairing.code)));
  socket.binaryType = "arraybuffer";
  let finish!: (reason: string | undefined) => void;
  const closed = new Promise<string | undefined>(resolve => { finish = resolve; });
  let ended = false;
  const pending = new Map<string, { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout>; slow?: ReturnType<typeof setTimeout>; bytes: number }>();
  const listeners = new Set<(update: RemoteUpdate) => void>();
  const turnListeners = new Set<(update: RemoteTurnUpdate) => void>();
  const screenListeners = new Set<(push: RemoteScreenPush) => void>();
  const runningListeners = new Set<(push: RemoteRunningPush) => void>();
  let handshakeFrame: ((data: string) => void) | undefined;
  let cipher: RemoteCipher | undefined;
  let incoming = Promise.resolve();
  let outgoing = Promise.resolve();
  let heartbeat: ReturnType<typeof setInterval> | undefined = undefined;
  const end = (reason: string | undefined): void => {
    if (ended) return;
    ended = true;
    clearInterval(heartbeat);
    for (const [id, entry] of pending) { clearTimeout(entry.timer); clearTimeout(entry.slow); entry.reject(new RemoteOutcomeUnknownError(reason ?? "连接已关闭。")); pending.delete(id); }
    listeners.clear();
    turnListeners.clear();
    screenListeners.clear();
    runningListeners.clear();
    if (socket.readyState === Socket.CONNECTING || socket.readyState === Socket.OPEN) socket.close();
    finish(reason);
  };
  socket.addEventListener("close", () => end("与主机的连接已断开。"));
  socket.addEventListener("error", () => end("无法连接中继或主机，请确认主机 Biny 已开启远程访问。"));
  socket.addEventListener("message", event => {
    const data: unknown = event.data;
    if (handshakeFrame) {
      if (typeof data !== "string") { end("收到无法识别的中继数据。"); return; }
      const accept = handshakeFrame;
      handshakeFrame = undefined;
      accept(data);
      return;
    }
    const packet = data instanceof ArrayBuffer ? new Uint8Array(data) : ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : undefined;
    if (!packet) { end("收到无法识别的中继数据。"); return; }
    incoming = incoming.then(async () => {
      if (ended || !cipher) return;
      const value = await cipher.open(packet) as { t?: string; id?: string; result?: unknown; error?: string; view?: RemoteView; event?: string; sessionId?: string; turn?: TimelineTurn; seq?: unknown; reason?: unknown; items?: unknown; b?: unknown; image?: unknown };
      if (value.t === "response" && typeof value.id === "string") {
        const entry = pending.get(value.id);
        if (!entry) return;
        pending.delete(value.id);
        clearTimeout(entry.timer);
        clearTimeout(entry.slow);
        if (typeof value.error === "string") entry.reject(new Error(value.error));
        else entry.resolve(value.result);
      } else if (value.t === "update" && value.view) {
        for (const listener of listeners) listener({ view: value.view, event: value.event });
      } else if (value.t === "turn" && typeof value.sessionId === "string" && value.turn) {
        for (const listener of turnListeners) listener({ sessionId: value.sessionId, turn: value.turn });
      } else if (value.t === "screen" && typeof value.seq === "number") {
        const { b: image, ...push } = value;
        if (image instanceof Uint8Array) push.image = { ...push.image as object, dataBase64: standardBase64(image) };
        for (const listener of screenListeners) listener(push as RemoteScreenPush);
      } else if (value.t === "screen.end" && typeof value.reason === "string") {
        for (const listener of screenListeners) listener({ t: "screen.end", reason: value.reason });
      } else if (value.t === "rtc" && typeof (value as { kind?: unknown }).kind === "string") {
        for (const listener of screenListeners) listener(value as unknown as RemoteScreenPush);
      } else if (value.t === "running" && Array.isArray(value.items)) {
        for (const listener of runningListeners) listener({ items: value.items as RemoteRunningItem[] });
      }
    }).catch(() => end("加密消息校验失败，连接已关闭。"));
  });

  let handshakeTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      (async () => {
        await new Promise<void>((resolve, reject) => {
          if (socket.readyState === Socket.OPEN) { resolve(); return; }
          socket.addEventListener("open", () => resolve(), { once: true });
          void closed.then(reason => reject(new Error(reason)));
        });
        const handshake = await initiateRemoteHandshake(pairing.code);
        const reply = new Promise<string>((resolve, reject) => {
          handshakeFrame = resolve;
          void closed.then(reason => reject(new Error(reason)));
        });
        socket.send(handshake.hi);
        const frame = await reply;
        let ready: { ok: string; cipher: RemoteCipher };
        try { ready = await handshake.finish(frame); }
        catch (error) {
          if (error instanceof RemotePairingReplacedError) throw error;
          if (error instanceof RemoteHandshakeError && error.reply) socket.send(error.reply);
          throw new Error("握手认证失败：配对码不正确或已重新生成。");
        }
        socket.send(ready.ok);
        cipher = ready.cipher;
      })(),
      new Promise<never>((_resolve, reject) => {
        handshakeTimer = setTimeout(() => reject(new Error("连接主机超时，请确认主机 Biny 已开启远程访问。")), options.handshakeTimeoutMs ?? 15_000);
      })
    ]);
  } catch (error) {
    end(error instanceof Error ? error.message : "连接失败。");
    throw error;
  } finally { clearTimeout(handshakeTimer); }
  if (ended) throw new Error(await closed ?? "连接已关闭。");

  const transmit = (plain: Uint8Array<ArrayBuffer>): void => {
    outgoing = outgoing.then(async () => {
      if (ended) return;
      socket.send(await cipher!.seal(plain));
    }).catch(() => end("加密消息发送失败，连接已关闭。"));
  };
  let immediateProbe = false;
  const transferFloor = options.transferFloorBytesPerSecond ?? 16 * 1024;
  const backlogMs = (): number => {
    let bytes = 0;
    for (const entry of pending.values()) bytes += entry.bytes;
    return Math.ceil(bytes / transferFloor * 1000);
  };
  let probing: Promise<boolean> | undefined;
  const probe = (timeoutMs = options.probeTimeoutMs ?? 10_000): Promise<boolean> => {
    if (ended) return Promise.resolve(false);
    probing ??= new Promise<boolean>(resolve => {
      const id = crypto.randomUUID();
      const timer = setTimeout(() => {
        pending.delete(id);
        end("主机没有响应，连接已失效。");
        resolve(false);
      }, timeoutMs + backlogMs());
      pending.set(id, { resolve: () => resolve(true), reject: () => resolve(!ended), timer, bytes: 0 });
      transmit(cipher!.encode({ method: "projects", id }));
    }).finally(() => { probing = undefined; });
    return probing;
  };
  heartbeat = setInterval(() => {
    if (!probing && (immediateProbe || pending.size === 0)) void probe(options.heartbeatTimeoutMs ?? 15_000);
  }, options.heartbeatMs ?? 20_000);
  (heartbeat as { unref?(): void }).unref?.();

  const connection: RemoteHostConnection = {
    closed,
    close: () => end(undefined),
    probe,
    route: options.direct ? "direct" : "relay",
    idle: () => pending.size === 0 && !probing,
    onUpdate(listener) {
      if (ended) return () => undefined;
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    onTurn(listener) {
      if (ended) return () => undefined;
      turnListeners.add(listener);
      return () => { turnListeners.delete(listener); };
    },
    onScreen(listener) {
      if (ended) return () => undefined;
      screenListeners.add(listener);
      return () => { screenListeners.delete(listener); };
    },
    onRunning(listener) {
      if (ended) return () => undefined;
      runningListeners.add(listener);
      return () => { runningListeners.delete(listener); };
    },
    request<T>(input: RemoteRequestInput, call: { id?: string } = {}) {
      if (ended) return Promise.reject(new Error("连接已关闭。"));
      const id = call.id ?? crypto.randomUUID();
      if (pending.has(id)) return Promise.reject(new Error("这个请求仍在等待电脑回复。"));
      let plain: Uint8Array<ArrayBuffer>;
      try { plain = cipher!.encode({ ...input, id } as RemoteFrame); }
      catch (error) { return Promise.reject(error); }
      const bytes = plain.length + 28;
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          clearTimeout(slow);
          pending.delete(id);
          reject(new RemoteOutcomeUnknownError("电脑没有及时响应。"));
          void probe();
        }, options.requestTimeoutMs ?? 60_000);
        const slow = immediateProbe ? setTimeout(() => { void probe(); }, options.slowProbeMs ?? 10_000) : undefined;
        pending.set(id, { resolve: value => resolve(value as T), reject, timer, slow, bytes });
        transmit(plain);
      });
    }
  };
  if (!options.device) return connection;
  try {
    const identified = await connection.request<{ host?: { name?: string }; immediateProbe?: boolean; attachmentThumbnails?: boolean; lan?: boolean; screenRtc?: boolean }>({ method: "identify", device: options.device });
    immediateProbe = identified.immediateProbe === true;
    return { ...connection, hostName: identified.host?.name, attachmentThumbnails: identified.attachmentThumbnails === true,
      lan: identified.lan === true, screenRtc: identified.screenRtc === true };
  } catch (error) {
    end(error instanceof Error ? error.message : "主机拒绝了此设备。");
    throw error;
  }
}

function standardBase64(bytes: Uint8Array): string {
  let value = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) value += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return btoa(value);
}
