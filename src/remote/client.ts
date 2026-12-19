/**
 * 远程客户端连接：经中继与主机 Biny 握手，之后只收发加密的 remoteRequestSchema 请求。
 * 只依赖 WebSocket 与 WebCrypto，桌面客户端窗口和后续移动端外壳共用；不自动重连、不重发请求，
 * 断线后由界面重新连接并读取会话确认结果。
 */
import type { MessageReaction } from "../session/reactions.js";
import type { PersonalPresence } from "../runtime/personalPresence.js";
import type { RemotePairing } from "./address.js";
import type { RemoteDeviceInfo, RemoteRequest, RemoteRunningItem, RemoteView } from "./api.js";
import { initiateRemoteHandshake, RemoteHandshakeError, RemotePairingReplacedError, routingToken, type RemoteCipher, type RemoteFrame } from "./crypto.js";
import type { TimelineTurn } from "../desktop/renderer/src/sessionTimeline.js";

type WithoutId<T> = T extends unknown ? Omit<T, "id"> : never;
export type RemoteRequestInput = WithoutId<RemoteRequest>;
export interface RemoteUpdate { view: RemoteView; event?: string }
export interface RemoteTurnUpdate { sessionId: string; turn: TimelineTurn }
/** 当前会话里一条消息的表情变了；reactions 是这条消息现在的完整列表。 */
export interface RemoteReactionsUpdate { sessionId: string; messageId: string; reactions: MessageReaction[] }
/** 主机推送的整份运行中列表；只在列表变化时发送。 */
export interface RemotePersonalNotice { projectId: string; sessionId: string; runId: string }
export interface RemoteRunningPush { items: RemoteRunningItem[] }
export type RemoteScreenPush = { t: "screen"; seq: number; [key: string]: unknown } | { t: "screen.end"; reason: string } | { t: "screen.notice"; message: string } | { t: "rtc"; kind: string; [key: string]: unknown };

/**
 * 请求已经发出却没有收到回复（超时，或等待期间连接中断）：主机可能执行了，也可能没有。
 * 只读请求可以直接重试；写操作要由调用方读取会话状态确认结果，不能盲目重发。
 */
export class RemoteOutcomeUnknownError extends Error {}
export { RemotePairingReplacedError };

export interface RemoteHostConnection {
  readonly hostName?: string;
  /** 主机声明的能力，取值见 api.ts 的 remoteFeatures；没有声明的不能请求。 */
  readonly features?: readonly string[];
  /** 主机能为历史附件图片生成缩略图（attachment.thumbnail）；旧版主机收到未知请求会关闭通道，不支持时不能发送。 */
  readonly attachmentThumbnails?: boolean;
  /** 主机开放了局域网直连，可以用 lan 请求读取候选地址。 */
  readonly lan?: boolean;
  /** 主机能用 WebRTC 发送实时画面与声音（screen.start 的 rtc 字段）。 */
  readonly screenRtc?: boolean;
  /** 主机提供个人助手的「今日」「例行任务」（personal.overview 等请求）。 */
  readonly personalPages?: boolean;
  /** 主机提供头像状态（personal.presence），请求一次后会推送变化。 */
  readonly personalPresence?: boolean;
  /** 这条连接是经中继还是直连到电脑。 */
  readonly route: "relay" | "direct";
  /** 没有等待回复的请求；换线路前据此确认不会打断进行中的操作。 */
  idle(): boolean;
  /** `id` 由调用方指定时可用于事后核对：发送消息时它同时是消息与运行的 ID。 */
  request<T>(input: RemoteRequestInput, call?: { id?: string }): Promise<T>;
  onUpdate(listener: (update: RemoteUpdate) => void): () => void;
  onTurn(listener: (update: RemoteTurnUpdate) => void): () => void;
  onPersonalChanged(listener: (notice?: RemotePersonalNotice) => void): () => void;
  onPersonalPresence(listener: (presence: PersonalPresence) => void): () => void;
  onReactions(listener: (update: RemoteReactionsUpdate) => void): () => void;
  onScreen(listener: (push: RemoteScreenPush) => void): () => void;
  onRunning(listener: (push: RemoteRunningPush) => void): () => void;
  /**
   * 确认通道仍然可用：发一个只读请求，主机有任何回复即为可用。超时视为通道已失效并关闭连接，
   * 由界面按断线重连。用于网络切换、回到前台等 socket 可能半开却收不到 close 的时刻。
   */
  probe(timeoutMs?: number): Promise<boolean>;
  readonly closed: Promise<string | undefined>;
  close(): void;
}

