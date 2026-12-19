import { promises as fs } from "node:fs";
import { sessionSearchRefreshMaxAgeMs, type SessionSearchIndex } from "./searchIndex.js";
import { listAllSessionFiles, sessionIdFromFile } from "./store.js";
import { readBoundSessionBytes, readSessionEvents } from "./events.js";
import { publicAssistantMessage } from "./publicMessage.js";
import { redactSecrets } from "../utils/secrets.js";
import { mapConcurrent } from "../utils/concurrency.js";

const unicodeEscapeBytes = Buffer.from("\\u", "ascii");

function utcDateKey(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10);
}

export async function readConversationDay(dateKey: string, options: { agentDir?: string; signal?: AbortSignal } = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(dateKey) || Number.isNaN(Date.parse(dateKey)) || new Date(dateKey).toISOString().slice(0, 10) !== dateKey) {
    throw new Error("Invalid conversation date.");
  }
  const dayStartUtc = Date.parse(dateKey);
  const dayMs = 24 * 60 * 60 * 1000;
  const minMtimeMs = dayStartUtc - dayMs;
  // 本地日历日跨 UTC-12 到 UTC+14 最多对应相邻 3 个 ISO UTC 日期前缀；原始字节不含这 3 个前缀时跳过整文件 JSON/Zod 解析。
  const prevDateBytes = Buffer.from(utcDateKey(dayStartUtc - dayMs), "ascii");
  const curDateBytes = Buffer.from(dateKey, "ascii");
  const nextDateBytes = Buffer.from(utcDateKey(dayStartUtc + dayMs), "ascii");
  const files = await listAllSessionFiles(options.agentDir, options.signal);
  const perFile = await mapConcurrent(files, 8, async (sourcePath) => {
    options.signal?.throwIfAborted();
    const stat = await fs.stat(sourcePath).catch(() => undefined);
    if (!stat || stat.size === 0 || stat.mtimeMs < minMtimeMs) return undefined;
    const { bytes } = await readBoundSessionBytes(sourcePath);
    if (
      bytes.indexOf(curDateBytes) === -1
      && bytes.indexOf(prevDateBytes) === -1
      && bytes.indexOf(nextDateBytes) === -1
      && bytes.indexOf(unicodeEscapeBytes) === -1
    ) {
      return undefined;
    }
    const events = await readSessionEvents(sourcePath);
    const messages = events.flatMap(event => {
      if ((event.type !== "user_message" && event.type !== "assistant_message") || event.auditOnly || !event.time) return [];
      const time = new Date(event.time);
      const day = `${time.getFullYear()}-${String(time.getMonth() + 1).padStart(2, "0")}-${String(time.getDate()).padStart(2, "0")}`;
      if (day !== dateKey) return [];
      return [{ role: event.type === "user_message" ? "user" : "assistant", time: event.time,
        content: redactSecrets(event.type === "assistant_message" ? publicAssistantMessage(event.content) : event.content) }];
    });
    return messages.length ? { sessionId: sessionIdFromFile(sourcePath), sourcePath, messages } : undefined;
  });
  options.signal?.throwIfAborted();
  const conversations = perFile.filter((entry): entry is NonNullable<typeof entry> => entry !== undefined);
  return { dateKey, conversations };
}

export async function searchConversationHistory(
  index: Pick<SessionSearchIndex, "refreshAll" | "search" | "grep">,
  query: string,
  options: { limit?: number; literal?: boolean; sessionId?: string; sessionIds?: readonly string[]; signal?: AbortSignal } = {}
) {
  options.signal?.throwIfAborted();
  const normalized = query.trim();
  if (!normalized) throw new Error("History search requires a query.");
  // 字面检索按时间截取前 N 条，事后再按会话过滤会漏掉结果；它目前也没有按会话检索的入口。
  const sessionIds = options.sessionIds ?? (options.sessionId === undefined ? undefined : [options.sessionId]);
  if (options.literal && sessionIds !== undefined) throw new Error("Literal history search cannot be limited to one session.");
  await index.refreshAll({ maxAgeMs: sessionSearchRefreshMaxAgeMs, signal: options.signal });
  options.signal?.throwIfAborted();
  const hits = options.literal ? index.grep(normalized, options.limit) : index.search(normalized, { limit: options.limit ?? 8, sessionIds, signal: options.signal });
  options.signal?.throwIfAborted();
  return { query: normalized, hits };
}
