import path from "node:path";
import { z } from "zod";
import type { ReadPage, ReadPageProvider, ReadPageRequest } from "../../tools/types.js";
import type { GoBackend } from "./backend.js";
import { GoBackendError } from "./protocol.js";

const resultSchema = z.strictObject({ content: z.string(), lines: z.number().int().min(0), hasMore: z.boolean() });

/** 与 Read 工具的页上限相同，契约第七节。 */
const maxPageBytes = 1024 * 1024;
const loneSurrogate = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/u;

/**
 * Go 只接受 64 MiB 以内的文件，TypeScript 翻到这样的文件的末页实测约 0.1 秒（契约第七节），这里留二十倍的余量。
 * 超时的读取由 TypeScript 重读，结果不变，代价是多等一个超时。连续等不到回复时的处理见 GoBackend。
 * 首次调用启动进程的时间由 GoBackendClient 的握手超时负责，不计入这里。
 */
export const readPageTimeoutMs = 2_000;

/**
 * 把 Read 工具的一页交给 Go 读。Read 的结果会写进会话文件，关闭开关后仍然留着，所以只采用通过校验的结果：
 * Go 拒绝、失败、超时或结果不合格时一律返回 undefined，由 Read 工具走原有路径重读，报错文案也只来自原有路径。
 * 调用方自己取消时抛出取消的原因，不回退。契约见 tests/fixtures/go-contract/read-page/README.txt。
 */
export function createGoPageReader(backend: GoBackend, timeoutMs = readPageTimeoutMs): ReadPageProvider {
  return async (request, signal) => (await backend.run<ReadPage | undefined>("readPage", {
    method: "read.page",
    check: () => assertSupported(request.path),
    params: () => ({ path: request.path, startLine: request.startLine, lineCount: request.lineCount }),
    timeoutMs,
    signal,
    parse: result => checkedPage(request, resultSchema.parse(result)),
    typescript: () => undefined
  })).value;
}

/** Go 也会以同样的原因拒绝（契约第八节第 2 至 4 条），提前判断就不发请求。 */
function assertSupported(file: string): void {
  if (process.platform === "win32") throw new GoBackendError("unsupported_platform", "The Go backend does not read files on Windows.");
  if (loneSurrogate.test(file)) throw new GoBackendError("unsupported_lone_surrogate", "The path contains an unpaired surrogate.");
  if (file.includes("\u0000") || path.resolve(file) !== file) throw new GoBackendError("unsupported_path", "The path is not a normalized absolute path.");
}

/** 不信任另一个进程给出的页：形状、行数和大小必须与请求和契约第三节一致，否则整页作废。 */
function checkedPage({ lineCount }: ReadPageRequest, page: ReadPage): ReadPage {
  const { content, lines, hasMore } = page;
  if (lines > lineCount) throw new Error("More lines than requested.");
  if (lines === 0 ? content !== "" : content.split("\n").length !== lines) throw new Error("The line count does not match the content.");
  // 只有页取满时后面才可能还有内容。
  if (hasMore && lines !== lineCount) throw new Error("A page that is not full cannot have more lines.");
  if (Buffer.byteLength(content, "utf8") > maxPageBytes) throw new Error("The page is over the output limit.");
  // 合法 UTF-8 解码不出单独的代理项。
  if (loneSurrogate.test(content)) throw new Error("The content contains an unpaired surrogate.");
  return page;
}
