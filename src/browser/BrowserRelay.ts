import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";
import { BrowserRelayError, isRelayMutation, relayAnswerSchema, relayBinarySchema, relayProtocolVersion, relaySchemas, relayTabSchema, type RelayMethod, type RelayState, type RelayStatus } from "./relayProtocol.js";
import { relayCredentialsSchema } from "./relayClient.js";

/** 一个 Chrome 配置里的扩展。browserId 是扩展自己保存的编号，重连后不变。 */
interface Connection { socket: WebSocket; id: string; name: string; ready: boolean; alive: boolean; since: number; pending: Map<string, Pending> }
interface Pending { resolve(value: unknown): void; reject(error: BrowserRelayError): void; mutation: boolean }

const helloSchema = z.object({ type: z.literal("hello"), version: z.number().int(), browserName: z.string().trim().min(1).max(80), extensionVersion: z.string().max(80).optional(), instance: z.string().uuid().optional() });
const replySchema = z.object({ id: z.string().uuid(), ok: z.boolean(), result: z.unknown().optional(), error: z.string().max(4000).optional() });
const maxMessageBytes = 13 * 1024 * 1024;
const maxConnections = 8;

export interface BrowserRelayOptions {
  /** 一次操作最多等多久。扩展自己的等待都比它短，超过说明扩展没有回答。 */
  timeoutMs?: number;
  /** 扩展刚断开或 Biny 刚启动时，等它重新连上多久。 */
  returnMs?: number;
  /** 端口或凭据变化后写给扩展。返回后扩展就能自己连上。 */
  onCredentials?(credentials: { port: number; token: string } | undefined): Promise<void>;
}

/**
 * 本机上连接 Biny 和用户浏览器扩展的服务。扩展用 WebSocket 连进来，工具和命令行用 HTTP 发操作。
 * 连接和等待的做法参考 Alma（https://github.com/yetone/alma，MIT）的 server-go/internal/chromerelay。
 */
export class BrowserRelay {
  private activity?: (target: { browserId: string; tabId: number; sessionId?: string; browserName: string }) => void;
  attachActivity(listener: typeof this.activity): void { this.activity = listener; }
  /** 扩展目录里的版本。连接时告诉扩展，版本不同的会重新加载自己。没有装过扩展时为空。 */
  extensionVersion?: string;
  private token = randomBytes(32).toString("hex");
  private port = 0;
  private seen = false;
  private off = false;
  /** 最近一次断开或启动的时间，用来判断扩展是不是很快会回来。 */
  private leftAt = 0;
  private readonly connections = new Map<WebSocket, Connection>();
  private readonly chosen = new Map<string, string>();
  private readonly arrivals = new Set<() => void>();
  private readonly server = createServer((request, response) => { void this.handleHttp(request, response); });
  private readonly sockets = new WebSocketServer({ noServer: true, maxPayload: maxMessageBytes });
  private saving: Promise<void> = Promise.resolve();
  private heartbeat?: ReturnType<typeof setInterval>;
  private readonly timeoutMs: number;
  private readonly returnMs: number;

