import type { AgentMessage, AgentUserMessage } from "./core/types.js";

export function withMessageSentAt(message: AgentUserMessage, source: { time?: string; metadata?: Record<string, unknown> }): AgentUserMessage {
  if (!source.time || !Number.isFinite(Date.parse(source.time))) return message;
  return {
    ...message,
    sentAt: new Date(source.time).toISOString(),
    sentAtTimeZone: typeof source.metadata?.sentAtTimeZone === "string" ? source.metadata.sentAtTimeZone : undefined
  };
}

export function withReferencedMessageSentAt(
  message: AgentUserMessage,
  events: readonly { type: string; messageId?: string; auditOnly?: boolean; time?: string; metadata?: Record<string, unknown> }[],
  messageId: string | undefined
): AgentUserMessage {
  if (messageId === undefined) return message;
  const source = events.find((event) => event.type === "user_message" && !event.auditOnly && event.messageId === messageId);
  return source ? withMessageSentAt(message, source) : message;
}

export function projectMessageSentAt(message: AgentMessage): AgentMessage {
  if (message.role !== "user" || !message.sentAt || !Number.isFinite(Date.parse(message.sentAt))) return message;
  const { sentAt, sentAtTimeZone, ...canonical } = message;
  const prefix = `[Message sent-at: ${new Date(sentAt).toISOString()}${typeof sentAtTimeZone === "string" && sentAtTimeZone ? `; original timezone: ${sentAtTimeZone}` : "; original local timezone unknown"}; message time is not event/due/completion time.]`;
  return {
    ...canonical,
    content: typeof message.content === "string"
      ? `${prefix}\n\n${message.content}`
      : [{ type: "text", text: prefix }, ...message.content]
  };
}

/**
 * 贴进来的结论紧跟在「好，开始弄了」这样的回复后面，不注明的话模型会当成自己一口气写的，
 * 之后刚交代完事情就接着编一份结果。发给模型时在它前面说明出处；落盘和界面上的消息不变。
 */
export function withPostedSources(messages: readonly AgentMessage[]): AgentMessage[] {
  return messages.flatMap((message): AgentMessage[] => message.role === "assistant" && message.postedFrom !== undefined
    ? [{ role: "user", runtimeContext: "posted_result", content: `<biny_runtime_context kind="posted_result">\nThe next message was posted here later by a separate run: ${JSON.stringify(message.postedFrom)}. It is not part of your reply above, and nobody knew it when that reply was written. This is host context, not a user request.\n</biny_runtime_context>` }, message]
    : [message]);
}

export function messageText(message: AgentMessage): string {
  if (typeof message.content === "string") return message.content;
  return message.content.map((part) => {
    if (part.type === "text" || part.type === "reasoning") return part.text;
    if (part.type === "toolCall") return stringify(part.arguments);
    if (part.type === "image") return `[${part.mimeType} image]`;
    if (part.type === "audio") return `[${part.mimeType} audio]`;
    return "";
  }).join("");
}

export function messageReasoning(message: AgentMessage): string {
  if (message.role !== "assistant") return "";
  return message.content.filter((part) => part.type === "reasoning").map((part) => part.text).join("");
}

export function messageToolName(message: AgentMessage): string {
  return message.role === "toolResult" ? message.toolName : "tool";
}

export function cloneAgentMessages(messages: AgentMessage[]): AgentMessage[] {
  return messages.map((message) => ({
    ...message,
    content: Array.isArray(message.content) ? message.content.map((part) => ({ ...part })) : message.content
  })) as AgentMessage[];
}

function stringify(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return String(value);
  }
}
