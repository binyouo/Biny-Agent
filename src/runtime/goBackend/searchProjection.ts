import { z } from "zod";
import type { SessionSearchBatchProjector, SessionSearchProjectionRow } from "../../session/searchProjection.js";
import type { GoBackend } from "./backend.js";
import { GoBackendError } from "./protocol.js";

const resultSchema = z.strictObject({
  rows: z.array(z.strictObject({
    line: z.number().int().positive(),
    messageId: z.string().optional(),
    role: z.enum(["user", "assistant"]),
    time: z.string().optional(),
    content: z.string(),
    tokens: z.string()
  }))
});

/**
 * 常见的 256 KiB 一批实测约 11 毫秒。4 MiB 的一批没有多少余量：128 行中文实测最慢 186 毫秒，但独立审查在机器
 * 有负载时对单行 4 MiB 汉字量到往返 1062、1830、1151 毫秒，已经接近这个上限。超时的批由 TypeScript 重新计算，
 * 写进索引的内容不变，代价是多等一个超时。
 * 首次调用启动进程的时间由 GoBackendClient 的握手超时负责，不计入这里。
 * search.project 不回应时：这个方法连续两次等不到回复就结束进程，重建一次后它再连续两次等不到回复，就暂停这个方法
 * 30 秒，所以最多多等四个超时（8 秒），之后每 30 秒最多两个。只有本端等不到回复才计数：这个方法收到任何回复（成功、
 * 拒绝、服务端自己报告的超时，迟到的也算）就重新计数，别的方法（workspace.scan、usage.scan）的回复不会让它重新计数；
 * 暂停的也只是这个方法，除非整个进程对业务请求一条回复都没有。
 * 进程被结束时，它上面别的方法的在途请求以 process_unresponsive 回退。索引 worker 自己的 30 秒上限不变。
 */
export const searchProjectTimeoutMs = 2_000;

/**
 * 把会话搜索索引的一批行交给 Go 计算。Go 算出的行会写进索引并在开关关闭后继续被读到，
 * 所以 Go 拒绝、失败、超时或结果不合格时一律返回 undefined，由索引自己用 TypeScript 重新计算这一批。
 * 契约见 tests/fixtures/go-contract/search-projection/README.txt。
 */
export function createGoSearchProjector(backend: GoBackend, timeoutMs = searchProjectTimeoutMs): SessionSearchBatchProjector {
  return async ({ byteLength, bytes }, signal) => (await backend.run<SessionSearchProjectionRow[] | undefined>("searchProjection", {
    method: "search.project",
    check: () => {
      if (!bytes) throw new GoBackendError("search_batch_too_large", `Batch is ${String(byteLength)} bytes, over the limit for the Go backend.`);
    },
    params: () => ({ contentBase64: bytes!.toString("base64") }),
    timeoutMs,
    signal,
    parse: result => checkedRows(resultSchema.parse(result).rows, bytes!),
    typescript: () => undefined
  })).value;
}

/** 不信任另一个进程给出的行号：必须落在这一批之内并且严格递增，否则整批作废。 */
function checkedRows(rows: SessionSearchProjectionRow[], bytes: Buffer): SessionSearchProjectionRow[] {
  let lines = 0;
  for (let newline = bytes.indexOf(0x0a); newline !== -1; newline = bytes.indexOf(0x0a, newline + 1)) lines += 1;
  if (rows.length > lines) throw new Error("More rows than lines.");
  let previous = 0;
  for (const { line } of rows) {
    if (line <= previous || line > lines) throw new Error("Row line numbers are out of order or outside the batch.");
    previous = line;
  }
  return rows;
}