  constructor(private readonly file: string, private readonly options: BrowserRelayOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 150_000;
    this.returnMs = options.returnMs ?? 16_000;
    this.server.on("upgrade", (request, socket, head) => {
      const refuse = (status: string): void => { socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`); };
      let url: URL;
      try { url = new URL(request.url ?? "/", "http://127.0.0.1"); } catch { refuse("403 Forbidden"); return; }
      const origin = request.headers.origin ?? "";
      if (url.pathname !== "/relay" || !/^chrome-extension:\/\/[a-p]{32}$/.test(origin) || !this.authenticated(url.searchParams.get("token") ?? "")) { refuse("403 Forbidden"); return; }
      // 重连的浏览器会替换自己的旧连接，多留一个位置给它。
      if (this.connections.size > maxConnections) { refuse("429 Too Many Requests"); return; }
      this.sockets.handleUpgrade(request, socket, head, (ws) => this.attach(ws));
    });
  }

  async start(): Promise<void> {
    if (this.server.listening) return;
    let preferredPort = 0;
    try {
      const saved = relayCredentialsSchema.parse(JSON.parse(await readFile(this.file, "utf8")));
      this.token = saved.token; preferredPort = saved.port; this.seen = saved.seen ?? false; this.off = saved.off ?? false;
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("浏览器连接配置损坏，请检查私有连接文件。"); }
    try { await this.listen(preferredPort); }
    catch (error) {
      // 上次的端口被别的程序占用时换一个，扩展会从目录里读到新端口。
      if (preferredPort === 0 || (error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
      await this.listen(0);
    }
    const address = this.server.address();
    if (!address || typeof address === "string") throw new Error("浏览器连接地址不可用。");
    this.port = address.port;
    this.leftAt = Date.now();
    try { await this.save(); }
    catch (error) { await this.close(); throw error; }
    this.heartbeat = setInterval(() => {
      for (const connection of this.connections.values()) {
        if (!connection.alive) { connection.socket.terminate(); continue; }
        connection.alive = false;
        connection.socket.ping();
        if (connection.id) connection.socket.send(JSON.stringify({ type: "heartbeat" }));
      }
    }, 20_000);
    this.heartbeat.unref();
  }

  status(): RelayStatus {
    const browsers = this.ready().map((item) => ({ browserId: item.id, browserName: item.name }));
    return { running: this.server.listening, connected: browsers.length > 0, browsers, state: this.state() };
  }

  pairingUrl(): string { return `ws://127.0.0.1:${this.port}/relay?token=${this.token}`; }

  /** 允许扩展连接，并把端口和凭据写给它。renew 时换一套新凭据，旧的立即失效。 */
  async connect(renew = false): Promise<void> {
    if (renew) this.revoke();
    this.off = false;
    await this.save();
  }

  /** 断开全部浏览器，直到再次 connect。 */
  async disconnect(): Promise<void> {
    this.revoke();
    this.off = true;
    await this.save();
  }

  async close(): Promise<void> {
    clearInterval(this.heartbeat); this.heartbeat = undefined;
    for (const connection of this.connections.values()) this.drop(connection, "浏览器服务已关闭");
    for (const socket of this.sockets.clients) socket.terminate();
    for (const arrived of [...this.arrivals]) arrived();
    this.server.closeAllConnections();
    if (this.server.listening) await new Promise<void>((resolve) => this.server.close(() => resolve()));
    await new Promise<void>((resolve) => this.sockets.close(() => resolve()));
  }

  async request(method: RelayMethod, input: unknown, signal?: AbortSignal, sessionId?: string): Promise<unknown> {
    const args = relaySchemas[method].parse(input) as Record<string, unknown> & { browserId?: string; tabId?: number };
    signal?.throwIfAborted();
    if (method === "status") return this.status();
    await this.awaitReturn(signal);
    if (method === "tabs") return { browsers: await Promise.all((args.browserId ? [this.pick(args.browserId, undefined, sessionId)] : this.connected()).map(async (connection) => ({
      browserId: connection.id, browserName: connection.name,
      tabs: z.array(z.unknown()).max(1000).parse(await this.send(connection, "tabs.list", { session: sessionId }, false, signal))
        // 地址里带账号密码的标签不列出来。
        .flatMap((tab) => { const parsed = relayTabSchema.safeParse(tab); return parsed.success ? [parsed.data] : []; })
    }))) };
    const connection = this.pick(args.browserId, args.tabId, sessionId);
    const mutation = isRelayMutation(method);
    const raw = await this.send(connection, "agent.call", { session: sessionId ?? "default", ...agentCall(method, args) }, mutation, signal);
    const parsed = relayAnswerSchema.safeParse(raw);
    if (!parsed.success) throw new BrowserRelayError(mutation ? "unknown" : "invalid", mutation
      ? "浏览器操作已派发，但返回结果无效；请检查页面，不会自动重试。" : "浏览器扩展返回了无效结果。");
    const answer = parsed.data;
    this.chosen.set(sessionId ?? "", connection.id);
    if (!answer.ok) throw new BrowserRelayError(mutation && answer.code === "OUTCOME_UNKNOWN" ? "unknown" : "invalid", answer.text);
    if (mutation && method !== "close" && answer.tabId !== undefined) {
      try { this.activity?.({ browserId: connection.id, browserName: connection.name, tabId: answer.tabId, sessionId }); }
      catch (error) { console.error("Browser preview notification failed after completed action", error instanceof Error ? error.name : "Error"); }
    }
    if (method === "screenshot" || method === "download") return { ...relayBinarySchema.parse(answer), url: answer.url, title: answer.title };
    return { browserId: connection.id, browserName: connection.name, ...(answer.tabId === undefined ? {} : { tabId: answer.tabId }), text: answer.text };
  }

  /** 给用户看的预览画面。只拍 Agent 正在操作的标签，不会因此占用它。 */
  async glance(browserId: string, tabId: number): Promise<z.infer<typeof relayBinarySchema>> {
    return relayBinarySchema.parse(await this.send(this.pick(browserId, tabId), "tab.glance", { tabId }, false));
  }

  private ready(): Connection[] {
    return [...this.connections.values()].filter((item) => item.ready && item.socket.readyState === WebSocket.OPEN).sort((a, b) => b.since - a.since);
  }

  private state(): RelayState {
    if (this.ready().length) return "ready";
    if (this.off) return "off";
    if ([...this.connections.values()].some((item) => item.id && !item.ready)) return "outdated";
    return this.seen ? "away" : "not_installed";
  }

  private connected(): Connection[] {
    const ready = this.ready();
    if (ready.length) return ready;
    const message: Record<Exclude<RelayState, "ready">, string> = {
      not_installed: "EXTENSION_NOT_INSTALLED: 浏览器扩展还没有安装。请用户在 Biny 的设置 → 浏览器里安装；连接前无法得知打开了哪些标签。",
      away: "EXTENSION_AWAY: 浏览器扩展装过，但现在没有连接。请用户打开那个浏览器，并确认 Biny Browser 扩展已启用；连接前无法得知打开了哪些标签。",
      outdated: "EXTENSION_OUTDATED: 浏览器里运行的是旧版扩展。请用户在 chrome://extensions 重新加载 Biny Browser。",
      off: "浏览器连接已被用户断开。请用户在 Biny 的设置 → 浏览器里重新连接。"
    };
    throw new BrowserRelayError("unavailable", message[this.state() as Exclude<RelayState, "ready">]);
  }

  private pick(browserId: string | undefined, tabId: number | undefined, sessionId?: string): Connection {
    const ready = this.connected();
    const id = browserId ?? this.chosen.get(sessionId ?? "");
    const found = ready.find((item) => item.id === id);
    if (found) return found;
    if (browserId) throw new BrowserRelayError("invalid", "这个浏览器没有连接，请重新列出标签后再操作。");
    // 不同浏览器的标签编号会重复，不能猜。
    if (tabId !== undefined && ready.length > 1) throw new BrowserRelayError("invalid", "连接了多个浏览器，请用 browserId 指明标签在哪一个里。");
    return ready[0]!;
  }

  /** Biny 刚启动或扩展刚断开时，扩展通常几秒内就会连回来，等一等再说没有连接。 */
  private async awaitReturn(signal?: AbortSignal): Promise<void> {
    if (this.ready().length || this.off || !this.seen || Date.now() - this.leftAt > 45_000) return;
    await new Promise<void>((resolve) => {
      const done = (): void => { clearTimeout(timer); this.arrivals.delete(done); signal?.removeEventListener("abort", done); resolve(); };
      const timer = setTimeout(done, this.returnMs);
      this.arrivals.add(done);
      signal?.addEventListener("abort", done, { once: true });
    });
    signal?.throwIfAborted();
  }

  private async send(connection: Connection, method: string, params: unknown, mutation: boolean, signal?: AbortSignal): Promise<unknown> {
    signal?.throwIfAborted();
    const id = randomUUID();
    return await new Promise<unknown>((resolve, reject) => {
      const finish = (settle: () => void): void => {
        if (!connection.pending.delete(id)) return;
        clearTimeout(timer); signal?.removeEventListener("abort", abort);
        settle();
      };
      const lost = (why: string): BrowserRelayError => new BrowserRelayError(mutation ? "unknown" : "unavailable", mutation
        ? `${why}，结果未确认；请检查页面，不会自动重试。` : `${why}。`);
      // 停下的只是这一次操作，同一个浏览器里别的会话不受影响。
      const abort = (): void => {
        if (connection.socket.readyState === WebSocket.OPEN) connection.socket.send(JSON.stringify({ type: "cancel", id }));
        finish(() => reject(lost("浏览器操作已取消")));
      };
      const timer = setTimeout(() => { abort(); this.probe(connection); }, this.timeoutMs);
      connection.pending.set(id, { mutation, resolve: (value) => finish(() => resolve(value)), reject: (error) => finish(() => reject(error)) });
      signal?.addEventListener("abort", abort, { once: true });
      connection.socket.send(JSON.stringify({ id, method, params }), (error) => { if (error) finish(() => reject(lost("浏览器连接中断"))); });
    });
  }

  /** 扩展没有按时回答时看它还在不在，不在就断开，让它重新连接。 */
  private probe(connection: Connection): void {
    connection.alive = false;
    if (connection.socket.readyState === WebSocket.OPEN) connection.socket.ping();
    setTimeout(() => { if (!connection.alive) connection.socket.terminate(); }, 5000).unref();
  }

  private drop(connection: Connection, why: string): void {
    this.connections.delete(connection.socket);
    if (connection.ready) this.leftAt = Date.now();
    for (const pending of [...connection.pending.values()]) pending.reject(new BrowserRelayError(pending.mutation ? "unknown" : "unavailable", pending.mutation
      ? `${why}，已派发操作的结果未确认；请检查页面，不会自动重试。` : `${why}，请稍后重试。`));
    connection.socket.terminate();
  }

  private revoke(): void {
    this.token = randomBytes(32).toString("hex");
    for (const connection of [...this.connections.values()]) this.drop(connection, "浏览器连接已撤销");
  }

  private attach(socket: WebSocket): void {
    const connection: Connection = { socket, id: "", name: "", ready: false, alive: true, since: Date.now(), pending: new Map() };
    this.connections.set(socket, connection);
    const handshake = setTimeout(() => { if (!connection.id) socket.terminate(); }, 5000);
    socket.on("pong", () => { connection.alive = true; });
    socket.on("error", () => socket.terminate());
    socket.on("close", () => { clearTimeout(handshake); this.drop(connection, "浏览器扩展已断开"); });
    socket.on("message", (raw) => {
      connection.alive = true;
      try {
        const message: unknown = JSON.parse(raw.toString());
        if (connection.id) {
          const reply = replySchema.parse(message);
          const pending = connection.pending.get(reply.id);
          if (reply.ok) pending?.resolve(reply.result);
          else pending?.reject(new BrowserRelayError("invalid", reply.error ?? "浏览器操作失败。"));
          return;
        }
        const hello = helloSchema.parse(message);
        clearTimeout(handshake);
        connection.name = hello.browserName;
        // 旧版扩展也要回答，它看到新版本号会重新加载自己；重新加载前不派操作给它。
        connection.ready = hello.version === relayProtocolVersion && hello.instance !== undefined;
        connection.id = connection.ready ? hello.instance! : randomUUID();
        for (const other of [...this.connections.values()]) if (other !== connection && other.id === connection.id) this.drop(other, "浏览器扩展已重新连接");
        socket.send(JSON.stringify({ type: "ready", extensionVersion: this.extensionVersion }));
        if (!connection.ready) return;
        if (!this.seen) { this.seen = true; void this.save().catch((error: unknown) => console.warn("[BrowserRelay]", error instanceof Error ? error.name : "Error")); }
        for (const arrived of [...this.arrivals]) arrived();
      } catch { socket.terminate(); }
    });
  }

  private authenticated(value: string): boolean {
    const candidate = Buffer.from(value); const expected = Buffer.from(this.token);
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  }

  private async listen(port: number): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(port, "127.0.0.1", () => { this.server.off("error", reject); resolve(); });
    });
  }

  private save(): Promise<void> {
    const saving = this.saving.then(() => this.write());
    this.saving = saving.catch(() => undefined);
    return saving;
  }

  private async write(): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
    // 工具和命令行随时会读这个文件，写好再换上去，不让它们读到一半。
    const draft = `${this.file}.tmp`;
    await writeFile(draft, JSON.stringify({ port: this.port, token: this.token, seen: this.seen, off: this.off }), { mode: 0o600 });
    await chmod(draft, 0o600);
    await rename(draft, this.file);
    await this.options.onCredentials?.(this.off ? undefined : { port: this.port, token: this.token });
  }

