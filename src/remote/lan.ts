import { createServer, type IncomingMessage } from "node:http";
import { hostname, networkInterfaces, type NetworkInterfaceInfo } from "node:os";
import type { Duplex } from "node:stream";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import type { RemotePeerApi } from "./api.js";
import { remoteMaxPacketBytes } from "./crypto.js";
import { openRemoteChannel } from "./channel.js";

/**
 * 局域网直连：手机与电脑在同一网络（或同一 Tailscale 网络）时不经中继，直接连到电脑上的这个端口。
 * 握手与加密和中继通道完全相同，配对码同时证明双方身份；监听端口本身不提供任何未加密的接口。
 */
export interface RemoteLanCandidates {
  port: number;
  /** `<主机名>.local` 与私有 IPv4 地址；有线/Wi-Fi 网卡在前，虚拟网卡只在没有别的地址时列出。 */
  hosts: string[];
  /** Tailscale 等 CGNAT 网段（100.64.0.0/10）的地址；连接更慢，手机放宽等待时间。 */
  tailnet?: string[];
}

export const remoteLanPort = 23019;
export const remoteLanPath = "/__biny_e2e__";
const maxConnections = 16;
const pingIntervalMs = 20_000;

// 虚拟机、容器与 VPN 的网卡：手机通常连不到这些地址。
const virtualInterface = /^(?:utun|tun|tap|bridge|vmnet|vboxnet|veth|docker|br-|virbr|llw|awdl|anpi|ap\d|gif|stf|zt|wg|ipsec|ppp|lo)/i;

function privateIPv4(address: string): boolean {
  const [a, b] = address.split(".").map(Number);
  return a === 10 || (a === 172 && b! >= 16 && b! <= 31) || (a === 192 && b === 168);
}

function tailnetIPv4(address: string): boolean {
  const [a, b] = address.split(".").map(Number);
  return a === 100 && b! >= 64 && b! <= 127;
}

/** 直连允许的地址：私有 IPv4、Tailscale 网段与 .local 名称，与下面公布的候选地址范围一致。 */
export function remoteDirectHost(hostname: string): boolean {
  if (hostname.endsWith(".local")) return true;
  const octets = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/u.exec(hostname);
  return octets !== null && (privateIPv4(hostname) || tailnetIPv4(hostname));
}

/** 按当前网卡计算；每次调用重新读取，网络切换后自然得到新地址。 */
export function remoteLanCandidates(port: number, interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(), host = hostname()): RemoteLanCandidates {
  const physical: Array<{ name: string; address: string }> = [];
  const virtual: string[] = [];
  const tailnet: string[] = [];
  for (const [name, entries] of Object.entries(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.family !== "IPv4" || entry.internal) continue;
      if (tailnetIPv4(entry.address)) tailnet.push(entry.address);
      else if (privateIPv4(entry.address)) {
        if (virtualInterface.test(name)) virtual.push(entry.address);
        else physical.push({ name, address: entry.address });
      }
    }
  }
  // macOS 的主 Wi-Fi/有线网卡通常是 en0，放在最前面。
  physical.sort((left, right) => Number(right.name === "en0") - Number(left.name === "en0"));
  const label = host.split(".")[0]?.trim();
  const hosts = [...new Set([...(label ? [`${label}.local`] : []), ...(physical.length ? physical.map(item => item.address) : virtual)])];
  return { port, hosts, tailnet: tailnet.length ? [...new Set(tailnet)] : undefined };
}

export interface RemoteLanOptions {
  code: string;
  createPeer(emit: (value: unknown) => void, close: () => void): RemotePeerApi;
  onPeerCount?(count: number): void;
  /** 省略时使用 23019；被占用时改用系统分配的端口。 */
  port?: number;
  host?: string;
}

export interface RemoteLanListener {
  readonly port: number;
  candidates(): RemoteLanCandidates;
  close(): Promise<void>;
}

export async function startRemoteLanListener(options: RemoteLanOptions): Promise<RemoteLanListener> {
  const server = createServer((_request, response) => { response.writeHead(404).end(); });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: remoteMaxPacketBytes + 1024, perMessageDeflate: false });
  const live = new Set<WebSocket>();
  const pending = new Set<Promise<void>>();
  let authenticated = 0;
  const track = (work: Promise<void>): void => { pending.add(work); void work.finally(() => pending.delete(work)); };

  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    const path = (request.url ?? "").split("?")[0];
    if (path !== remoteLanPath || live.size >= maxConnections) { socket.destroy(); return; }
    sockets.handleUpgrade(request, socket, head, ws => accept(ws));
  });

  function accept(ws: WebSocket): void {
    live.add(ws);
    let alive = true;
    ws.on("pong", () => { alive = true; });
    const ping = setInterval(() => {
      if (!alive) { ws.terminate(); return; }
      alive = false;
      ws.ping();
    }, pingIntervalMs);
    ping.unref();
    const channel = openRemoteChannel({
      code: options.code,
      createPeer: options.createPeer,
      onAuthenticated: () => { authenticated++; options.onPeerCount?.(authenticated); },
      onReleased: wasAuthenticated => { if (wasAuthenticated) { authenticated--; options.onPeerCount?.(authenticated); } }
    }, {
      sendText: text => { if (ws.readyState === ws.OPEN) ws.send(text); },
      sendPacket: packet => { if (ws.readyState === ws.OPEN) ws.send(packet, { binary: true }); },
      close: () => ws.close(1008, "Remote channel closed")
    });
    ws.on("message", (data: RawData, binary: boolean) => {
      const bytes = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
      track(channel.receive(binary ? { packet: new Uint8Array(bytes) } : { text: bytes.toString("utf8") }));
    });
    ws.on("close", () => {
      clearInterval(ping);
      live.delete(ws);
      track(channel.release());
    });
    ws.on("error", () => ws.terminate());
  }

  const listen = (port: number): Promise<void> => new Promise((resolve, reject) => {
    const failed = (error: Error): void => { server.off("listening", listening); reject(error); };
    const listening = (): void => { server.off("error", failed); resolve(); };
    server.once("error", failed);
    server.once("listening", listening);
    server.listen(port, options.host ?? "0.0.0.0");
  });
  try { await listen(options.port ?? remoteLanPort); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
    await listen(0);
  }
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : remoteLanPort;

  return {
    port,
    candidates: () => remoteLanCandidates(port),
    async close() {
      for (const ws of live) ws.terminate();
      await new Promise<void>(resolve => server.close(() => resolve()));
      sockets.close();
      // 与中继通道相同：等待中的请求最多 10 秒，超时报错交给上层的资源释放提示，不让停止一直挂住。
      let drainTimeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([Promise.allSettled([...pending]), new Promise<never>((_resolve, reject) => {
          drainTimeout = setTimeout(() => reject(new Error("LAN requests did not drain within 10 seconds.")), 10_000);
        })]);
      } finally { if (drainTimeout) clearTimeout(drainTimeout); }
    }
  };
}
