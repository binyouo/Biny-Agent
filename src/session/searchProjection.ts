import { tokenizeMemoryText } from "../agent/context/memoryFormat.js";
import { parseSessionEvents, type SessionEvent } from "./events.js";
import { maxSessionEventLineBytes } from "./limits.js";
import { publicAssistantMessage } from "./publicMessage.js";
import { isQueuedMessageReceipt } from "./queuedMessages.js";

/** 一条要写入搜索索引的消息。tokens 是写库前的形状：分词结果用一个空格连接。 */
export interface SessionSearchProjectedMessage {
  messageId?: string;
  role: "user" | "assistant";
  time?: string;
  content: string;
  tokens: string;
}

/** line 是这条消息在这一批里的行号，从 1 开始，空行和无效行也占行号。 */
export interface SessionSearchProjectionRow extends SessionSearchProjectedMessage {
  line: number;
}

/**
 * 会话文件的一行（不含换行符）对应的索引内容；空行、损坏的行、不是用户或助手消息的事件、
 * 排队回执和清理后没有正文的消息都返回 undefined。
 * 这是索引的纯计算段，契约见 tests/fixtures/go-contract/search-projection/README.txt，改动行为时两端一起改。
 */
export function projectSessionSearchLine(line: Buffer): SessionSearchProjectedMessage | undefined {
  const trimmed = line.toString("utf8").trim();
  if (!trimmed) return undefined;
  let event: SessionEvent | undefined;
  try {
    [event] = parseSessionEvents(trimmed);
  } catch {
    return undefined;
  }
  if (event?.type !== "user_message" && event?.type !== "assistant_message" || isQueuedMessageReceipt(event)) return undefined;
  const content = event.type === "assistant_message" ? publicAssistantMessage(event.content) : event.content;
  if (!content.trim()) return undefined;
  return {
    ...(event.messageId === undefined ? {} : { messageId: event.messageId }),
    role: event.type === "user_message" ? "user" : "assistant",
    ...(event.time === undefined ? {} : { time: event.time }),
    content,
    tokens: tokenizeMemoryText(content, maxSessionEventLineBytes).join(" ")
  };
}

/**
 * 一批完整的行对应的索引内容。只处理以 LF 结尾的行，最后一个 LF 之后的字节还不是完整的行，不处理。
 * 超过单行上限的行与索引读取文件时一样跳过。
 */
export function projectSessionSearchBatch(bytes: Buffer): { rows: SessionSearchProjectionRow[] } {
  const rows: SessionSearchProjectionRow[] = [];
  let line = 0;
  let start = 0;
  for (let newline = bytes.indexOf(0x0a, start); newline !== -1; newline = bytes.indexOf(0x0a, start)) {
    line += 1;
    const message = newline - start > maxSessionEventLineBytes ? undefined : projectSessionSearchLine(bytes.subarray(start, newline));
    if (message) rows.push({ line, ...message });
    start = newline + 1;
  }
  return { rows };
}