  private async handleHttp(request: IncomingMessage, response: ServerResponse): Promise<void> {
    // 网页发来的请求都带 Origin，一律拒绝。
    if (request.method !== "POST" || request.url !== "/command" || request.headers.origin || !this.authenticated((request.headers.authorization ?? "").replace(/^Bearer /, ""))) {
      response.writeHead(403).end(); return;
    }
    const controller = new AbortController();
    const abort = (): void => { if (!response.writableEnded) controller.abort(); };
    response.once("close", abort);
    try {
      const chunks: Buffer[] = []; let length = 0;
      for await (const chunk of request) { length += chunk.length; if (length > maxMessageBytes) throw new Error("请求过大。"); chunks.push(chunk); }
      const command = z.object({ method: z.enum(Object.keys(relaySchemas) as [RelayMethod, ...RelayMethod[]]), args: z.unknown(), sessionId: z.string().min(1).max(240).optional() }).strict().parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      const result = await this.request(command.method, command.args, controller.signal, command.sessionId);
      response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify({ ok: true, result }));
    } catch (error) {
      if (!response.destroyed) response.writeHead(400, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify({ ok: false, code: error instanceof BrowserRelayError ? error.code : "invalid", error: error instanceof BrowserRelayError ? error.message : "浏览器请求或响应格式无效。" }));
    } finally { response.off("close", abort); }
  }
}

