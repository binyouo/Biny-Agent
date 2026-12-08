import { promises as fs, type Dirent } from "node:fs";
import path from "node:path";
import { isIgnoredPath } from "./ignore.js";

const maxDirPrefetch = 8;

type ReaddirOutcome = { ok: true; entries: Dirent[] } | { ok: false };

function readDirSafe(dirPath: string): Promise<ReaddirOutcome> {
  return fs.readdir(dirPath, { withFileTypes: true }).then(
    (entries) => ({ ok: true as const, entries }),
    () => ({ ok: false as const })
  );
}

export async function scanWorkspaceFiles(
  workspaceRoot: string,
  ignore: string[],
  limit = 200,
  signal?: AbortSignal,
  includeFile?: (relativePath: string) => boolean,
  includeDirectory?: (relativePath: string) => boolean,
  onSkippedDirectory?: (relativePath: string) => void
): Promise<string[]> {
  const files: string[] = [];
  // 递归扫描只收集文件相对路径；目录遍历过程会持续检查 limit，并对同层子目录做有界预读以降低串行 I/O 延迟。
  await walk(workspaceRoot, "");
  return files;

  async function walk(currentDir: string, relativeDir: string, prefetched?: Promise<ReaddirOutcome>): Promise<void> {
    signal?.throwIfAborted();
    if (files.length >= limit) return;
    const outcome = await (prefetched ?? readDirSafe(currentDir));
    if (!outcome.ok) {
      signal?.throwIfAborted();
      onSkippedDirectory?.(relativeDir || ".");
      return;
    }
    const entries = outcome.entries;
    signal?.throwIfAborted();
    entries.sort((left, right) => {
      const leftKey = left.isDirectory() ? `${left.name}/` : left.name;
      const rightKey = right.isDirectory() ? `${right.name}/` : right.name;
      return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
    });
    const prefetchedDirs = new Map<string, Promise<ReaddirOutcome>>();
    if (limit - files.length > 32) {
      let queued = 0;
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const relativePath = relativeDir ? path.join(relativeDir, entry.name) : entry.name;
        if (isIgnoredPath(relativePath, ignore)) continue;
        if (includeDirectory !== undefined && !includeDirectory(relativePath)) continue;
        prefetchedDirs.set(relativePath, readDirSafe(path.join(currentDir, entry.name)));
        queued += 1;
        if (queued >= maxDirPrefetch) break;
      }
    }
    for (const entry of entries) {
      signal?.throwIfAborted();
      if (files.length >= limit) return;
      const relativePath = relativeDir ? path.join(relativeDir, entry.name) : entry.name;
      if (isIgnoredPath(relativePath, ignore)) continue;
      const absolutePath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        if (includeDirectory === undefined || includeDirectory(relativePath)) {
          await walk(absolutePath, relativePath, prefetchedDirs.get(relativePath));
        }
      } else if (entry.isFile() && (includeFile === undefined || includeFile(relativePath))) {
        files.push(relativePath);
      }
    }
  }
}
