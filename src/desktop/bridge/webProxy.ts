import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import http from "node:http";
import net from "node:net";
import tls from "node:tls";
import { proxyForUrl, resolveProxySettings } from "../../network/proxyFetch.js";

export interface WebProxyRule {
  /** 访问前的检查，抛出异常表示拒绝。 */
  check?(url: URL): Promise<void>;
  /** 上游代理，例如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080。undefined 表示直接连接。 */
  upstream(url: URL): string | undefined;
}

export interface WebProxyEndpoint { port: number; password: string }

/** 跟随系统设置的上游代理。 */
export function systemUpstream(url: URL): string | undefined {
  const settings = resolveProxySettings();
  return settings && proxyForUrl(url, settings);
}

/**
 * 解析 Chromium 格式的代理规则：“host:port”用于全部协议，“http=a:1;https=b:2;socks=c:3”按协议区分。
 * 同一项里用逗号列出多个时只用第一个。
 */
export function fixedUpstream(rules: string, bypass = ""): (url: URL) => string | undefined {
  const servers = new Map<string, string | undefined>();
  for (const part of rules.split(";").map((item) => item.trim()).filter(Boolean)) {
    const [, scheme, list] = /^(?:(http|https|socks|ftp)=)?(.+)$/u.exec(part)!;
    const first = list!.split(",")[0]!.trim();
    if (first === "direct://") { servers.set(scheme ?? "all", undefined); continue; }
    const url = first.includes("://") ? first : `${scheme === "socks" ? "socks5" : "http"}://${first}`;
    if (!URL.canParse(url) || !/^(https?|socks[45]?a?):$/u.test(new URL(url).protocol) || /^socks4/u.test(url)) throw new Error(`不支持的代理规则：${first}`);
    if (!new URL(url).port) throw new Error(`代理规则缺少端口：${first}`);
    servers.set(scheme ?? "all", url);
  }
  if (servers.size === 0) throw new Error("手动代理需要填写代理规则。");
  // 本机地址默认不走代理，规则里写 <-loopback> 可以取消，与 Chromium 一致。
  const entries = bypass.split(/[;,]/u).map((item) => item.trim()).filter(Boolean);
  const loopback = !entries.includes("<-loopback>");
  const noProxy = entries.filter((item) => item !== "<-loopback>");
  return (url) => {
    const scheme = url.protocol === "http:" ? "http" : "https";
    const chosen = servers.has(scheme) ? servers.get(scheme) : servers.has("all") ? servers.get("all") : servers.get("socks");
    if (!chosen || loopback && /^(localhost|.+\.localhost|127\..+|\[::1\])$/u.test(url.hostname)) return undefined;
    return proxyForUrl(url, { httpProxy: chosen, httpsProxy: chosen, noProxy });
  };
}

/**
 * 只供 Biny 的网页使用的本机代理。系统网页引擎不能逐个检查请求，也不能中途更换代理，
 * 所以需要检查内网地址或单独设置代理的网页都经过这里，用户名区分各自的规则。
 */
export class WebProxy {
  private readonly rules = new Map<string, WebProxyRule>();
  private readonly server = http.createServer();
  private readonly sockets = new Map<net.Socket, string>();
  private digest = Buffer.alloc(0);
  private opening: Promise<WebProxyEndpoint> | undefined;

  constructor(private readonly previous: WebProxyEndpoint | undefined) {
    this.server.on("connect", (request, socket: net.Socket, head) => { void this.tunnel(request, socket, head); });
    this.server.on("request", (request, response) => { void this.forward(request, response); });
    this.server.on("clientError", (_error, socket) => { socket.destroy(); });
  }

  /** 网页引擎记住了端口和密码，后台重启后要沿用原来的，被占用时明确失败。 */
  async open(): Promise<WebProxyEndpoint> {
    return await (this.opening ??= new Promise((resolve, reject) => {
      const password = this.previous?.password ?? randomBytes(24).toString("base64url");
      this.digest = createHash("sha256").update(password).digest();
      this.server.once("error", reject);
      this.server.listen(this.previous?.port ?? 0, "127.0.0.1", () => {
        this.server.off("error", reject);
        this.server.on("error", (error) => { console.warn("[Browser] 本机代理出错：", error.message); });
        this.server.unref();
        resolve({ port: (this.server.address() as net.AddressInfo).port, password });
      });
    }));
  }

