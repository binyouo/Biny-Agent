import { execFileSync } from "node:child_process";
import { Agent, fetch as undiciFetch, ProxyAgent, type Dispatcher } from "undici";

const nativeFetch = globalThis.fetch;
const browserFetchMetadataHeaders = new Set(["sec-fetch-mode", "sec-fetch-site", "sec-fetch-dest", "sec-fetch-user"]);
const macSystemProxyCacheTtlMs = 5_000;

let sharedProxyAwareFetch: typeof globalThis.fetch | undefined;
let sharedNonBrowserFetch: typeof globalThis.fetch | undefined;
let cachedMacSystemProxy: { output: string | undefined; expiresAt: number } | undefined;

export function getSharedProxyAwareFetch(): typeof globalThis.fetch {
  sharedProxyAwareFetch ??= createProxyAwareFetch();
  return sharedProxyAwareFetch;
}

export function getSharedNonBrowserFetch(): typeof globalThis.fetch {
  sharedNonBrowserFetch ??= createProxyAwareFetch({ omitBrowserFetchMetadata: true });
  return sharedNonBrowserFetch;
}

export interface ProxyFetchOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  systemProxyOutput?: string;
  baseFetch?: typeof globalThis.fetch;
  proxyFetch?: typeof globalThis.fetch;
  omitBrowserFetchMetadata?: boolean;
}

export interface ProxySettings {
  httpProxy?: string;
  httpsProxy?: string;
  allProxy?: string;
  noProxy: string[];
}

export function createProxyAwareFetch(options: ProxyFetchOptions = {}): typeof globalThis.fetch {
  const omitBrowserFetchMetadata = options.omitBrowserFetchMetadata === true;
  const baseFetch = options.baseFetch ?? globalThis.fetch;
  const followsGlobalFetch = options.baseFetch === undefined;
  if (!followsGlobalFetch && baseFetch !== nativeFetch && options.env === undefined && options.systemProxyOutput === undefined && !omitBrowserFetchMetadata) return baseFetch;
  const resolveLazily = options.env === undefined && options.systemProxyOutput === undefined && options.platform === undefined;
  let settingsResolved = !resolveLazily;
  let settings = resolveLazily ? undefined : resolveProxySettings(options);
  if (settingsResolved && !settings && !omitBrowserFetchMetadata) {
    return followsGlobalFetch
      ? async (input, init) => await globalThis.fetch(input, init)
      : baseFetch;
  }

  const agents = new Map<string, Dispatcher>();
  let directAgent: Dispatcher | undefined;
  const proxyFetch = options.proxyFetch ?? (undiciFetch as unknown as typeof globalThis.fetch);
  return async (input, init) => {
    const activeBaseFetch = followsGlobalFetch ? globalThis.fetch : baseFetch;
    if (followsGlobalFetch && activeBaseFetch !== nativeFetch) return await activeBaseFetch(input, init);
    if (!settingsResolved) {
      settings = resolveProxySettings(options);
      settingsResolved = true;
    }
    const url = requestUrl(input);
    const proxy = url && settings ? proxyForUrl(url, settings) : undefined;
    const dispatcher = requestDispatcher(init);
    if (dispatcher !== undefined) return await activeBaseFetch(input, init);

    if (proxy) {
      let agent = agents.get(proxy);
      if (!agent) {
        try {
          const baseAgent = new ProxyAgent(proxy);
          agent = omitBrowserFetchMetadata ? baseAgent.compose(stripBrowserFetchMetadata) : baseAgent;
        } catch (error) {
          throw new Error("无法初始化配置的 HTTP 代理。", { cause: error });
        }
        agents.set(proxy, agent);
      }

      return await proxyFetch(input, {
        ...init,
        dispatcher: agent
      } as RequestInit & { dispatcher: Dispatcher }) as Response;
    }

    if (!omitBrowserFetchMetadata || activeBaseFetch !== nativeFetch || !isUndiciCompatibleInput(input)) {
      return await activeBaseFetch(input, init);
    }

    directAgent ??= new Agent().compose(stripBrowserFetchMetadata);
    return await proxyFetch(input, {
      ...init,
      dispatcher: directAgent
    } as RequestInit & { dispatcher: Dispatcher }) as Response;
  };
}

