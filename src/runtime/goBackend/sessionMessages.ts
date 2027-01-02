import { realpath } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { pageStart, readSessionMessages, type SessionMessagesOptions, type SessionMessagesReader } from "../../session/inspection.js";
import { readLocatedMessages, type SessionMessageSlice } from "../../session/locatedMessages.js";
import { agentDir, ensureAgentDirs } from "../../session/store.js";
import { GoBackend, type GoBackendOptions } from "./backend.js";
import { GoBackendFallbackLog, type GoBackendFallback } from "./fallbackLog.js";
import { assertSameSessionFile, checkSessionFile, sessionFileIdentitySchema, sessionFileParams } from "./sessionFile.js";

const count = z.number().int().min(0);
const resultSchema = z.strictObject({
  total: count,
  offset: count,
  messages: z.array(z.strictObject({
    kind: z.enum(["user", "interrupted", "agent", "assistant", "toolCalls", "toolResult"]),
    sources: z.array(z.strictObject({ line: count.min(1), offset: count, length: count.min(1) })).min(1),
    omitted: z.array(count)
  })).max(200),
  file: sessionFileIdentitySchema
});

/**
 * 只限制一次请求，不含启动进程和握手：那一段另有 GoBackendClient 的握手超时（默认 5 秒）。命令结束前还要等进程退出，
 * 它不理会关闭时 3 秒后强制结束，再最多等 1 秒，所以最坏约 11 秒。
 * 超时后由 TypeScript 从头计算，结果不变。
 */
export const sessionMessagesTimeoutMs = 2_000;

/**
 * 一页消息由会话文件的哪几行构成，交给 Go 计算；消息由 TypeScript 从自己打开的文件里取出这些行来拼。
 * Go 拒绝、失败、超时、读的不是同一个文件或者结果不合格时返回 undefined，由原有实现从头读，报错文案也只来自原有实现。
 * 契约见 tests/fixtures/go-contract/session-messages/README.txt。
 */
export function createGoSessionMessagesReader(backend: GoBackend, timeoutMs = sessionMessagesTimeoutMs): SessionMessagesReader {
  return async request => {
    const { handle, size, page } = request;
    return (await backend.run<SessionMessageSlice | undefined>("sessionMessages", {
      method: "session.messages",
      check: () => checkSessionFile(request),
      params: () => ({ ...sessionFileParams(request), offset: page.offset, limit: page.limit, fromEnd: page.fromEnd ?? false }),
      timeoutMs,
      parse: async result => {
        const { total, offset, messages, file } = resultSchema.parse(result);
        await assertSameSessionFile(request, file);
        if (offset !== pageStart(total, page) || messages.length !== Math.min(page.limit, Math.max(0, total - offset))) throw new Error("The page does not match the request.");
        // 同一次调用可以在几条消息里重复出现，一条消息之内则按文件里的顺序，不会重复。
        if (total > size || messages.some(({ sources }) => sources.some((source, index) => index > 0 && source.offset <= sources[index - 1]!.offset))) throw new Error("The messages do not match the file.");
        return { total, messages: await readLocatedMessages(handle, size, messages) };
      },
      typescript: () => undefined
    })).value;
  };
}

/** 读一页消息，自己启动并关闭 Go 进程。改用原有实现的原因记入工作区的 logs/go-backend.jsonl。 */
export async function readSessionMessagesWithGo(workspaceRoot: string, session: string, page: SessionMessagesOptions, options: Omit<GoBackendOptions, "onFallback">) {
  const fallbacks: GoBackendFallback[] = [];
  const backend = new GoBackend({ ...options, onFallback: fallback => { fallbacks.push(fallback); } });
  let closeError: Error | undefined;
  try {
    const result = await readSessionMessages(workspaceRoot, session, page, createGoSessionMessagesReader(backend));
    // 结果已经得到，关闭失败只报告，不丢弃结果。
    await backend.close().catch((error: Error) => { closeError = error; });
    return { result, closeError };
  } finally {
    await backend.close().catch(() => undefined);
    // 读完才建日志目录：这个命令原本不建目录，读取期间看到的存储要与没有 Go 时相同。写不进去不影响结果。
    if (fallbacks.length) await recordFallbacks(workspaceRoot, fallbacks).catch(() => undefined);
  }
}

async function recordFallbacks(workspaceRoot: string, fallbacks: readonly GoBackendFallback[]): Promise<void> {
  await ensureAgentDirs(workspaceRoot);
  const log = new GoBackendFallbackLog(path.join(agentDir(await realpath(workspaceRoot)), "logs"));
  for (const fallback of fallbacks) log.record(fallback);
  await log.close();
}
