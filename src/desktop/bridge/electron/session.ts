import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { ProxyAgent, fetch as undiciFetch } from "undici";
import { getSharedProxyAwareFetch } from "../../../network/proxyFetch.js";
import { fixedUpstream, systemUpstream, WebProxy, type WebProxyRule } from "../webProxy.js";
import { app } from "./app.js";
import { native } from "./native.js";

interface NativeCookie { name: string; value: string; domain: string; path: string; secure: boolean; httpOnly: boolean; sameSite: string; expires?: number }
interface CookieDetails { url: string; name?: string; value?: string; domain?: string; path?: string; secure?: boolean; httpOnly?: boolean; sameSite?: string; expirationDate?: number }

const sameSiteNames: Readonly<Record<string, string>> = { lax: "Lax", strict: "Strict", no_restriction: "None" };

const proxy: { server?: Promise<WebProxy> } = {};
async function proxyServer(): Promise<WebProxy> {
  return await (proxy.server ??= (async () => {
    const server = new WebProxy(native.start.proxy);
    const endpoint = await server.open();
    await native.call("system.proxy", endpoint);
    native.start.proxy = endpoint;
    return server;
  })());
}

class Cookies extends EventEmitter {
  constructor(private readonly owner: Session) { super(); }

  private async list(): Promise<NativeCookie[]> {
    return await native.call<NativeCookie[]>("session.cookies", { session: await this.owner.reference() });
  }

  async get(filter: { url?: string }): Promise<Array<Record<string, unknown>>> {
    const { url } = filter;
    return (await this.list()).filter((cookie) => !url || matches(cookie, new URL(url))).map((cookie) => ({
      name: cookie.name, value: cookie.value, domain: cookie.domain, hostOnly: !cookie.domain.startsWith("."), path: cookie.path, secure: cookie.secure, httpOnly: cookie.httpOnly,
      session: cookie.expires === undefined, expirationDate: cookie.expires,
      sameSite: cookie.sameSite.toLowerCase() === "none" ? "no_restriction" : cookie.sameSite.toLowerCase() || "unspecified"
    }));
  }

  async set(details: CookieDetails): Promise<void> {
    const url = new URL(details.url);
    await native.call("session.setCookie", { session: await this.owner.reference(), cookie: {
      name: details.name ?? "", value: details.value ?? "", domain: details.domain ?? url.hostname, path: details.path ?? "/", secure: details.secure ?? false,
      httpOnly: details.httpOnly ?? false, sameSite: sameSiteNames[details.sameSite ?? ""] ?? "", expires: details.expirationDate
    } });
    this.emit("changed");
  }

  async remove(url: string, name: string): Promise<void> {
    const session = await this.owner.reference();
    for (const cookie of await this.list()) if (cookie.name === name && matches(cookie, new URL(url))) await native.call("session.deleteCookie", { session, cookie });
    this.emit("changed");
  }

  async flushStore(): Promise<void> { /* 系统自己落盘 */ }
}

/** Cookie 会不会随着发往这个地址的请求一起发送。 */
function matches(cookie: NativeCookie, url: URL): boolean {
  const domain = cookie.domain.replace(/^\./u, "").toLowerCase();
  const host = url.hostname.toLowerCase();
  if (host !== domain && !(cookie.domain.startsWith(".") && host.endsWith(`.${domain}`))) return false;
  if (cookie.secure && url.protocol !== "https:") return false;
  return url.pathname === cookie.path || url.pathname.startsWith(cookie.path.endsWith("/") ? cookie.path : `${cookie.path}/`);
}

type PermissionHandler = (contents: unknown, permission: string, callback: (granted: boolean) => void, details: Record<string, unknown>) => void;

export class Session extends EventEmitter {
  readonly cookies = new Cookies(this);
  /** 网页申请权限时的处理。没有设置时一律拒绝。 */
  permission: PermissionHandler | undefined;
  private readonly key = randomUUID();
  private proxied: Promise<void> | undefined;
  private guarded = false;
  /** 这个分区单独设置的上游代理，隔离读取时沿用。 */
  upstream: WebProxyRule["upstream"] = systemUpstream;

  constructor(readonly partition: string) { super(); }

  /** 界面据此找到同一份网页数据。 */
  async reference(): Promise<Record<string, unknown>> {
    const name = this.partition.startsWith("persist:") ? this.partition.slice("persist:".length) : "";
    if (!this.proxied) return { name, key: this.key };
    await this.proxied;
    const { port, password } = native.start.proxy!;
    return { name, key: this.key, proxy: `http://127.0.0.1:${String(port)}`, username: this.user, password, guarded: this.guarded };
  }

  // 同一个分区在后台重启后仍用原来的名字，网页引擎不能更换代理的登录信息。
  private get user(): string { return this.partition.replace(/[^\w-]/gu, "-"); }

