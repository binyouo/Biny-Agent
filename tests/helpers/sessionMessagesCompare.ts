import { parseSessionEvents, type SessionEvent } from "../../src/session/events.js";
import { pageStart, sessionMessagesPage, type SessionMessagesOptions } from "../../src/session/inspection.js";
import { readLocatedMessages } from "../../src/session/locatedMessages.js";
import { replaySessionEvents, type SessionReplay } from "../../src/session/replay.js";
import { createToolOperationId } from "../../src/tools/types.js";
import { maxMessagesNesting, type LocatedPage } from "./sessionMessagesReference.js";
import { expectedSummaryRefusal } from "./sessionSummaryRefusal.js";

/** events 是文件里的顺序；replay.events 里恢复的结果已经移到调用后面。 */
export type Replayed = { replay: SessionReplay; events: readonly SessionEvent[] } | { error: string };
export function replayBytes(bytes: Buffer): Replayed {
  try {
    const events = parseSessionEvents(bytes.toString("utf8"));
    return { replay: replaySessionEvents(events, { includeCompactedMessages: true }), events };
  } catch (error) { return { error: (error as Error).message }; }
}

/**
 * 独立的拒绝判断：不看参考实现的规则，由完整回放的结果推出该不该拒绝。
 * 完整回放报错的都要拒绝；补出了结果的有未完成的调用。只有两种情形 Go 比 TypeScript 严，另外从事件里找。
 */
export function expectedMessagesRefusal(bytes: Buffer, replayed: Replayed): string | undefined {
  const byFile = expectedSummaryRefusal(bytes, maxMessagesNesting);
  if (byFile) return byFile;
  if ("error" in replayed || isStricter(replayed.events)) return "unsupported_invalid_history";
  return replayed.replay.recoveredToolResults.length ? "unsupported_open_tool_call" : undefined;
}

/**
 * 同一次调用有两处 change：TypeScript 比较内容，相同时接受。
 * 已经出现过的调用先由结果标成丢弃，之后第一次出现的 tool_execution 恰好用了 TypeScript 的默认操作编号：TypeScript 接受，Go 不算这个编号。
 */
function isStricter(events: readonly SessionEvent[]): boolean {
  // 结果只对已经出现的调用起作用：更早的丢弃不算，之后的 tool_execution 是一次新的调用。
  const known = new Set<string>();
  const executed = new Set<string>();
  const discarded = new Set<string>();
  for (const event of events) {
    if (event.type === "tool_call" && !event.auditOnly && event.toolCallId) known.add(event.toolCallId);
    if (event.type === "agent_message" && event.message.role === "assistant") for (const part of event.message.content) if (part.type === "toolCall") known.add(part.id);
    if (event.type === "tool_result" && event.toolCallId && known.has(event.toolCallId) && event.executionStatus === "cancelled" && (event.result as { status?: unknown } | null | undefined)?.status === "skipped") discarded.add(event.toolCallId);
    if (event.type !== "tool_execution") continue;
    if (discarded.has(event.toolCallId) && !executed.has(event.toolCallId) && event.operationId === createToolOperationId("replay", event.toolCallId)) return true;
    known.add(event.toolCallId);
    executed.add(event.toolCallId);
  }
  const changed = events.flatMap(event => event.type === "tool_execution" && event.change ? [event.toolCallId] : []);
  return new Set(changed).size < changed.length;
}

/** 现有分页的 JSON。 */
export function replayedPage(replay: SessionReplay, options: SessionMessagesOptions): string {
  const start = pageStart(replay.messages.length, options);
  return pageJson(() => sessionMessagesPage("s", options, { total: replay.messages.length, messages: replay.messages.slice(start, start + options.limit).map((message, index) => ({ id: replay.messageReferences[start + index]!.id, message })) }));
}

/** 按来源行拼出的分页的 JSON。 */
export async function assembledPage(bytes: Buffer, located: LocatedPage, options: SessionMessagesOptions): Promise<string> {
  const messages = await readLocatedMessages(bufferHandle(bytes), bytes.length, located.messages);
  return pageJson(() => sessionMessagesPage("s", options, { total: located.total, messages }));
}

const pageJson = (page: () => unknown) => { try { return JSON.stringify(page()); } catch (error) { return `error: ${(error as Error).message}`; } };

/** 只有 read 的句柄，不必为每份随机文件写盘。 */
function bufferHandle(bytes: Buffer): Parameters<typeof readLocatedMessages>[0] {
  const read = async (target: Buffer, offset: number, length: number, position: number) => await Promise.resolve({ bytesRead: bytes.copy(target, offset, position, position + length), buffer: target });
  return { read } as unknown as Parameters<typeof readLocatedMessages>[0];
}
