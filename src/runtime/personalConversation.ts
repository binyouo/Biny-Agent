/** 把主对话最近说过的话整理成一行一句的文字，给例行检查、忙时短回复和性格成长当参考。只有对话，不含工具结果。 */
import { publicAssistantMessage, publicUserMessage } from "../session/publicMessage.js";
import type { SessionEvent } from "../session/recorder.js";
import { redactSecrets } from "../utils/secrets.js";

export function personalConversationLines(events: readonly SessionEvent[], limits: { messages: number; characters: number; perMessage: number }): string[] {
  const messages = events.flatMap(event => {
    if ((event.type !== "user_message" && event.type !== "assistant_message") || event.auditOnly) return [];
    // 旧版例行检查和后台回报的提示词也记成了用户消息，它们不是用户说的话。
    if (event.type === "user_message" && event.metadata?.source === "auto") return [];
    const text = (event.type === "user_message" ? publicUserMessage(event.content) : publicAssistantMessage(event.content)).trim();
    if (!text) return [];
    const clipped = text.length > limits.perMessage ? `${text.slice(0, limits.perMessage)}…` : text;
    return [`[${localTime(event.time)}] ${event.type === "user_message" ? "user" : "you"}: ${redactSecrets(clipped)}`];
  });
  const kept: string[] = [];
  let used = 0;
  for (const line of messages.slice(-limits.messages).reverse()) {
    if (used + line.length > limits.characters) break;
    kept.unshift(line);
    used += line.length;
  }
  return kept;
}

export function localTime(value: string | undefined): string {
  if (!value) return "unknown time";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "unknown time";
  const pad = (part: number): string => String(part).padStart(2, "0");
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