/** 把 Biny 的操作换成扩展里的动作。 */
function agentCall(method: Exclude<RelayMethod, "status" | "tabs">, input: Record<string, unknown> & { tabId?: number }): { tool: string; args: Record<string, unknown> } {
  const { browserId: _browserId, tabId, ...rest } = input;
  const args = { ...rest, tab: tabId };
  switch (method) {
    case "open": return { tool: "tabs", args: { action: "new", url: rest.url, front: rest.show } };
    case "select": return { tool: "tabs", args: { action: "select", tab: tabId } };
    case "close": return { tool: "tabs", args: { action: "close", tab: tabId } };
    case "read": return { tool: rest.mode === "text" ? "text" : "snapshot", args: { tab: tabId, ref: rest.ref, interactive: rest.interactive, maxChars: rest.maxCharacters ?? 40_000 } };
    case "evaluate": return { tool: "evaluate", args: { tab: tabId, ref: rest.ref, script: rest.code } };
    case "back": case "forward": case "reload": return { tool: "navigate", args: { tab: tabId, go: method } };
    case "fill": return { tool: "type", args: { tab: tabId, ref: rest.ref, text: rest.value, clear: rest.append !== true, submit: rest.submit } };
    case "choose": return { tool: "select", args };
    case "wait": return { tool: "wait", args: { ...args, timeout: rest.timeoutSeconds } };
    case "dialog": return { tool: "dialog", args: { tab: tabId, accept: rest.accept, promptText: rest.text } };
    default: return { tool: method, args };
  }
}
