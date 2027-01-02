import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** 源码、dist 和打包后的 out/main 离根目录的层数不同，因此向上找最近的 package.json。 */
export function installRoot(): string {
  const start = path.dirname(fileURLToPath(import.meta.url));
  for (let directory = start; ; directory = path.dirname(directory)) {
    if (existsSync(path.join(directory, "package.json"))) return directory;
    if (directory === path.dirname(directory)) return start;
  }
}

export function installedVersion(): string {
  try {
    const { version } = JSON.parse(readFileSync(path.join(installRoot(), "package.json"), "utf8")) as { version?: unknown };
    return typeof version === "string" ? version : "unknown";
  } catch {
    return "unknown";
  }
}

/** 版本号没记下来的一方算旧：记录版本之前的程序都没写。自己的版本读不出时不下判断。 */
export function isOlderVersion(version: string | undefined, current = installedVersion()): boolean {
  const own = parseVersion(current);
  if (!own) return false;
  const other = parseVersion(version ?? "");
  if (!other) return version === undefined;
  for (let index = 0; index < 3; index += 1) {
    if (other.numbers[index] !== own.numbers[index]) return other.numbers[index]! < own.numbers[index]!;
  }
  if (other.preview === own.preview || !other.preview) return false;
  return !own.preview || other.preview.localeCompare(own.preview, "en", { numeric: true }) < 0;
}

function parseVersion(version: string): { numbers: number[]; preview?: string } | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([^+]+))?/u.exec(version);
  return match ? { numbers: match.slice(1, 4).map(Number), preview: match[4] } : undefined;
}
