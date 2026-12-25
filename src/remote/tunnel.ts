import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import { z } from "zod";
import { remoteMaxPacketBytes, routingToken } from "./crypto.js";
import type { RemotePeerApi } from "./api.js";
import { openRemoteChannel, type RemoteChannel } from "./channel.js";
import { remoteRelayUrl } from "./address.js";

interface TunnelOptions {
  relay: string;
  code: string;
  registrationKey?: string;
  name?: string;
  /**
   * close 主动关闭该通道，供主机移除设备时断开在线连接。省略时这是已退役的配对码：
   * 只对握手回复 pairing-replaced，让仍持有旧码的设备知道需要重新配对。
   */
  createPeer?(emit: (value: unknown) => void, close: () => void): RemotePeerApi;
  onStatus?(status: "connected" | "reconnecting"): void;
  onPeerCount?(count: number): void;
}

// 握手帧以文本 s 转发；加密包是二进制，中继以 base64 的 b 转发。这里校验失败会断开所有设备共用的中继连接，
// 所以不在这里限制 s 和 b 的长度：超长的包只关闭发送它的那条通道，握手帧的长度由 crypto.ts 检查。
const envelope = z.object({ t: z.string(), id: z.string().min(1).max(128).optional(), path: z.string().max(4096).optional(), s: z.string().optional(), b: z.string().optional() }).passthrough();
const maxPacketChars = Math.ceil(remoteMaxPacketBytes / 3) * 4;
// 单帧超过这个值时 ws 会以 1009 断开整条中继连接，因此远大于单条消息上限，只用来限制内存占用。
const maxRelayFrameBytes = 64 * 1024 * 1024;
const terminalCodes = new Set([4000, 4002, 4003, 4401]);

export class RelayRegistrationRejectedError extends Error {
  constructor() { super("Relay registration was rejected. Check the relay registration key or token."); }
}

export async function runRemoteTunnel(options: TunnelOptions, signal: AbortSignal): Promise<void> {
  const url = remoteRelayUrl(options.relay);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/agent";
  const tokenHash = createHash("sha256").update(await routingToken(options.code)).digest("hex");
  url.searchParams.set("th", tokenHash);
  let attempts = 0;
  while (!signal.aborted) {
    const result = await connect(url, tokenHash, options, signal);
    if (signal.aborted) return;
    if (result.code === 4000) throw new Error("Remote pairing is already registered elsewhere. Restart with a new connect code.");
    if (terminalCodes.has(result.code)) throw new RelayRegistrationRejectedError();
    attempts = result.registered ? 0 : attempts + 1;
    options.onStatus?.("reconnecting");
    try { await delay(Math.min(30_000, 1000 * 2 ** Math.min(attempts, 5)), undefined, { signal }); }
    catch (error) { if (!signal.aborted) throw error; }
  }
}

async function connect(url: URL, tokenHash: string, options: TunnelOptions, signal: AbortSignal): Promise<{ code: number; registered: boolean }> {
  const socket = new WebSocket(url, { maxPayload: maxRelayFrameBytes, handshakeTimeout: 10_000, followRedirects: false });
  const peers = new Map<string, RemoteChannel>();
  const pending = new Set<Promise<void>>();
  let registered = false;
  let authenticated = 0;
  const track = (work: Promise<void>): void => {
    pending.add(work);
    void work.finally(() => pending.delete(work));
  };
  const send = (value: unknown): void => {
    if (socket.readyState !== WebSocket.OPEN) throw new Error("Remote connection closed.");
    if (socket.bufferedAmount > 4 * 1024 * 1024) { socket.terminate(); throw new Error("Remote connection stalled."); }
    socket.send(JSON.stringify(value));
  };
  const open = (id: string): RemoteChannel => {
    const channel: RemoteChannel = openRemoteChannel({ code: options.code, createPeer: options.createPeer,
      onAuthenticated: () => { authenticated++; options.onPeerCount?.(authenticated); },
      onReleased: wasAuthenticated => {
        if (peers.get(id) === channel) peers.delete(id);
        if (wasAuthenticated) { authenticated--; options.onPeerCount?.(authenticated); }
      } }, {
      sendText: text => send({ t: "wmsg", id, s: text }),
      sendPacket: packet => send({ t: "wmsg", id, b: Buffer.from(packet).toString("base64") }),
      close: () => {
        if (peers.get(id) === channel) peers.delete(id);
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ t: "wclose", id, code: 1008, reason: "Remote channel closed" }), error => { if (error) socket.terminate(); });
      }
    });
    return channel;
  };
  const timeout = setTimeout(() => socket.terminate(), 10_000);
  let alive = true;
  const heartbeat = setInterval(() => {
    if (!alive) { socket.terminate(); return; }
    if (socket.readyState === WebSocket.OPEN) { alive = false; socket.ping(); }
  }, 25_000);
  const stop = (): void => socket.terminate();
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  socket.on("pong", () => { alive = true; });
  socket.on("error", () => undefined);
  socket.on("open", () => send({ t: "register", tokenHash, name: options.name ?? "Biny", key: options.registrationKey, proto: 1 }));
  socket.on("message", (data, binary) => {
    try {
      if (binary) throw new Error("Unexpected binary relay frame.");
      const frame = envelope.parse(JSON.parse(data.toString()));
      if (frame.t === "registered") { registered = true; clearTimeout(timeout); options.onStatus?.("connected"); return; }
      if (frame.t === "error") return;
      if (!registered) throw new Error("Relay is not registered.");
      const id = frame.id;
      if (!id) return;
      if (frame.t === "hreq") { send({ t: "hres", id, status: 403, headers: {} }); send({ t: "hend", id }); return; }
      if (frame.t === "wopen") {
        if (frame.path !== "/__biny_e2e__" || peers.has(id) || peers.size >= 8) { send({ t: "werr", id, message: "Encrypted remote channel required or connection limit reached" }); return; }
        peers.set(id, open(id));
        send({ t: "wopened", id });
        return;
      }
      if (frame.t === "wclose") { const channel = peers.get(id); peers.delete(id); if (channel) track(channel.release()); return; }
      if (frame.t !== "wmsg") return;
      const channel = peers.get(id);
      if (!channel) return;
      if ((frame.b?.length ?? 0) > maxPacketChars) { peers.delete(id); track(channel.release()); send({ t: "wclose", id, code: 1009, reason: "Remote message exceeds limit" }); return; }
      // 握手阶段只收文本帧，握手完成后只收加密包；通道自己检查阶段是否匹配。
      const text = frame.s;
      const packet = typeof frame.b === "string" ? Buffer.from(frame.b, "base64") : undefined;
      if ((text === undefined) === (packet === undefined)) { peers.delete(id); track(channel.release()); send({ t: "wclose", id, code: 1008, reason: "Remote channel closed" }); return; }
      track(channel.receive(text !== undefined ? { text } : { packet: packet! }));
    } catch { socket.close(1008, "Invalid relay frame"); }
  });
  try {
    const code = await new Promise<number>(resolve => socket.once("close", (code) => resolve(code)));
    return { code, registered };
  } finally {
    clearTimeout(timeout);
    clearInterval(heartbeat);
    signal.removeEventListener("abort", stop);
    for (const channel of peers.values()) track(channel.release());
    peers.clear();
    socket.terminate();
    let drainTimeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([Promise.all(pending), new Promise<never>((_resolve, reject) => {
        drainTimeout = setTimeout(() => reject(new Error("Remote requests did not drain within 10 seconds.")), 10_000);
      })]);
    } finally { if (drainTimeout) clearTimeout(drainTimeout); }
  }
}