  /** 更换规则后断开旧连接，新规则立刻生效。 */
  set(user: string, rule: WebProxyRule): void {
    this.rules.set(user, rule);
    this.disconnect(user);
  }

  delete(user: string): void {
    this.rules.delete(user);
    this.disconnect(user);
  }

  close(): void {
    for (const socket of this.sockets.keys()) socket.destroy();
    this.server.close();
  }

  private disconnect(user: string): void {
    for (const [socket, owner] of this.sockets) if (owner === user) socket.destroy();
  }

  private track(socket: net.Socket, user: string): void {
    this.sockets.set(socket, user);
    socket.once("close", () => { this.sockets.delete(socket); });
  }

  private authorize(request: http.IncomingMessage): { user: string; rule: WebProxyRule } | undefined {
    const [scheme, encoded] = (request.headers["proxy-authorization"] ?? "").split(" ");
    if (scheme?.toLowerCase() !== "basic" || !encoded) return undefined;
    const text = Buffer.from(encoded, "base64").toString();
    const separator = text.indexOf(":");
    const user = text.slice(0, separator);
    const rule = this.rules.get(user);
    if (separator < 0 || !rule || !timingSafeEqual(createHash("sha256").update(text.slice(separator + 1)).digest(), this.digest)) return undefined;
    return { user, rule };
  }

  private async tunnel(request: http.IncomingMessage, socket: net.Socket, head: Buffer): Promise<void> {
    socket.on("error", () => { socket.destroy(); });
    const refuse = (status: string): void => { socket.end(`HTTP/1.1 ${status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`); };
    const access = this.authorize(request);
    if (!access) { socket.end("HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm=\"Biny\"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"); return; }
    // 隧道里可能是 http 也可能是 https，按端口判断只影响选用哪个上游代理。
    const target = `${request.url?.endsWith(":80") ? "http" : "https"}://${request.url ?? ""}`;
    if (!URL.canParse(target)) { refuse("400 Bad Request"); return; }
    try {
      const upstream = await this.connect(new URL(target), access);
      this.track(socket, access.user);
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      upstream.pipe(socket).pipe(upstream);
      upstream.once("close", () => { socket.destroy(); });
      socket.once("close", () => { upstream.destroy(); });
    } catch { refuse("502 Bad Gateway"); }
  }

  private async forward(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
    const access = this.authorize(request);
    if (!access) { response.writeHead(407, { "proxy-authenticate": "Basic realm=\"Biny\"" }).end(); return; }
    if (!URL.canParse(request.url ?? "") || new URL(request.url!).protocol !== "http:") { response.writeHead(400).end(); return; }
    const url = new URL(request.url!);
    try {
      const socket = await this.connect(url, access);
      const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => !name.startsWith("proxy-")));
      const outgoing = http.request({ createConnection: () => socket, method: request.method, path: `${url.pathname}${url.search}`, headers: { ...headers, host: url.host, connection: "close" } }, (incoming) => {
        response.writeHead(incoming.statusCode ?? 502, incoming.headers);
        incoming.pipe(response);
      });
      outgoing.on("error", () => { response.destroy(); });
      response.once("close", () => { outgoing.destroy(); });
      request.pipe(outgoing);
    } catch { if (!response.headersSent) response.writeHead(502); response.end(); }
  }

  private async connect(url: URL, { user, rule }: { user: string; rule: WebProxyRule }): Promise<net.Socket> {
    await rule.check?.(url);
    const port = Number(url.port || (url.protocol === "http:" ? 80 : 443));
    const host = url.hostname.replace(/^\[|\]$/gu, "");
    const upstream = rule.upstream(url);
    const socket = upstream ? await connectThrough(new URL(upstream), host, port) : await open({ host, port });
    // 域名可能在检查之后换成内网地址，以真正连上的地址为准。
    if (!upstream && rule.check && socket.remoteAddress) {
      const address = socket.remoteAddress.replace(/^::ffff:/u, "");
      try { await rule.check(new URL(`${url.protocol}//${net.isIPv6(address) ? `[${address}]` : address}:${String(port)}/`)); }
      catch (error) { socket.destroy(); throw error; }
    }
    this.track(socket, user);
    return socket;
  }
}

