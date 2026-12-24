import { randomBytes } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { WebCookiesConfig } from "../../config/schema.js";
import { moveIntoPlace } from "../../utils/fs.js";

export interface StoredCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite?: "no_restriction" | "lax" | "strict" | "unspecified";
  expirationDate?: number;
  hostOnly?: boolean;
  session?: boolean;
  storeId?: string;
}

export interface CookieJarSummary {
  total: number;
  domains: Array<{ domain: string; count: number }>;
  updatedAt?: string;
}

export function defaultCookieJarPath(): string {
  return path.join(userDataRoot(), "workspaces", "default", "cookies.json");
}

/**
 * 桌面浏览器写给命令行的登录状态文件，明文保存，所以只在用户开启共享后才写。
 * 用户自己指定的文件由用户维护，Biny 只读不写。
 */
export async function sharedCookieJar(cookies: WebCookiesConfig, file: string): Promise<string | undefined> {
  if (cookies.enabled && !cookies.path) return file;
  if (!cookies.enabled) await fs.rm(file, { force: true });
  return undefined;
}

function userDataRoot(): string {
  const home = os.homedir();
  if (process.platform === "darwin") return path.join(home, "Library", "Application Support", "Biny");
  if (process.platform === "win32") return path.join(process.env.APPDATA ?? path.join(home, "AppData", "Roaming"), "Biny");
  return path.join(process.env.XDG_CONFIG_HOME ?? path.join(home, ".config"), "Biny");
}

export async function readCookieJar(filePath: string): Promise<StoredCookie[]> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath, "utf8");
  } catch {
    return [];
  }
  try {
    return parseCookieJar(raw);
  } catch {
    return [];
  }
}

export async function writeCookieJar(filePath: string, cookies: StoredCookie[]): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const temporaryPath = `${filePath}.${String(process.pid)}-${randomBytes(8).toString("hex")}.tmp`;
  try {
    await fs.writeFile(temporaryPath, serializeCookieJar(cookies), { encoding: "utf8", mode: 0o600 });
    await moveIntoPlace(temporaryPath, filePath);
  } catch (error) {
    await fs.unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
  await fs.chmod(filePath, 0o600);
}

export function parseCookieJar(raw: string): StoredCookie[] {
  const payload: unknown = JSON.parse(raw);
  const entries = Array.isArray(payload)
    ? payload
    : isRecord(payload) && Array.isArray(payload.cookies) ? payload.cookies : undefined;
  if (!entries) throw new Error("Cookie 文件应是一个 cookie 数组（Cookie-Editor 导出格式）。");
  const playwrightStorageState = isRecord(payload) && Array.isArray(payload.origins);
  const cookies = entries.map((entry) => normalizeCookie(entry, playwrightStorageState))
    .filter((cookie): cookie is StoredCookie => cookie !== undefined);
  if (!cookies.length) throw new Error("Cookie 文件里没有可用的 cookie。");
  return cookies;
}

export function serializeCookieJar(cookies: StoredCookie[]): string {
  return `${JSON.stringify(cookies, null, 2)}\n`;
}

export function summarizeCookieJar(cookies: StoredCookie[], updatedAt?: string): CookieJarSummary {
  const counts = new Map<string, number>();
  for (const cookie of cookies) {
    const domain = cookie.domain.replace(/^\./, "");
    counts.set(domain, (counts.get(domain) ?? 0) + 1);
  }
  return {
    total: cookies.length,
    domains: [...counts.entries()]
      .map(([domain, count]) => ({ domain, count }))
      .sort((left, right) => right.count - left.count || left.domain.localeCompare(right.domain)),
    updatedAt
  };
}

export function cookieHeaderFor(cookies: StoredCookie[], url: URL, now: number = Date.now()): string | undefined {
  const secureRequest = url.protocol === "https:";
  const host = url.hostname.toLowerCase();
  const matched = cookies.filter((cookie) => {
    if (cookie.secure && !secureRequest) return false;
    if (cookie.expirationDate !== undefined && cookie.expirationDate * 1_000 <= now) return false;
    return domainMatches(host, cookie) && pathMatches(url.pathname, cookie.path);
  });
  if (!matched.length) return undefined;
  const ordered = [...matched].sort((left, right) => right.path.length - left.path.length);
  const parts: string[] = [];
  for (const cookie of ordered) {
    parts.push(`${cookie.name}=${cookie.value}`);
  }
  return parts.join("; ");
}

function domainMatches(host: string, cookie: StoredCookie): boolean {
  const domain = cookie.domain.toLowerCase().replace(/^\./, "");
  if (host === domain) return true;
  if (cookie.hostOnly && !cookie.domain.startsWith(".")) return false;
  return host.endsWith(`.${domain}`);
}

function pathMatches(requestPath: string, cookiePath: string): boolean {
  const target = cookiePath || "/";
  if (target === "/") return true;
  if (requestPath === target) return true;
  return requestPath.startsWith(target.endsWith("/") ? target : `${target}/`);
}

function normalizeCookie(value: unknown, playwrightStorageState = false): StoredCookie | undefined {
  if (!isRecord(value)) return undefined;
  const name = typeof value.name === "string" ? value.name : undefined;
  const domain = typeof value.domain === "string" ? value.domain.trim() : undefined;
  if (!name || !domain) return undefined;
  const playwrightExpires = playwrightStorageState && value.expirationDate === undefined
    && value.session === undefined && value.storeId === undefined
    && typeof value.expires === "number" && Number.isFinite(value.expires)
    && (value.expires === -1 || value.expires >= 0) ? value.expires : undefined;
  const expirationDate = typeof value.expirationDate === "number" && Number.isFinite(value.expirationDate)
    ? value.expirationDate
    : playwrightExpires !== undefined && playwrightExpires >= 0 ? playwrightExpires : undefined;
  return {
    ...value,
    name,
    value: typeof value.value === "string" ? value.value : "",
    domain,
    path: typeof value.path === "string" && value.path ? value.path : "/",
    secure: value.secure === true,
    httpOnly: value.httpOnly === true,
    sameSite: normalizeSameSite(value.sameSite),
    expirationDate,
    hostOnly: typeof value.hostOnly === "boolean" ? value.hostOnly
      : playwrightExpires !== undefined ? !domain.startsWith(".") : undefined,
    session: typeof value.session === "boolean" ? value.session : expirationDate === undefined,
    storeId: typeof value.storeId === "string" ? value.storeId : undefined
  };
}

function normalizeSameSite(value: unknown): StoredCookie["sameSite"] {
  if (typeof value !== "string") return undefined;
  const normalized = value.toLowerCase();
  if (normalized === "no_restriction" || normalized === "none") return "no_restriction";
  if (normalized === "lax") return "lax";
  if (normalized === "strict") return "strict";
  if (normalized === "unspecified") return "unspecified";
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
