/**
 * 手机查看项目文件：只读，只限当前会话所属的项目目录，路径、软链接和凭据文件按工作区规则检查。
 * 内容先脱敏再发送；二进制和过大的文件只返回名称和大小。
 */
import { open, readdir, stat } from "node:fs/promises";
import { isIgnoredPath } from "../workspace/ignore.js";
import { resolveWorkspaceDirectory, resolveWorkspacePath, toWorkspaceRelative } from "../workspace/resolvePath.js";
import { redactSecrets } from "../utils/secrets.js";

const ignored = ["node_modules", ".git"];
/** 单个文件连同 JSON 转义要放得进一条加密消息。 */
export const remoteFileMaxBytes = 384 * 1024;
const maxEntries = 1_000;

export interface RemoteFileEntry { name: string; path: string; directory: boolean; size?: number }
export interface RemoteDirectory { path: string; entries: RemoteFileEntry[]; truncated: boolean }
/** 没有 content 时由 reason 说明原因，手机只显示名称和大小。 */
export interface RemoteFileContent { path: string; size: number; content?: string; reason?: "binary" | "large" }

const posix = (value: string): string => value.split("\\").join("/");

function located<T>(resolve: () => T): T {
  try { return resolve(); }
  catch (error) {
    throw new Error(/ignored/u.test(error instanceof Error ? error.message : "") ? "这个文件受保护，手机上不能查看。" : "这个位置不在项目目录里，手机上不能查看。");
  }
}

const missing = (): Error => new Error("这个文件已经不在电脑上了。");

export async function listRemoteDirectory(root: string, requested: string, showHidden?: boolean): Promise<RemoteDirectory> {
  const directory = located(() => resolveWorkspaceDirectory(root, requested, ignored));
  const items = await readdir(directory, { withFileTypes: true }).catch(() => { throw new Error("这个文件夹已经不在电脑上了。"); });
  const base = toWorkspaceRelative(root, directory);
  const entries = await Promise.all(items.map(async item => {
    const path = posix(base === "." ? item.name : `${base}/${item.name}`);
    if ((showHidden === false && item.name.startsWith(".")) || isIgnoredPath(path, ignored)) return undefined;
    if (!item.isSymbolicLink()) return { name: item.name, path, directory: item.isDirectory() };
    // 软链接按目标显示；指向项目外面或已经失效的不列出。
    try { return { name: item.name, path, directory: (await stat(resolveWorkspacePath(root, path, ignored))).isDirectory() }; }
    catch { return undefined; }
  }));
  const visible = entries.filter(entry => entry !== undefined)
    .sort((left, right) => left.directory === right.directory ? left.name.localeCompare(right.name) : left.directory ? -1 : 1);
  const page: RemoteFileEntry[] = visible.slice(0, maxEntries);
  // 老客户端不请求元数据。分批读取当前页，不递归遍历子目录。
  if (showHidden !== undefined) {
    for (let i = 0; i < page.length; i += 24) {
      await Promise.all(page.slice(i, i + 24).map(async entry => {
        if (entry.directory) return;
        try {
          const info = await stat(remoteFilePath(root, entry.path));
          if (info.isFile()) entry.size = info.size;
        } catch { /* 列表读取期间文件被移走，保留原条目。 */ }
      }));
    }
  }
  return { path: posix(base), entries: page, truncated: visible.length > maxEntries };
}

export async function readRemoteFile(root: string, requested: string): Promise<RemoteFileContent> {
  const file = remoteFilePath(root, requested);
  const path = posix(toWorkspaceRelative(root, file));
  // 命名管道之类的特殊文件一打开就会卡住，先确认是普通文件。
  const info = await stat(file).catch(() => { throw missing(); });
  if (!info.isFile()) throw new Error("这不是一个可以查看的文件。");
  if (info.size > remoteFileMaxBytes) return { path, size: info.size, reason: "large" };
  const handle = await open(file, "r").catch(() => { throw missing(); });
  try {
    // 读取途中文件可能变长，多读一个字节来判断。
    const buffer = Buffer.alloc(remoteFileMaxBytes + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length > remoteFileMaxBytes) return { path, size: length, reason: "large" };
    const bytes = buffer.subarray(0, length);
    if (bytes.includes(0)) return { path, size: length, reason: "binary" };
    try { return { path, size: length, content: redactSecrets(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) }; }
    catch { return { path, size: length, reason: "binary" }; }
  } finally {
    await handle.close();
  }
}

/** 项目里一个文件的真实路径；电脑上定位文件时也先过同样的检查。 */
export function remoteFilePath(root: string, requested: string): string {
  return located(() => resolveWorkspacePath(root, requested, ignored));
}
