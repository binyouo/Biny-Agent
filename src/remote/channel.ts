import { respondRemoteHandshake, retiredRemoteReply, type RemoteCipher, type RemoteFrame } from "./crypto.js";
import { remoteRequestSchema, type RemoteMobilePeer, type RemotePeerApi } from "./api.js";
import { redactSecrets } from "../utils/secrets.js";

/** 一条加密通道下层的传输：经中继转发的子通道，或局域网直连的 WebSocket。 */
export interface RemoteChannelTransport {
  sendText(text: string): void;
  sendPacket(packet: Uint8Array): void;
  /** 断开底层连接；通道已经释放了 Host 适配器。 */
  close(): void;
}

export interface RemoteChannelOptions {
  code: string;
  /** 省略时这是已退役的配对码：只对握手回复 pairing-replaced。 */
  createPeer?(emit: (value: unknown) => void, close: () => void): RemotePeerApi;
  /** 握手完成、Host 适配器已创建。 */
  onAuthenticated?(): void;
  /** 通道释放（主动关闭、校验失败或传输断开）后调用一次。 */
  onReleased?(authenticated: boolean): void;
}

export interface RemoteChannel {
  /** 收到一帧：握手阶段只收文本，之后只收加密包。返回值在这一帧处理完（含业务回复）后兑现。 */
  receive(frame: { text: string } | { packet: Uint8Array }): Promise<void>;
  /** 传输已经断开：释放 Host 适配器，不再回写。返回值在适配器关闭后兑现。 */
  release(): Promise<void>;
}

const handshakeTimeoutMs = 10_000;
const maxQueuedFrames = 16;
const maxOutputBytes = 2 * 1024 * 1024;
// 手机应用把一批 HTTP 请求和 WebSocket 帧放进同一条通道；响应正文按 hrack 限流，这里只兜底。
const maxQueuedMobileFrames = 512;
const maxMobileOutputBytes = 8 * 1024 * 1024;

/**
 * 每条已认证的加密通道：响应方握手、按序解密、业务请求逐个处理并加密回复。
 * 中继子通道与局域网直连共用这一实现，安全边界相同。
 */
export function openRemoteChannel(options: RemoteChannelOptions, transport: RemoteChannelTransport): RemoteChannel {
  let confirm: ((ok: string) => Promise<RemoteCipher>) | undefined;
  let cipher: RemoteCipher | undefined;
  let api: RemotePeerApi | undefined;
  let mobile: RemoteMobilePeer | undefined;
  let received = false;
  let input = Promise.resolve();
  let handling = Promise.resolve();
  let output = Promise.resolve();
  let queued = 0;
  let outputBytes = 0;
  let released: Promise<void> | undefined;
  const timer = setTimeout(() => close(), handshakeTimeoutMs);
  (timer as { unref?(): void }).unref?.();

  const release = (): Promise<void> => {
    if (released) return released;
    clearTimeout(timer);
    const current = api;
    api = undefined;
    // 手机这一侧的资源由 api.close 一并释放。
    mobile = undefined;
    released = Promise.resolve(current?.close()).then(() => undefined, () => undefined).finally(() => options.onReleased?.(current !== undefined));
    return released;
  };
  const close = (): void => {
    if (released) return;
    void release();
    transport.close();
  };
  const encryptedSend = (value: unknown): void => {
    if (released || !cipher) return;
    let plain: Uint8Array<ArrayBuffer>;
    try { plain = cipher.encode(value as RemoteFrame); }
    catch { close(); return; }
    const bytes = plain.length;
    outputBytes += bytes;
    if (outputBytes > (mobile ? maxMobileOutputBytes : maxOutputBytes)) { close(); return; }
    const sealing = cipher;
    output = output.then(async () => {
      if (released) return;
      const packet = await sealing.seal(plain);
      if (!released) transport.sendPacket(packet);
    }).catch(() => close()).finally(() => { outputBytes -= bytes; });
  };

  // 返回业务处理的等待对象而不是直接 await：解密串行，业务处理在自己的队列里继续。
  const accept = async (frame: { text: string } | { packet: Uint8Array }): Promise<{ handled?: Promise<void> }> => {
    if (released) return {};
    if (!cipher) {
      if (!("text" in frame)) throw new Error("Handshake expected.");
      if (!options.createPeer) {
        const reply = await retiredRemoteReply(options.code, frame.text);
        if (released) return {};
        transport.sendText(reply);
        close();
        return {};
      }
      if (!confirm) {
        const accepted = await respondRemoteHandshake(options.code, frame.text);
        if (released) return {};
        confirm = accepted.finish;
        transport.sendText(accepted.reply);
        return {};
      }
      const ready = await confirm(frame.text);
      if (released) return {};
      cipher = ready;
      clearTimeout(timer);
      api = options.createPeer(encryptedSend, close);
      options.onAuthenticated?.();
      return {};
    }
    if (!("packet" in frame)) throw new Error("Encrypted frame expected.");
    const opened = await cipher.open(frame.packet);
    if (released) return {};
    // 手机应用的第一帧就是隧道帧（t），桌面窗口与 CLI 的是业务请求（method）；一条通道只用其中一种。
    if (!received && (opened.t === "hreq" || opened.t === "wopen")) {
      mobile = api!.mobile?.(encryptedSend, close);
      if (!mobile) throw new Error("Unsupported remote client.");
    }
    received = true;
    if (mobile) { mobile.receive(opened); return {}; }
    const parsed = remoteRequestSchema.safeParse(opened);
    if (!parsed.success) throw new Error("Invalid remote request.");
    const request = parsed.data;
    const peer = api!;
    const respond = async (): Promise<void> => {
      if (released) return;
      try {
        const result = await peer.handle(request);
        encryptedSend({ t: "response", id: request.id, result });
      } catch (error) {
        encryptedSend({ t: "response", id: request.id, error: redactSecrets(error instanceof Error ? error.message : "Remote request failed.") });
      }
    };
    // 客户端用 projects 探测通道：它只读且与会话选择无关，立即处理，不排在冷启动项目之类的慢请求之后。
    if (request.method === "projects") return { handled: respond().catch(close) };
    handling = handling.then(respond).catch(close);
    return { handled: handling };
  };

  return {
    receive(frame) {
      if (released) return Promise.resolve();
      if (++queued > (mobile ? maxQueuedMobileFrames : maxQueuedFrames)) { queued--; close(); return Promise.resolve(); }
      let handled: Promise<void> | undefined;
      // 解密依赖收包计数器，必须按到达顺序串行。
      const work = input.then(async () => { handled = (await accept(frame)).handled; }).catch(() => close());
      input = work;
      return work.then(() => handled).finally(() => { queued--; });
    },
    release
  };
}
