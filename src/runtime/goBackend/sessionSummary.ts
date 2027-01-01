import path from "node:path";
import { z } from "zod";
import { readTurnStatusLine, type SessionFileSummarizer, type SessionFileSummary } from "../../session/events.js";
import { maxSessionFileBytes } from "../../session/limits.js";
import type { GoBackend } from "./backend.js";
import { GoBackendError } from "./protocol.js";

const count = z.number().int().min(0);
const integerText = z.string().regex(/^(?:0|-?[1-9]\d*)$/u);
const resultSchema = z.strictObject({
  hasUserMessage: z.boolean(),
  firstUserMessage: z.string(),
  lastAssistantMessage: z.string(),
  lastTurnStatus: z.strictObject({ line: count.min(1), offset: count, length: count.min(1) }).nullable(),
  eventCount: count,
  firstTime: z.string().nullable(),
  lastTime: z.string().nullable(),
  file: z.strictObject({ dev: integerText, ino: integerText, size: integerText, mtimeNs: integerText, ctimeNs: integerText })
});

const loneSurrogate = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/u;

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
  return async ({ handle, filePath, size, storage }) => {
    const directories = [storage.workspace, storage.global, storage.globalSessions, storage.sessions];
    return (await backend.run<SessionFileSummary | undefined>("sessionSummary", {
      method: "session.summary",
      check: () => {
        const paths = [filePath, ...directories.map(directory => directory.path)];
        if (process.platform === "win32") throw new GoBackendError("unsupported_platform", "The Go backend does not read session files on Windows.");
        if (paths.some(value => loneSurrogate.test(value))) throw new GoBackendError("unsupported_lone_surrogate", "A path contains an unpaired surrogate.");
        if (paths.some(value => value.includes("\u0000") || path.resolve(value) !== value)) throw new GoBackendError("unsupported_path", "A path is not a normalized absolute path.");
        // 目录的身份是 JS 数字，超出安全整数时已经舍入，写不出准确的值。
        if (directories.some(({ device, inode }) => !Number.isSafeInteger(device) || !Number.isSafeInteger(inode))) throw new GoBackendError("unsupported_file_binding", "A directory identity is not exact.");
        if (size > maxSessionFileBytes) throw new GoBackendError("unsupported_file_size", "The session file is over the size limit.");
      },
      params: () => {
        const [workspace, global, globalSessions, sessions] = directories.map(directory => ({ path: directory.path, dev: deviceText(BigInt(directory.device)), ino: String(directory.inode) }));
        return { path: filePath, size, directories: { workspace, global, globalSessions, sessions } };
      },
      timeoutMs,
      parse: async result => {
        const { file, lastTurnStatus: position, firstTime, lastTime, ...summary } = resultSchema.parse(result);
        const own = await handle.stat({ bigint: true });
        if (file.dev !== deviceText(own.dev) || file.ino !== String(own.ino) || file.size !== String(own.size) || file.size !== String(size)
          || file.mtimeNs !== String(own.mtimeNs) || file.ctimeNs !== String(own.ctimeNs)) throw new Error("The Go backend read another version of the file.");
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

/** macOS 的 dev_t 是 32 位，按无符号 32 位写，与 Go 一侧相同。 */
function deviceText(device: bigint): string {
  return String(BigInt.asUintN(process.platform === "darwin" ? 32 : 64, device));
}