async function open(options: net.TcpNetConnectOpts, secure = false): Promise<net.Socket> {
  return await new Promise((resolve, reject) => {
    const socket = secure ? tls.connect({ ...options, servername: net.isIP(options.host!) ? undefined : options.host }) : net.connect({ ...options, autoSelectFamily: true });
    socket.setTimeout(20_000, () => { socket.destroy(new Error("连接超时。")); });
    socket.once("error", reject);
    socket.once(secure ? "secureConnect" : "connect", () => {
      socket.setTimeout(0);
      socket.off("error", reject);
      socket.on("error", () => { socket.destroy(); });
      resolve(socket);
    });
  });
}

/** 从上游读满指定的内容，多读到的放回去。 */
async function receive(socket: net.Socket, enough: (data: Buffer) => number): Promise<Buffer> {
  let data = Buffer.alloc(0);
  return await new Promise((resolve, reject) => {
    const finish = (error?: Error): void => { socket.off("data", read); socket.off("close", closed); clearTimeout(timer); if (error) { socket.destroy(); reject(error); } };
    const closed = (): void => { finish(new Error("上游代理断开了连接。")); };
    const timer = setTimeout(() => { finish(new Error("上游代理没有响应。")); }, 20_000);
    const read = (chunk: Buffer): void => {
      data = Buffer.concat([data, chunk]);
      const length = enough(data);
      if (length < 0) { if (data.length > 65_536) finish(new Error("上游代理的回应无效。")); return; }
      finish();
      socket.pause();
      if (data.length > length) socket.unshift(data.subarray(length));
      resolve(data.subarray(0, length));
    };
    socket.on("data", read);
    socket.once("close", closed);
    socket.resume();
  });
}

async function connectThrough(upstream: URL, host: string, port: number): Promise<net.Socket> {
  const secure = upstream.protocol === "https:";
  const socket = await open({ host: upstream.hostname.replace(/^\[|\]$/gu, ""), port: Number(upstream.port || (secure ? 443 : 80)) }, secure);
  if (upstream.protocol.startsWith("socks")) {
    socket.write(Buffer.from([5, 1, 0]));
    const greeting = await receive(socket, (data) => data.length >= 2 ? 2 : -1);
    const name = Buffer.from(host);
    if (greeting[1] !== 0 || name.length > 255) { socket.destroy(); throw new Error("SOCKS 代理拒绝连接。"); }
    // 一律交给代理解析域名，与 Chromium 一致。
    socket.write(Buffer.concat([Buffer.from([5, 1, 0, 3, name.length]), name, Buffer.from([port >> 8, port & 255])]));
    const reply = await receive(socket, (data) => {
      if (data.length < 5) return -1;
      const length = data[3] === 1 ? 10 : data[3] === 4 ? 22 : 7 + data[4]!;
      return data.length >= length ? length : -1;
    });
    if (reply[1] !== 0) { socket.destroy(); throw new Error("SOCKS 代理无法连接目标。"); }
    return socket;
  }
  const authority = `${host.includes(":") ? `[${host}]` : host}:${String(port)}`;
  const credentials = upstream.username ? `Proxy-Authorization: Basic ${Buffer.from(`${decodeURIComponent(upstream.username)}:${decodeURIComponent(upstream.password)}`).toString("base64")}\r\n` : "";
  socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n${credentials}\r\n`);
  const reply = await receive(socket, (data) => { const end = data.indexOf("\r\n\r\n"); return end < 0 ? -1 : end + 4; });
  if (!/^HTTP\/1\.[01] 2\d\d/u.test(reply.toString("latin1"))) { socket.destroy(); throw new Error("上游代理拒绝连接。"); }
  return socket;
}
