/**
 * 远程客户端连接：经中继与主机 Biny 握手，之后只收发加密的 remoteRequestSchema 请求。
 * 只依赖 WebSocket 与 WebCrypto，桌面客户端窗口和后续移动端外壳共用；不自动重连、不重发请求，
 * 断线后由界面重新连接并读取会话确认结果。
 */
import type { RemotePairing } from "./address.js";
import type { RemoteDeviceInfo, RemoteRequest, RemoteView } from "./api.js";
import { beginRemoteHandshake, routingToken, type RemoteCipher } from "./crypto.js";
import type { TimelineTurn } from "../desktop/renderer/src/sessionTimeline.js";

type WithoutId<T> = T extends unknown ? Omit<T, "id"> : never;
export type RemoteRequestInput = WithoutId<RemoteRequest>;
export interface RemoteUpdate { view: RemoteView; event?: string }
/** 主机按桌面端同一投影推送的当前回合；同 id 的回合整体替换。 */
export interface RemoteTurnUpdate { sessionId: string; turn: TimelineTurn }
/** 「电脑」面板的画面推送：一帧画面，或画面会话结束及原因。 */
export type RemoteScreenPush = { t: "screen"; seq: number; [key: string]: unknown } | { t: "screen.end"; reason: string };

export interface RemoteHostConnection {
  /** 主机在登记设备后返回的名称；未登记设备时为空。 */
  readonly hostName?: string;
  request<T>(input: RemoteRequestInput): Promise<T>;
  onUpdate(listener: (update: RemoteUpdate) => void): () => void;
  onTurn(listener: (update: RemoteTurnUpdate) => void): () => void;
  onScreen(listener: (push: RemoteScreenPush) => void): () => void;
  /** 连接结束时兑现；主动 close 为 undefined，其余为断开原因。 */
  readonly closed: Promise<string | undefined>;
  close(): void;
}

interface ConnectOptions {
  /** 连接后登记的设备身份；主机据此显示已配对设备，并拒绝已移除的设备。 */
  device?: RemoteDeviceInfo;
  WebSocket?: typeof WebSocket;
  handshakeTimeoutMs?: number;
  requestTimeoutMs?: number;
}

function remoteClientSocketUrl(relay: string, token: string): string {
  const url = new URL(relay);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = `/c/${token}/__biny_e2e__`;
  return url.href;
}

export async function connectRemoteHost(pairing: RemotePairing, options: ConnectOptions = {}): Promise<RemoteHostConnection> {
  const Socket = options.WebSocket ?? globalThis.WebSocket;
  const socket = new Socket(remoteClientSocketUrl(pairing.relay, await routingToken(pairing.code)));
  let finish!: (reason: string | undefined) => void;
  const closed = new Promise<string | undefined>(resolve => { finish = resolve; });
  let ended = false;
  const pending = new Map<string, { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
  const listeners = new Set<(update: RemoteUpdate) => void>();
  const turnListeners = new Set<(update: RemoteTurnUpdate) => void>();
  const screenListeners = new Set<(push: RemoteScreenPush) => void>();
  let handshakeFrame: ((data: string) => void) | undefined;
  let cipher: RemoteCipher | undefined;
  let incoming = Promise.resolve();
  let outgoing = Promise.resolve();
  const end = (reason: string | undefined): void => {
    if (ended) return;
    ended = true;
    for (const [id, entry] of pending) { clearTimeout(entry.timer); entry.reject(new Error(reason ?? "连接已关闭。")); pending.delete(id); }
    listeners.clear();
    turnListeners.clear();
    screenListeners.clear();
    if (socket.readyState === Socket.CONNECTING || socket.readyState === Socket.OPEN) socket.close();
    finish(reason);
  };
  socket.addEventListener("close", () => end("与主机的连接已断开。"));
  socket.addEventListener("error", () => end("无法连接中继或主机，请确认主机 Biny 已开启远程访问。"));
  socket.addEventListener("message", event => {
    if (typeof event.data !== "string") { end("收到无法识别的中继数据。"); return; }
    const data = event.data;
    if (handshakeFrame) { const accept = handshakeFrame; handshakeFrame = undefined; accept(data); return; }
    // 解密依赖收包序号，必须按到达顺序串行处理。
    incoming = incoming.then(async () => {
      if (ended || !cipher) return;
      const value = await cipher.decrypt(data) as { t?: string; id?: string; result?: unknown; error?: string; view?: RemoteView; event?: string; sessionId?: string; turn?: TimelineTurn; seq?: unknown; reason?: unknown };
      if (value.t === "response" && typeof value.id === "string") {
        const entry = pending.get(value.id);
        if (!entry) return;
        pending.delete(value.id);
        clearTimeout(entry.timer);
        if (typeof value.error === "string") entry.reject(new Error(value.error));
        else entry.resolve(value.result);
      } else if (value.t === "update" && value.view) {
        for (const listener of listeners) listener({ view: value.view, event: value.event });
      } else if (value.t === "turn" && typeof value.sessionId === "string" && value.turn) {
        for (const listener of turnListeners) listener({ sessionId: value.sessionId, turn: value.turn });
      } else if (value.t === "screen" && typeof value.seq === "number") {
        for (const listener of screenListeners) listener(value as RemoteScreenPush);
      } else if (value.t === "screen.end" && typeof value.reason === "string") {
        for (const listener of screenListeners) listener({ t: "screen.end", reason: value.reason });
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
        const handshake = await beginRemoteHandshake(pairing.code);
        const welcome = new Promise<string>((resolve, reject) => {
          handshakeFrame = resolve;
          void closed.then(reason => reject(new Error(reason)));
        });
        socket.send(JSON.stringify(handshake.hello));
        const frame = await welcome;
        try { cipher = await handshake.finish(JSON.parse(frame)); }
        catch { throw new Error("握手认证失败：配对码不正确或已重新生成。"); }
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

  const connection: RemoteHostConnection = {
    closed,
    close: () => end(undefined),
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
    request<T>(input: RemoteRequestInput) {
      if (ended) return Promise.reject(new Error("连接已关闭。"));
      const id = crypto.randomUUID();
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(id); reject(new Error("主机响应超时；操作结果未知，请刷新会话确认。")); }, options.requestTimeoutMs ?? 60_000);
        pending.set(id, { resolve: value => resolve(value as T), reject, timer });
        // 发送序号在 encrypt 调用时分配，加密与发送须串行以保持帧顺序。
        outgoing = outgoing.then(async () => {
          if (ended) return;
          socket.send(await cipher!.encrypt({ ...input, id }));
        }).catch(() => end("加密消息发送失败，连接已关闭。"));
      });
    }
  };
  if (!options.device) return connection;
  try {
    const identified = await connection.request<{ host?: { name?: string } }>({ method: "identify", device: options.device });
    return { ...connection, hostName: identified.host?.name };
  } catch (error) {
    end(error instanceof Error ? error.message : "主机拒绝了此设备。");
    throw error;
  }
}
