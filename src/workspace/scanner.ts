import { promises as fs } from "node:fs";
import path from "node:path";
import { isIgnoredPath } from "./ignore.js";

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
  await walk(workspaceRoot, "");
  return files;

  async function walk(currentDir: string, relativeDir: string): Promise<void> {
    signal?.throwIfAborted();
    if (files.length >= limit) return;
    let entries;
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      signal?.throwIfAborted();
      onSkippedDirectory?.(relativeDir || ".");
      return;
    }
    signal?.throwIfAborted();
    entries.sort((left, right) => {
      const leftKey = left.isDirectory() ? `${left.name}/` : left.name;
      const rightKey = right.isDirectory() ? `${right.name}/` : right.name;
      return leftKey < rightKey ? -1 : leftKey > rightKey ? 1 : 0;
    });
    for (const entry of entries) {
      signal?.throwIfAborted();
      if (files.length >= limit) return;
      const relativePath = relativeDir ? path.join(relativeDir, entry.name) : entry.name;
      if (isIgnoredPath(relativePath, ignore)) continue;
      const absolutePath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        if (includeDirectory === undefined || includeDirectory(relativePath)) await walk(absolutePath, relativePath);
      } else if (entry.isFile() && (includeFile === undefined || includeFile(relativePath))) {
        files.push(relativePath);
      }
    }
  }
}
