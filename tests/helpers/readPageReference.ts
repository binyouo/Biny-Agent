import { createHash } from "node:crypto";
import path from "node:path";
import { createReadFileTool, maxReadPageBytes } from "../../src/tools/file/readFile.js";
import { visitBoundUtf8Lines } from "../../src/tools/file/safeFileIo.js";
import { resolveWorkspacePath } from "../../src/workspace/resolvePath.js";
import type { PreparedReadPageCase, ReadPageExpected, ReadPageParams, ReadPageResult } from "./readPageCases.js";

/** content 的 UTF-8 超过这么多字节时，样例里只记字节数和 SHA-256。 */
const inlineContentBytes = 4096;

/** 把结果写成样例里 expected 的形式。生成器和测试用同一个函数，两边才可以直接比较。 */
export function describeReadPage({ content, lines, hasMore }: ReadPageResult): ReadPageExpected {
  const contentBytes = Buffer.byteLength(content, "utf8");
  if (contentBytes <= inlineContentBytes) return { content, lines, hasMore };
  return { contentBytes, contentSha256: createHash("sha256").update(content, "utf8").digest("hex"), lines, hasMore };
}

function describeError(error: unknown, base: string): ReadPageExpected {
  const code = typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : undefined;
  const syscall = typeof error === "object" && error !== null && "syscall" in error ? error.syscall : undefined;
  const full = (error instanceof Error ? error.message : String(error)).replaceAll(base, "{base}");
  // 绑定核对的 lstat 和 realpath 同时发出，文件在途中被删时哪一个先失败不固定（实测约千分之三是 realpath），
  // 所以这两个调用的报错只记到系统调用名之前。
  const message = syscall === "lstat" || syscall === "realpath" ? full.split(", ", 1)[0]! : full;
  return { error: { code, message } };
}

/**
 * read.page 的 TypeScript 结果。读取用真正的 visitBoundUtf8Lines；回调照 readFile.ts 里 execute 的按行分页那一段写（hashline 关闭）。
 * 那一段在工具的闭包里，只接受工作区内解析过的路径，也插不进途中改文件的动作，所以不能直接调用；
 * 路径正好是工具自己解析出来的那一个时，用 readPageWithTool 核对两者相同。
 */
export async function readPageWithTypescript(prepared: PreparedReadPageCase, { startLine, lineCount }: ReadPageParams): Promise<ReadPageExpected> {
  const lines: string[] = [];
  let pageBytes = 0;
  try {
    const { hasRemaining } = await visitBoundUtf8Lines(prepared.path, (line, lineNumber) => {
      prepared.onLine?.(lineNumber);
      if (lineNumber < startLine) return;
      pageBytes += Buffer.byteLength(line, "utf8") + (lines.length > 0 ? 1 : 0);
      if (pageBytes > maxReadPageBytes) {
        throw new Error(`Read page exceeds the ${String(maxReadPageBytes)}-byte output limit; request fewer lines.`);
      }
      lines.push(line);
      return lines.length < lineCount;
    });
    return describeReadPage({ content: lines.join("\n"), lines: lines.length, hasMore: hasRemaining });
  } catch (error) {
    return describeError(error, prepared.base);
  }
}

/**
 * 同一个请求经过真正的 Read 工具的结果。请求的 path 不是工具自己会解析出来的那一个时（符号链接、没有规范化的写法、
 * 工作区之外）返回 undefined：工具读的是另一个路径，不能拿来比较。
 */
export async function readPageWithTool(prepared: PreparedReadPageCase, params: ReadPageParams, hashline = false): Promise<ReadPageExpected | undefined> {
  const relative = path.relative(prepared.base, prepared.path);
  try {
    if (resolveWorkspacePath(prepared.base, relative, []) !== prepared.path) return undefined;
  } catch {
    return undefined;
  }
  try {
    const execution = createReadFileTool({ workspaceRoot: prepared.base, ignore: [] }, hashline).resolveExecution({ path: relative, ...params });
    if ("isError" in execution) throw new Error(execution.errorMessage);
    const result = await execution.execute({ toolCallId: "read-page-contract" });
    if (!("startLine" in result)) throw new Error("Read returned an archive page for a workspace file.");
    if ((result.nextStartLine !== undefined) !== result.hasMore) throw new Error("Read returned nextStartLine that disagrees with hasMore.");
    if (result.hasMore && result.nextStartLine !== result.endLine + 1) throw new Error("Read returned a nextStartLine that does not follow endLine.");
    return describeReadPage({ content: result.content, lines: result.endLine - result.startLine + 1, hasMore: result.hasMore });
  } catch (error) {
    return describeError(error, prepared.base);
  }
}
