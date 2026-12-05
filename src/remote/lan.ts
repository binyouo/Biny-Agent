import { createServer, type IncomingMessage } from "node:http";
import { hostname, networkInterfaces, type NetworkInterfaceInfo } from "node:os";
import type { Duplex } from "node:stream";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import type { RemotePeerApi } from "./api.js";
import { remoteMaxPacketBytes } from "./crypto.js";
import { openRemoteChannel } from "./channel.js";

export interface RemoteLanCandidates {
  port: number;
  hosts: string[];
  tailnet?: string[];
}

export const remoteLanPort = 23019;
export const remoteLanPath = "/__biny_e2e__";
const maxConnections = 16;
const pingIntervalMs = 20_000;

const virtualInterface = /^(?:utun|tun|tap|bridge|vmnet|vboxnet|veth|docker|br-|virbr|llw|awdl|anpi|ap\d|gif|stf|zt|wg|ipsec|ppp|lo)/i;

function privateIPv4(address: string): boolean {
  const [a, b] = address.split(".").map(Number);
  return a === 10 || (a === 172 && b! >= 16 && b! <= 31) || (a === 192 && b === 168);
}

function tailnetIPv4(address: string): boolean {
  const [a, b] = address.split(".").map(Number);
  return a === 100 && b! >= 64 && b! <= 127;
}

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
  physical.sort((left, right) => Number(right.name === "en0") - Number(left.name === "en0"));
  const label = host.split(".")[0]?.trim();
  const hosts = [...new Set([...(label ? [`${label}.local`] : []), ...(physical.length ? physical.map(item => item.address) : virtual)])];
  return { port, hosts, tailnet: tailnet.length ? [...new Set(tailnet)] : undefined };
}

export interface RemoteLanOptions {
  code: string;
  createPeer(emit: (value: unknown) => void, close: () => void): RemotePeerApi;
  onPeerCount?(count: number): void;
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
      await Promise.allSettled([...pending]);
    }
  };
}
