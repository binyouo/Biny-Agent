import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/** ~/.ssh/config 里可直接连接的 Host 别名；HostName/User/Port 只用于展示，连接时交给 ssh 自己解析别名。 */
export interface SshConfigHost {
  alias: string;
  hostname?: string;
  user?: string;
  port?: number;
}

/**
 * 解析 ~/.ssh/config 及其 Include 的文件。通配 Host（含 * ? !）不列出；Match 块整体忽略；
 * 同一 Host 的 HostName/User/Port 先出现的生效，与 ssh 的取值规则一致。Include 的 glob 不展开。
 */
export async function readSshConfigHosts(home = os.homedir(), read: (file: string) => Promise<string> = file => readFile(file, "utf8")): Promise<SshConfigHost[]> {
  const hosts = new Map<string, SshConfigHost>();
  await parseFile(path.join(home, ".ssh", "config"), home, read, new Set(), hosts);
  return [...hosts.values()].sort((left, right) => left.alias.localeCompare(right.alias));
}

async function parseFile(file: string, home: string, read: (file: string) => Promise<string>, visited: Set<string>, hosts: Map<string, SshConfigHost>): Promise<void> {
  if (visited.has(file)) return;
  visited.add(file);
  let text: string;
  try { text = await read(file); }
  catch { return; }
  let current: SshConfigHost[] = [];
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^(\S+?)\s*(?:=\s*|\s+)(.*)$/u.exec(line);
    if (!match) continue;
    const key = match[1]!.toLowerCase();
    const value = unquote(match[2]!.trim());
    if (key === "include") {
      for (const entry of value.split(/\s+/u)) {
        if (!entry || /[*?[\]]/u.test(entry)) continue;
        const target = entry.startsWith("~") ? path.join(home, entry.slice(1)) : path.isAbsolute(entry) ? entry : path.join(home, ".ssh", entry);
        await parseFile(target, home, read, visited, hosts);
      }
    } else if (key === "host") {
      current = value.split(/\s+/u).filter(alias => alias && !/[*?!]/u.test(alias)).map(alias => {
        const existing = hosts.get(alias) ?? { alias };
        hosts.set(alias, existing);
        return existing;
      });
    } else if (key === "match") {
      current = [];
    } else if (key === "hostname" || key === "user" || key === "port") {
      for (const host of current) {
        if (key === "hostname") host.hostname ??= value;
        else if (key === "user") host.user ??= value;
        else if (host.port === undefined) { const port = Number(value); if (Number.isInteger(port) && port > 0 && port < 65536) host.port = port; }
      }
    }
  }
}

function unquote(value: string): string {
  return value.length >= 2 && value.startsWith("\"") && value.endsWith("\"") ? value.slice(1, -1) : value;
}

/**
 * 用户手填的连接目标：去掉 ssh:// 前缀，拆出 [v6]:port 或 host:port 里的端口（1–65535）。
 * 剩下的 user@host 或别名原样交给 ssh。
 */
export function parseSshTarget(input: string): { target: string; port?: number } {
  let value = input.trim().replace(/^ssh:\/\//iu, "").replace(/\/+$/u, "");
  const bracket = /^(.*\[[^\]]+\]):(\d+)$/u.exec(value);
  const plain = /^([^:[\]]+):(\d+)$/u.exec(value);
  const split = bracket ?? plain;
  if (split) {
    const port = Number(split[2]);
    if (port > 0 && port < 65536) return { target: split[1]!.replace(/\[([^\]]+)\]/u, "$1"), port };
  }
  value = value.replace(/\[([^\]]+)\]/u, "$1");
  return { target: value };
}
