import path from "node:path";
import type { FileSnapshot } from "../tools/file/safeFileIo.js";
import { scanWorkspaceFiles } from "./scanner.js";

/** 一次工作区扫描的全部条件。不含回调，可以原样交给另一个进程执行。 */
export interface WorkspaceScanRequest {
  root: string;
  /** 按整个路径段精确匹配的名字。 */
  ignore: string[];
  /** 最多返回多少个文件。需要知道是否还有更多时，调用方多要一个。 */
  limit: number;
  /** 只扫描这个目录或文件，相对 root，用 / 分隔，"." 表示整个工作区。 */
  relativeRoot: string;
  /** 匹配相对 root 的完整路径，不是相对 relativeRoot。 */
  glob?: string;
  /** 只返回排在它之后的路径。 */
  cursor?: string;
  /** 调用方接着要检查每个文件。能一并完成的实现在结果里给出 snapshots，不能的忽略。 */
  snapshots?: boolean;
}

export interface WorkspaceScanResult {
  /** 相对 root 的路径，使用系统的路径分隔符。 */
  files: string[];
  /** 读取失败而整个跳过的目录，用 / 分隔，工作区根目录是 "."。 */
  skippedDirectories: string[];
  /** 键是 files 里的路径。没有列出的文件由调用方自己检查，不代表无法读取。 */
  snapshots?: ReadonlyMap<string, FileSnapshot>;
}

export type WorkspaceScanner = (request: WorkspaceScanRequest, signal?: AbortSignal) => Promise<WorkspaceScanResult>;

export async function scanWorkspace(request: WorkspaceScanRequest, signal?: AbortSignal): Promise<WorkspaceScanResult> {
  const { root, ignore, limit, relativeRoot, glob, cursor } = request;
  const skippedDirectories: string[] = [];
  const files = await scanWorkspaceFiles(
    root, ignore, limit, signal,
    file => {
      const normalized = normalizePath(file);
      return isUnderRoot(normalized, relativeRoot)
        && (glob === undefined || path.matchesGlob(normalized, glob))
        && (cursor === undefined || normalized > cursor);
    },
    relativeRoot === "." && cursor === undefined ? undefined : directory => {
      const normalized = normalizePath(directory);
      const prefix = `${normalized}/`;
      return (isUnderRoot(normalized, relativeRoot) || isUnderRoot(relativeRoot, normalized))
        && (cursor === undefined || prefix >= cursor || cursor.startsWith(prefix));
    },
    directory => skippedDirectories.push(normalizePath(directory))
  );
  return { files, skippedDirectories };
}

function normalizePath(value: string): string {
  return value.split(path.sep).join("/");
}

function isUnderRoot(relativePath: string, relativeRoot: string): boolean {
  return relativeRoot === "." || relativePath === relativeRoot || relativePath.startsWith(`${relativeRoot}/`);
}
