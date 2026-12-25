/**
 * 手机应用的隧道：HTTP 请求与 WebSocket 复用同一条已加密通道。
 *
 * 手机发 hreq（大正文另经 hbody / hreqend 分块）、wopen / wmsg / wclose；主机回 hres / hchunk / hend 与 wopened / wmsg。
 * 两个方向各有接收确认：hack 让手机继续上传，hrack 让主机继续发响应正文，慢连接上不会把整份正文堆在发送队列里。
 */
import type { RemoteFrame } from "../crypto.js";
import { redactSecrets } from "../../utils/secrets.js";

export interface MobileRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Record<string, string>;
  body: Buffer;
}
export interface MobileResponse { status: number; headers?: Record<string, string>; body?: Buffer | string }

export interface MobileSocket {
  text(value: string): void;
  binary(value: Uint8Array): void;
  close(code?: number, reason?: string): void;
}
export interface MobileSocketHandler {
  text?(value: string): void;
  close?(): void;
}

export interface MobileTunnelHandlers {
  request(request: MobileRequest): Promise<MobileResponse>;
  /** 抛错即拒绝这个 WebSocket。 */
  open(path: string, query: URLSearchParams, socket: MobileSocket): Promise<MobileSocketHandler>;
}

export interface MobileTunnel {
  receive(frame: RemoteFrame): void;
  close(): void;
}

export const mobileMaxBodyBytes = 50 * 1024 * 1024;
const chunkBytes = 32 * 1024;
const responseWindowBytes = 1024 * 1024;
const maxRequests = 128;
const maxSockets = 32;

interface Pending { request: MobileRequest; chunks: Buffer[]; received: number; done: boolean; cancelled: boolean }