export function resolveProxySettings(options: ProxyFetchOptions = {}): ProxySettings | undefined {
  const env = options.env ?? process.env;
  const environment = parseEnvironmentProxy(env);
  if (environment) return environment;
  if ((options.platform ?? process.platform) !== "darwin") return undefined;
  const output = options.systemProxyOutput ?? readMacSystemProxy();
  return output ? parseMacSystemProxy(output) : undefined;
}

export function parseMacSystemProxy(output: string): ProxySettings | undefined {
  const values = new Map<string, string>();
  const noProxy: string[] = [];
  let readingExceptions = false;
  for (const line of output.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("ExceptionsList :")) {
      readingExceptions = true;
      continue;
    }
    if (readingExceptions) {
      const exception = /^\d+\s*:\s*(.+)$/u.exec(trimmed)?.[1]?.trim();
      if (exception) {
        noProxy.push(exception);
        continue;
      }
      if (trimmed === "}") readingExceptions = false;
    }
    const entry = /^([A-Za-z]+)\s*:\s*(.+)$/u.exec(trimmed);
    if (entry?.[1] && entry[2]) values.set(entry[1], entry[2].trim());
  }

  const httpProxy = proxyFromScutil(values, "HTTP");
  const httpsProxy = proxyFromScutil(values, "HTTPS");
  const socksProxy = proxyFromScutil(values, "SOCKS");
  if (!httpProxy && !httpsProxy && !socksProxy) return undefined;
  return { httpProxy, httpsProxy, noProxy };
}

function parseEnvironmentProxy(env: NodeJS.ProcessEnv): ProxySettings | undefined {
  const httpProxy = firstEnvironmentValue(env, ["HTTP_PROXY", "http_proxy"]);
  const httpsProxy = firstEnvironmentValue(env, ["HTTPS_PROXY", "https_proxy"]);
  const allProxy = firstEnvironmentValue(env, ["ALL_PROXY", "all_proxy"]);
  if (!httpProxy && !httpsProxy && !allProxy) return undefined;
  return {
    httpProxy: supportedProxyUrl(httpProxy),
    httpsProxy: supportedProxyUrl(httpsProxy),
    allProxy: supportedProxyUrl(allProxy),
    noProxy: splitNoProxy(firstEnvironmentValue(env, ["NO_PROXY", "no_proxy"]))
  };
}

function firstEnvironmentValue(env: NodeJS.ProcessEnv, names: string[]): string | undefined {
  for (const name of names) {
    const value = env[name]?.trim();
    if (value) return value;
  }
  return undefined;
}

function proxyFromScutil(values: Map<string, string>, prefix: "HTTP" | "HTTPS" | "SOCKS"): string | undefined {
  if (values.get(`${prefix}Enable`) !== "1") return undefined;
  const host = values.get(`${prefix}Proxy`);
  const port = Number(values.get(`${prefix}Port`));
  if (!host || !Number.isInteger(port) || port < 1 || port > 65_535) return undefined;
  const normalizedHost = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  return `http://${normalizedHost}:${String(port)}`;
}

function supportedProxyUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value.includes("://") ? value : `http://${value}`);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

function splitNoProxy(value: string | undefined): string[] {
  return value?.split(",").map((item) => item.trim()).filter(Boolean) ?? [];
}

export function proxyForUrl(url: URL, settings: ProxySettings): string | undefined {
  if (matchesNoProxy(url, settings.noProxy)) return undefined;
  if (url.protocol === "https:") return settings.httpsProxy ?? settings.httpProxy ?? settings.allProxy;
  if (url.protocol === "http:") return settings.httpProxy ?? settings.httpsProxy ?? settings.allProxy;
  return undefined;
}