export interface ConnectOptions {
  /** 直连电脑的局域网地址（不经中继）；握手与加密和中继相同，配对码同时证明对方是那台电脑。 */
  direct?: { host: string; port: number };
  device?: RemoteDeviceInfo;
  WebSocket?: typeof WebSocket;
  handshakeTimeoutMs?: number;
  requestTimeoutMs?: number;
  probeTimeoutMs?: number;
  /** 请求多久没有回复就先探测一次通道；只对即时回复探测的主机生效。 */
  slowProbeMs?: number;
  /** 判断通道失效时假定的最低上行速率（字节/秒），用来为排在前面的大请求预留传输时间。 */
  transferFloorBytesPerSecond?: number;
  /** 连接期间定时探测通道的间隔与每次探测的等待时间；网络切换后半开的 socket 由此发现。 */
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
  // 加密帧以二进制收发，握手帧是文本。
  socket.binaryType = "arraybuffer";
  let finish!: (reason: string | undefined) => void;
  const closed = new Promise<string | undefined>(resolve => { finish = resolve; });
  let ended = false;
  const pending = new Map<string, { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout>; slow?: ReturnType<typeof setTimeout>; bytes: number }>();
  const listeners = new Set<(update: RemoteUpdate) => void>();
  const turnListeners = new Set<(update: RemoteTurnUpdate) => void>();
  const personalListeners = new Set<(notice?: RemotePersonalNotice) => void>();
  const presenceListeners = new Set<(presence: PersonalPresence) => void>();
  const reactionListeners = new Set<(update: RemoteReactionsUpdate) => void>();
  const screenListeners = new Set<(push: RemoteScreenPush) => void>();
  const runningListeners = new Set<(push: RemoteRunningPush) => void>();
  let handshakeFrame: ((data: string) => void) | undefined;
  let cipher: RemoteCipher | undefined;
  let incoming = Promise.resolve();
  let outgoing = Promise.resolve();
  // 握手完成后才开始；end 可能在那之前发生。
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
    personalListeners.clear();
    presenceListeners.clear();
    reactionListeners.clear();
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
    // 解密依赖收包计数器，必须按到达顺序串行处理。
    incoming = incoming.then(async () => {
      if (ended || !cipher) return;
      const value = await cipher.open(packet) as { t?: string; id?: string; result?: unknown; error?: string; view?: RemoteView; event?: string; projectId?: string; sessionId?: string; runId?: string; turn?: TimelineTurn; seq?: unknown; reason?: unknown; message?: unknown; messageId?: unknown; reactions?: unknown; items?: unknown; b?: unknown; image?: unknown; presence?: unknown };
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
      } else if (value.t === "personal.notice" && typeof value.projectId === "string" && typeof value.sessionId === "string" && typeof value.runId === "string") {
        for (const listener of personalListeners) listener({ projectId: value.projectId, sessionId: value.sessionId, runId: value.runId });
      } else if (value.t === "personal.changed") {
        for (const listener of personalListeners) listener();
      } else if (value.t === "personal.presence" && value.presence && typeof value.presence === "object") {
        for (const listener of presenceListeners) listener(value.presence as PersonalPresence);
      } else if (value.t === "reactions" && typeof value.sessionId === "string" && typeof value.messageId === "string" && Array.isArray(value.reactions)) {
        for (const listener of reactionListeners) listener({ sessionId: value.sessionId, messageId: value.messageId, reactions: value.reactions as MessageReaction[] });
      } else if (value.t === "screen" && typeof value.seq === "number") {
        // 画面以二进制字段传输；交给界面时还原成 base64，与截图接口的格式一致。
        const { b: image, ...push } = value;
        if (image instanceof Uint8Array) push.image = { ...push.image as object, dataBase64: standardBase64(image) };
        for (const listener of screenListeners) listener(push as RemoteScreenPush);
      } else if (value.t === "screen.end" && typeof value.reason === "string") {
        for (const listener of screenListeners) listener({ t: "screen.end", reason: value.reason });
      } else if (value.t === "screen.notice" && typeof value.message === "string") {
        for (const listener of screenListeners) listener({ t: "screen.notice", message: value.message });
      } else if (value.t === "rtc" && typeof (value as { kind?: unknown }).kind === "string") {
        // 实时画面信令原样交给界面：offer 与候选地址由手机上的 WebRTC 处理。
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
    // 计数器在 seal 调用时分配，加密与发送须串行以保持帧顺序。
    outgoing = outgoing.then(async () => {
      if (ended) return;
      socket.send(await cipher!.seal(plain));
    }).catch(() => end("加密消息发送失败，连接已关闭。"));
  };
  // 旧版主机按到达顺序逐个处理请求，探测会排在慢请求之后被误判为失效，只有声明即时回复探测的主机才提前探测。
  let immediateProbe = false;
  // 帧在同一条连接上按发送顺序上行，探测的回复排在已发出、尚未回复的请求之后。附件块这类大请求在慢网络上
  // 要传十几秒甚至更久，探测的截止时间按这些字节在最低速率下的传输时间顺延，否则通道正常也会被判为失效并重连；
  // 小请求的顺延只有几毫秒。按最低速率，一个附件块也能在请求超时（60 秒）内传完，请求超时不需顺延。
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
      // 主机返回错误也说明通道是通的；只有连接结束才算失败。
      pending.set(id, { resolve: () => resolve(true), reject: () => resolve(!ended), timer, bytes: 0 });
      transmit(cipher!.encode({ method: "projects", id }));
    }).finally(() => { probing = undefined; });
    return probing;
  };
  // 定时确认通道；旧版主机会把探测排在慢请求之后，只在没有在途请求时探测它们。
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
    onPersonalPresence(listener) {
      presenceListeners.add(listener);
      return () => { presenceListeners.delete(listener); };
    },
    onPersonalChanged(listener) {
      personalListeners.add(listener);
      return () => { personalListeners.delete(listener); };
    },
    onReactions(listener) {
      if (ended) return () => undefined;
      reactionListeners.add(listener);
      return () => { reactionListeners.delete(listener); };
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
      // 线上字节为明文加 IV 与认证标签。
      const bytes = plain.length + 28;
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          clearTimeout(slow);
          pending.delete(id);
          reject(new RemoteOutcomeUnknownError("电脑没有及时响应。"));
          // 超时可能只是主机处理慢，也可能是通道已半开；探测一次，失效时关闭连接以触发重连。
          void probe();
        }, options.requestTimeoutMs ?? 60_000);
        // 迟迟没有回复时先确认通道：断了就立即关闭并重连，通道正常则继续等这个请求。
        const slow = immediateProbe ? setTimeout(() => { void probe(); }, options.slowProbeMs ?? 10_000) : undefined;
        pending.set(id, { resolve: value => resolve(value as T), reject, timer, slow, bytes });
        transmit(plain);
      });
    }
  };
  if (!options.device) return connection;
  try {
    const identified = await connection.request<{ host?: { name?: string }; features?: string[]; immediateProbe?: boolean; attachmentThumbnails?: boolean; lan?: boolean; screenRtc?: boolean; personalPages?: boolean; personalPresence?: boolean }>({ method: "identify", device: options.device });
    immediateProbe = identified.immediateProbe === true;
    return { ...connection, hostName: identified.host?.name, features: identified.features, attachmentThumbnails: identified.attachmentThumbnails === true,
      lan: identified.lan === true, screenRtc: identified.screenRtc === true, personalPages: identified.personalPages === true,
      personalPresence: identified.personalPresence === true };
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
