import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { isIgnoredPath } from "./ignore.js";

export function resolveWorkspacePath(workspaceRoot: string, requestedPath: string, ignore: string[]): string {
  return resolveWorkspaceLocation(workspaceRoot, requestedPath, ignore, false);
}

export function resolveWorkspaceFileEntry(workspaceRoot: string, requestedPath: string, ignore: string[]): string {
  const canonicalPath = resolveWorkspacePath(workspaceRoot, requestedPath, ignore);
  if (lstatSync(path.resolve(workspaceRoot, requestedPath)).isSymbolicLink()) {
    throw new Error("Delete and move do not accept symbolic-link files. Specify the intended regular file explicitly.");
  }
  return canonicalPath;
}

export function resolveWorkspaceDirectory(workspaceRoot: string, requestedPath: string, ignore: string[]): string {
  return resolveWorkspaceLocation(workspaceRoot, requestedPath, ignore, true);
}

function resolveWorkspaceLocation(workspaceRoot: string, requestedPath: string, ignore: string[], allowRoot: boolean): string {
  const absoluteRoot = path.resolve(workspaceRoot);
  const absolute = path.resolve(absoluteRoot, requestedPath);
  const relative = path.relative(absoluteRoot, absolute);

  if ((!allowRoot && relative === "") || escapesRoot(relative)) {
    throw new Error(`Path escapes workspace: ${requestedPath}`);
  }

  if (relative !== "" && isIgnoredPath(relative, ignore)) {
    throw new Error(`Path is ignored by workspace policy: ${requestedPath}`);
  }

  const canonicalRoot = realpathSync.native(absoluteRoot);
  const canonicalPath = canonicalizePath(absolute);
  const canonicalRelative = path.relative(canonicalRoot, canonicalPath);
  if ((!allowRoot && canonicalRelative === "") || escapesRoot(canonicalRelative)) {
    throw new Error(`Path escapes workspace through a symbolic link: ${requestedPath}`);
  }
  if (canonicalRelative !== "" && isIgnoredPath(canonicalRelative, ignore)) {
    throw new Error(`Path resolves to a location ignored by workspace policy: ${requestedPath}`);
  }

  return canonicalPath;
}

export function toWorkspaceRelative(workspaceRoot: string, absolutePath: string): string {
  const canonicalRoot = realpathSync.native(path.resolve(workspaceRoot));
  return path.relative(canonicalRoot, canonicalizePath(path.resolve(absolutePath))) || ".";
}

/** Windows 上用户、模型和系统给出的路径会混用两种斜杠，统一后才能对上同一个文件。 */
export function slashedPath(value: string): string {
  return path.sep === "\\" ? value.replaceAll("\\", "/") : value;
}

function canonicalizePath(value: string): string {
  const absolute = path.resolve(value);
  try {
    return realpathSync.native(absolute);
  } catch (error) {
    if (!isMissingPathError(error)) throw error;
  }
  // 目标路径不存在或含悬空软链时回退逐段解析，保留原有报错语义与缺失后缀拼接行为。
  const parsed = path.parse(absolute);
  const segments = absolute.slice(parsed.root.length).split(path.sep).filter(Boolean);
  let current = parsed.root;
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (!segment) continue;
    const candidate = path.join(current, segment);
    try {
      lstatSync(candidate);
    } catch (error) {
      if (!isMissingPathError(error)) throw error;
      return path.join(current, ...segments.slice(index));
    }
    try {
      current = realpathSync.native(candidate);
    } catch (error) {
      if (isMissingPathError(error)) throw new Error(`Path contains a dangling symbolic link: ${candidate}`);
      throw error;
    }
  }
  return current;
}

function escapesRoot(relativePath: string): boolean {
  return relativePath === ".." || relativePath.startsWith(`..${path.sep}`) || path.isAbsolute(relativePath);
}

function isMissingPathError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