  async route(rule: WebProxyRule): Promise<void> {
    this.guarded = rule.check !== undefined;
    await (this.proxied = (async () => { (await proxyServer()).set(this.user, rule); })());
  }

  async setProxy(config: { mode?: string; proxyRules?: string; proxyBypassRules?: string }): Promise<void> {
    this.upstream = config.mode === "direct" ? () => undefined : config.mode === "fixed_servers" ? fixedUpstream(config.proxyRules ?? "", config.proxyBypassRules) : systemUpstream;
    await this.route({ upstream: this.upstream });
  }

  async clearStorageData(): Promise<void> {
    await native.call("session.clear", { session: await this.reference() });
    this.cookies.emit("changed");
  }

  // 清除网站数据时缓存和登录信息已经一起清掉。
  async clearCache(): Promise<void> { /* 见上 */ }
  async clearAuthCache(): Promise<void> { /* 见上 */ }
  async closeAllConnections(): Promise<void> { /* 更换代理规则时已断开 */ }

  setPermissionRequestHandler(handler: PermissionHandler | null): void { this.permission = handler ?? undefined; }
  setPermissionCheckHandler(): void { /* 系统只在网页申请时询问 */ }

  /** 带上这个分区的登录状态下载。每次跳转都重新挑选 Cookie，不会把登录信息发给别的网站。 */
  async fetch(input: string, init: { signal?: AbortSignal } = {}): Promise<Response> {
    const reference = await this.reference();
    const dispatcher = typeof reference.proxy === "string"
      ? new ProxyAgent({ uri: reference.proxy, token: `Basic ${Buffer.from(`${String(reference.username)}:${String(reference.password)}`).toString("base64")}` }) : undefined;
    let url = new URL(input);
    for (let redirects = 0; redirects <= 20; redirects++) {
      if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("只能下载 http 和 https 地址。");
      const cookies = (await this.cookies.get({ url: url.href })).map(({ name, value }) => `${String(name)}=${String(value)}`).join("; ");
      const options = { redirect: "manual" as const, signal: init.signal, headers: { "user-agent": userAgent, ...cookies && { cookie: cookies } } };
      const response = dispatcher ? await undiciFetch(url, { ...options, dispatcher }) as unknown as Response : await getSharedProxyAwareFetch()(url, options);
      const location = response.status >= 300 && response.status < 400 ? response.headers.get("location") : null;
      if (!location) return response;
      await response.body?.cancel();
      url = new URL(location, url);
    }
    throw new Error("跳转次数过多。");
  }
}

const userAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15";

const partitions = new Map<string, Session>();
export const session = {
  defaultSession: new Session("biny-default"),
  fromPartition(partition: string): Session {
    let found = partitions.get(partition);
    if (!found) {
      partitions.set(partition, found = new Session(partition));
      app.emit("session-created", found);
    }
    return found;
  }
};

/**
 * 为一次网页读取准备单独的分区：带着原分区的登录状态，每个请求先经过 check。
 * 系统网页引擎不能逐个拦截请求，只有让整个分区走本机代理，才能挡住网页访问内网。
 */
export async function isolatePartition(partition: string, check: (url: URL) => Promise<void>): Promise<IsolatedPartition> {
  const source = session.fromPartition(partition);
  const name = `biny-read-${randomUUID()}`;
  const isolated = session.fromPartition(name);
  await isolated.route({ check, upstream: source.upstream });
  const [from, to] = await Promise.all([source.reference(), isolated.reference()]);
  const known = new Set<string>();
  for (const cookie of await native.call<NativeCookie[]>("session.cookies", { session: from })) {
    known.add(JSON.stringify(cookie));
    await native.call("session.setCookie", { session: to, cookie }).catch(() => undefined);
  }
  // 读取时网站更新的登录状态，以及用户在这个网页里通过的人机验证，都带回原分区。
  const collect = async (): Promise<void> => {
    let changed = false;
    for (const cookie of await native.call<NativeCookie[]>("session.cookies", { session: to })) {
      const key = JSON.stringify(cookie);
      if (known.has(key)) continue;
      known.add(key);
      changed = true;
      await native.call("session.setCookie", { session: from, cookie }).catch(() => undefined);
    }
    if (changed) source.cookies.emit("changed");
  };
  isolated.cookies.on("changed", () => { void collect().catch(() => undefined); });
  return {
    partition: name, collect,
    async dispose() {
      partitions.delete(name);
      (await proxyServer()).delete(name);
      native.post("session.forget", { session: to });
    }
  };
}

export interface IsolatedPartition {
  partition: string;
  /** 把新的登录状态带回原分区。要在关闭网页之前调用，之后数据就没有了。 */
  collect(): Promise<void>;
  /** 网页都关闭后调用。 */
  dispose(): Promise<void>;
}