export function createMobileTunnel(handlers: MobileTunnelHandlers, send: (frame: RemoteFrame) => void, fail: () => void): MobileTunnel {
  const requests = new Map<string, Pending>();
  const sockets = new Map<string, { handler?: MobileSocketHandler; queued: string[]; closed: boolean }>();
  let inFlight = 0;
  let waiting: Array<() => void> = [];
  let closed = false;

  const room = async (): Promise<void> => {
    while (!closed && inFlight >= responseWindowBytes) await new Promise<void>(resolve => { waiting.push(resolve); });
  };
  const wake = (): void => { const list = waiting; waiting = []; for (const resolve of list) resolve(); };

  const respond = async (id: string, pending: Pending): Promise<void> => {
    pending.request.body = Buffer.concat(pending.chunks);
    pending.chunks = [];
    let response: MobileResponse;
    try { response = await handlers.request(pending.request); }
    catch (error) {
      response = { status: 500, headers: { "content-type": "application/json" },
        body: JSON.stringify({ error: redactSecrets(error instanceof Error ? error.message : "Request failed.") }) };
    }
    const live = (): boolean => !closed && !pending.cancelled;
    if (live()) {
      send({ t: "hres", id, status: response.status, headers: response.headers ?? {} });
      const body = typeof response.body === "string" ? Buffer.from(response.body) : response.body ?? Buffer.alloc(0);
      for (let offset = 0; offset < body.length && live(); offset += chunkBytes) {
        await room();
        if (!live()) break;
        const chunk = body.subarray(offset, offset + chunkBytes);
        inFlight += chunk.length;
        send({ t: "hchunk", id, b: chunk });
      }
      if (live()) send({ t: "hend", id });
    }
    if (requests.get(id) === pending) requests.delete(id);
  };

  const append = (id: string, pending: Pending, bytes: unknown): boolean => {
    if (!(bytes instanceof Uint8Array) || bytes.length === 0) return true;
    pending.received += bytes.length;
    if (pending.received > mobileMaxBodyBytes) {
      pending.cancelled = true;
      requests.delete(id);
      send({ t: "hres", id, status: 413, headers: { "content-type": "application/json" } });
      send({ t: "hchunk", id, b: Buffer.from(JSON.stringify({ error: "The upload is too large." })) });
      send({ t: "hend", id });
      return false;
    }
    pending.chunks.push(Buffer.from(bytes));
    return true;
  };

  const openSocket = (id: string, target: string): void => {
    if (sockets.has(id) || sockets.size >= maxSockets) { send({ t: "werr", id, message: "Too many open sockets." }); return; }
    const entry: { handler?: MobileSocketHandler; queued: string[]; closed: boolean } = { queued: [], closed: false };
    sockets.set(id, entry);
    const url = parseTarget(target);
    const socket: MobileSocket = {
      text: value => { if (!closed && !entry.closed) send({ t: "wmsg", id, s: value }); },
      binary: value => { if (!closed && !entry.closed) send({ t: "wmsg", id, b: value }); },
      close: (code = 1000, reason = "") => {
        if (closed || entry.closed) return;
        entry.closed = true;
        sockets.delete(id);
        send({ t: "wclose", id, code, reason });
        entry.handler?.close?.();
      }
    };
    void handlers.open(url.path, url.query, { ...socket,
      // 打开回调里就发出的消息要排在 wopened 之后。
      text: value => { opened(); socket.text(value); }, binary: value => { opened(); socket.binary(value); }
    }).then(handler => {
      entry.handler = handler;
      if (closed || entry.closed) { handler.close?.(); return; }
      opened();
      for (const text of entry.queued.splice(0)) handler.text?.(text);
    }, (error: unknown) => {
      if (closed || entry.closed) return;
      entry.closed = true;
      sockets.delete(id);
      send({ t: "werr", id, message: redactSecrets(error instanceof Error ? error.message : "Unable to open the socket.") });
    });
    let announced = false;
    function opened(): void {
      if (announced || closed || entry.closed) return;
      announced = true;
      send({ t: "wopened", id });
    }
  };

  const receive = (frame: RemoteFrame): void => {
    if (closed) return;
    if (frame.t === "hrack") {
      if (typeof frame.n === "number" && frame.n > 0) { inFlight = Math.max(0, inFlight - frame.n); wake(); }
      return;
    }
    const id = frame.id;
    if (typeof id !== "string" || id.length === 0 || id.length > 64) throw new Error("Invalid tunnel frame.");
    if (frame.t === "hreq") {
      if (typeof frame.method !== "string" || typeof frame.path !== "string" || requests.has(id)) throw new Error("Invalid tunnel request.");
      if (requests.size >= maxRequests) { send({ t: "herr", id, message: "Too many requests at once." }); return; }
      const url = parseTarget(frame.path);
      const pending: Pending = { request: { method: frame.method.toUpperCase(), path: url.path, query: url.query, headers: headersOf(frame.headers), body: Buffer.alloc(0) },
        chunks: [], received: 0, done: false, cancelled: false };
      requests.set(id, pending);
      if (!append(id, pending, frame.b)) return;
      if (frame.stream === true || frame.stream === 1) return;
      pending.done = true;
      void respond(id, pending);
      return;
    }
    if (frame.t === "hbody" || frame.t === "hreqend") {
      const pending = requests.get(id);
      if (!pending || pending.done) return;
      if (frame.t === "hbody") {
        const size = frame.b instanceof Uint8Array ? frame.b.length : 0;
        if (append(id, pending, frame.b) && size > 0) send({ t: "hack", id, n: size });
        return;
      }
      pending.done = true;
      void respond(id, pending);
      return;
    }
    if (frame.t === "hcancel") {
      const pending = requests.get(id);
      if (pending) { pending.cancelled = true; requests.delete(id); wake(); }
      return;
    }
    if (frame.t === "wopen") {
      if (typeof frame.path !== "string") throw new Error("Invalid tunnel socket.");
      openSocket(id, frame.path);
      return;
    }
    const entry = sockets.get(id);
    if (!entry) return;
    if (frame.t === "wmsg") {
      const text = typeof frame.s === "string" ? frame.s : frame.b instanceof Uint8Array ? Buffer.from(frame.b).toString("utf8") : undefined;
      if (text === undefined) return;
      if (entry.handler) entry.handler.text?.(text);
      else if (entry.queued.length < 64) entry.queued.push(text);
      return;
    }
    if (frame.t === "wclose") {
      entry.closed = true;
      sockets.delete(id);
      entry.handler?.close?.();
    }
  };

  return {
    receive(frame) {
      try { receive(frame); }
      catch { fail(); }
    },
    close() {
      if (closed) return;
      closed = true;
      for (const pending of requests.values()) pending.cancelled = true;
      requests.clear();
      wake();
      for (const entry of sockets.values()) { entry.closed = true; entry.handler?.close?.(); }
      sockets.clear();
    }
  };
}

function parseTarget(target: string): { path: string; query: URLSearchParams } {
  const url = new URL(target.startsWith("/") ? target : `/${target}`, "http://biny.local");
  return { path: url.pathname, query: url.searchParams };
}

function headersOf(value: unknown): Record<string, string> {
  const headers: Record<string, string> = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return headers;
  for (const [name, item] of Object.entries(value)) if (typeof item === "string") headers[name.toLowerCase()] = item;
  return headers;
}