function matchesNoProxy(url: URL, entries: readonly string[]): boolean {
  const hostname = url.hostname.toLowerCase().replace(/\.$/u, "");
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  return entries.some((rawEntry) => {
    const entry = rawEntry.toLowerCase().trim();
    if (!entry) return false;
    if (entry === "*") return true;
    if (entry === "<local>") return !hostname.includes(".");
    const separator = entry.lastIndexOf(":");
    const hasPort = separator > -1 && !entry.endsWith("]") && /^\d+$/u.test(entry.slice(separator + 1));
    const hostPattern = hasPort ? entry.slice(0, separator) : entry;
    if (hasPort && entry.slice(separator + 1) !== port) return false;
    const normalizedPattern = hostPattern.replace(/^\*\./u, ".");
    if (normalizedPattern.includes("*")) return matchesWildcard(hostname, hostPattern);
    return normalizedPattern.startsWith(".")
      ? hostname.endsWith(normalizedPattern) || hostname === normalizedPattern.slice(1)
      : hostname === normalizedPattern;
  });
}

/**
 * `*` 匹配任意长度的字符，整个写法要匹配整个主机名，所以 `*jd.com` 也会匹配 `notjd.com`。
 * 这与 macOS 系统接口和 curl 不同：它们不会让 `*jd.com` 匹配 `www.jd.com`。
 * 每次请求都会同步执行，因此逐段查找，不用会随星号数量急剧变慢的正则。
 */
function matchesWildcard(hostname: string, pattern: string): boolean {
  const segments = pattern.split("*");
  const prefix = segments.shift()!;
  const suffix = segments.pop()!;
  const end = hostname.length - suffix.length;
  if (end < prefix.length || !hostname.startsWith(prefix) || !hostname.endsWith(suffix)) return false;
  let position = prefix.length;
  for (const segment of segments) {
    const found = hostname.indexOf(segment, position);
    if (found < 0 || found + segment.length > end) return false;
    position = found + segment.length;
  }
  return true;
}

function requestUrl(input: RequestInfo | URL): URL | undefined {
  try {
    if (input instanceof URL) return input;
    if (typeof input === "string") return new URL(input);
    return new URL(input.url);
  } catch {
    return undefined;
  }
}

function requestDispatcher(init: RequestInit | undefined): Dispatcher | undefined {
  const dispatcher = (init as (RequestInit & { dispatcher?: unknown }) | undefined)?.dispatcher;
  return dispatcher && typeof dispatcher === "object" ? dispatcher as Dispatcher : undefined;
}

function isUndiciCompatibleInput(input: RequestInfo | URL): boolean {
  return typeof input === "string" || input instanceof URL;
}

const stripBrowserFetchMetadata: Dispatcher.DispatcherComposeInterceptor = (dispatch) => {
  return (options, handler) => {
    const headers = stripBrowserFetchMetadataHeaders(options.headers);
    return dispatch(headers === options.headers ? options : { ...options, headers }, handler);
  };
};

function stripBrowserFetchMetadataHeaders(
  headers: Dispatcher.DispatchOptions["headers"]
): Dispatcher.DispatchOptions["headers"] {
  if (!headers) return headers;
  if (Array.isArray(headers)) {
    const filtered: string[] = [];
    for (let index = 0; index + 1 < headers.length; index += 2) {
      const name = headers[index]!;
      if (browserFetchMetadataHeaders.has(String(name).toLowerCase())) continue;
      filtered.push(name, headers[index + 1]!);
    }
    return filtered;
  }
  if (Symbol.iterator in headers) {
    const filtered: Array<[string, string | string[] | undefined]> = [];
    for (const [name, value] of headers) {
      if (browserFetchMetadataHeaders.has(name.toLowerCase())) continue;
      filtered.push([name, value]);
    }
    return filtered;
  }
  const filtered: Record<string, string | string[] | undefined> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (browserFetchMetadataHeaders.has(name.toLowerCase())) continue;
    filtered[name] = value;
  }
  return filtered;
}

function readMacSystemProxy(): string | undefined {
  const now = Date.now();
  if (cachedMacSystemProxy && now < cachedMacSystemProxy.expiresAt) {
    return cachedMacSystemProxy.output;
  }
  let output: string | undefined;
  try {
    output = execFileSync("scutil", ["--proxy"], {
      encoding: "utf8",
      timeout: 1_000,
      maxBuffer: 64 * 1024,
      stdio: ["ignore", "pipe", "ignore"]
    });
  } catch {
    output = undefined;
  }
  cachedMacSystemProxy = { output, expiresAt: now + macSystemProxyCacheTtlMs };
  return output;
}
