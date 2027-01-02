import { isUtf8 } from "node:buffer";
import path from "node:path";
import type { ReadPageChange, ReadPageExpected, ReadPageParams } from "./readPageCases.js";

const maxFileBytes = 64 * 1024 * 1024;
const maxLineBytes = 1024 * 1024;
const maxPageBytes = 1024 * 1024;
const loneSurrogate = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

export interface ReadPageRefusalInput {
  /** 请求里的 path。 */
  path: string;
  /** path 指向的文件的字节；打不开时不会用到。 */
  bytes: Buffer;
  params: ReadPageParams;
  change?: ReadPageChange;
  /** TypeScript 对同一个请求的结果，用来得知打开和绑定核对的结论。 */
  typescript: ReadPageExpected;
}

/**
 * Go 必须拒绝这个请求时的原因码，否则 undefined。规则见 fixtures/go-contract/read-page/README.txt 第八节。
 * 与 Go 的实现无关，也不用 visitBoundUtf8Lines：行的判断直接按文件的字节做，用来核对样例里手写的 goError。
 * 打开和绑定核对的结论取自 TypeScript 的报错，因为它取决于文件系统。不判断 invalid_request 和 unsupported_platform。
 */
export function expectedReadPageRefusal({ path: requested, bytes, params, change, typescript }: ReadPageRefusalInput): string | undefined {
  if (loneSurrogate.test(requested)) return "unsupported_lone_surrogate";
  if (requested.includes("\u0000") || path.posix.resolve(requested) !== requested) return "unsupported_path";
  const fileReason = fileRefusal(typescript);
  // 没有途中的改动时，文件一级的报错只能来自打开和第一次绑定核对，先于其余各条。
  if (!change && fileReason) return fileReason;
  if (bytes.length > maxFileBytes) return "unsupported_file_size";
  const reason = lineRefusal(bytes, params) ?? fileReason;
  if (reason === undefined && "error" in typescript) throw new Error(`TypeScript failed but no refusal rule applies: ${typescript.error.message}`);
  return reason;
}

function fileRefusal(typescript: ReadPageExpected): string | undefined {
  if (!("error" in typescript)) return undefined;
  const { code, message } = typescript.error;
  // 带 code 的是系统调用失败。符号链接的文案来自打开时的 ELOOP。
  if (code !== undefined || message === "File changed to a symbolic link before it could be opened.") return "unsupported_file_access";
  if (message === "File path changed during access.") return "unsupported_file_binding";
  if (message === "File changed while it was being read.") return "unsupported_file_change";
  return undefined;
}

/** 逐行判断访问范围内的行：行号最小的有问题的行决定原因，同一行里先行长，再编码，再页长。 */
function lineRefusal(bytes: Buffer, { startLine, lineCount }: ReadPageParams): string | undefined {
  let lineNumber = 0;
  let pageLines = 0;
  let pageBytes = 0;
  for (let start = 0; start < bytes.length;) {
    const newline = bytes.indexOf(0x0a, start);
    const terminated = newline !== -1;
    const raw = bytes.subarray(start, terminated ? newline : bytes.length);
    start = terminated ? newline + 1 : bytes.length;
    lineNumber += 1;
    if (raw.length > maxLineBytes) return "unsupported_line_length";
    if (!isUtf8(raw)) return "unsupported_text_encoding";
    if (lineNumber < startLine) continue;
    // 只有以 LF 结束的行去掉末尾的一个 CR。
    const length = terminated && raw.at(-1) === 0x0d ? raw.length - 1 : raw.length;
    pageBytes += length + (pageLines > 0 ? 1 : 0);
    if (pageBytes > maxPageBytes) return "unsupported_page_size";
    pageLines += 1;
    // 页取满并且这一行以 LF 结束：之后的字节不在访问范围内。没有 LF 结束的行本来就是最后一行。
    if (pageLines === lineCount) return undefined;
  }
  return undefined;
}
