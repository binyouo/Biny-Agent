import { z } from "zod";
import { readTurnStatusLine, type SessionFileSummarizer, type SessionFileSummary } from "../../session/events.js";
import type { GoBackend } from "./backend.js";
import { assertSameSessionFile, checkSessionFile, loneSurrogate, sessionFileIdentitySchema, sessionFileParams } from "./sessionFile.js";

const count = z.number().int().min(0);
const resultSchema = z.strictObject({
  hasUserMessage: z.boolean(),
  firstUserMessage: z.string(),
  lastAssistantMessage: z.string(),
  lastTurnStatus: z.strictObject({ line: count.min(1), offset: count, length: count.min(1) }).nullable(),
  eventCount: count,
  firstTime: z.string().nullable(),
  lastTime: z.string().nullable(),
  file: sessionFileIdentitySchema
});

/**
 * Go 只接受 128 MiB 以内的文件，TypeScript 读满这个大小实测 0.1 至 0.8 秒。超时的文件由 TypeScript 重新计算，结果不变，
 * 代价是多等一个超时。一次读取最多问一次 Go，见 readSessionSummarySnapshot。连续等不到回复时的处理见 GoBackend。
 * 这里只限制一次请求，不含启动进程和握手：那一段另有 GoBackendClient 的握手超时（默认 5 秒），首次调用最多可能等两者之和。
 * 所以持有目录记录的锁时不问 Go，见 updateSessionCatalogMetadata。
 */
export const sessionSummaryTimeoutMs = 2_000;

/**
 * 把一份会话文件的摘要交给 Go 计算。摘要会写进会话目录的持久缓存，关闭开关后仍会被读到，所以只采用通过校验的结果：
 * Go 拒绝、失败、超时、打开的不是同一个文件或者结果不合格时一律返回 undefined，由原有实现重新计算，报错文案也只来自原有实现。
 * 契约见 tests/fixtures/go-contract/session-summary/README.txt。
 */
export function createGoSessionSummarizer(backend: GoBackend, timeoutMs = sessionSummaryTimeoutMs): SessionFileSummarizer {
  return async request => {
    const { handle, size } = request;
    return (await backend.run<SessionFileSummary | undefined>("sessionSummary", {
      method: "session.summary",
      check: () => checkSessionFile(request),
      params: () => sessionFileParams(request),
      timeoutMs,
      parse: async result => {
        const { file, lastTurnStatus: position, firstTime, lastTime, ...summary } = resultSchema.parse(result);
        await assertSameSessionFile(request, file);
        // 文件是合法 UTF-8 并且没有单独代理项的转义时，Go 才会接受，取出的文字里不会有单独的代理项。
        if ([summary.firstUserMessage, summary.lastAssistantMessage, firstTime, lastTime].some(text => text !== null && loneSurrogate.test(text))) throw new Error("The summary contains an unpaired surrogate.");
        if (!summary.hasUserMessage && summary.firstUserMessage !== "") throw new Error("A message without a user message.");
        if ((firstTime === null) !== (lastTime === null)) throw new Error("Only one of the two times is present.");
        const some = summary.hasUserMessage || summary.lastAssistantMessage !== "" || position !== null || firstTime !== null;
        if (summary.eventCount > size || some && summary.eventCount === 0) throw new Error("The event count does not match the summary.");
        return {
          ...summary, firstTime: firstTime ?? undefined, lastTime: lastTime ?? undefined,
          lastTurnStatus: position === null ? undefined : await readTurnStatusLine(handle, size, position)
        };
      },
      typescript: () => undefined
    })).value;
  };
}
