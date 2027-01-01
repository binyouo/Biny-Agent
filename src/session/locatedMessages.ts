import type { FileHandle } from "node:fs/promises";
import type { AgentMessage } from "../agent/core/types.js";
import { readSessionEventLine, type SessionEvent, type SessionLinePosition } from "./events.js";
import { agentAssistantMessage, flatAssistantMessage, toolCallsMessage, toolResultMessage, userTextMessage } from "./replay.js";

/** 一条消息由会话文件的哪几行构成。toolCalls 可以有多行，其余恰好一行。 */
export interface LocatedSessionMessage {
  kind: "user" | "interrupted" | "agent" | "assistant" | "toolCalls" | "toolResult";
  sources: SessionLinePosition[];
  /** 不进消息的部分在 message.content 里的序号，只有 agent 会有。 */
  omitted: number[];
}

/** 一页消息，以及整个会话的消息数。 */
export interface SessionMessageSlice {
  total: number;
  messages: { id?: string; message: AgentMessage }[];
}

/**
 * 按来源行拼出一页消息，构造消息的函数与完整回放相同。位置来自另一个进程：
 * 不是一整行、事件与 kind 不符、或者拼出的消息在完整回放里不会出现，都抛出。
 */
export async function readLocatedMessages(handle: Pick<FileHandle, "read">, size: number, located: readonly LocatedSessionMessage[]): Promise<SessionMessageSlice["messages"]> {
  const messages: SessionMessageSlice["messages"] = [];
  // 一次还没有结果的调用会出现在几条消息里，同一行只读一次，总的读取量不超过文件大小。
  const read = new Map<number, SessionEvent>();
  for (const { kind, sources, omitted } of located) {
    const events: SessionEvent[] = [];
    for (const source of sources) {
      const event = read.get(source.offset) ?? await readSessionEventLine(handle, size, source);
      read.set(source.offset, event);
      events.push(event);
    }
    messages.push(locatedMessage(kind, events, omitted));
  }
  return messages;
}

function locatedMessage(kind: LocatedSessionMessage["kind"], events: readonly SessionEvent[], omitted: readonly number[]): { id?: string; message: AgentMessage } {
  const [event] = events;
  if (!event || kind !== "toolCalls" && events.length !== 1 || kind !== "agent" && omitted.length) throw new Error("A located message has the wrong shape.");
  if (events.some(source => "auditOnly" in source && source.auditOnly)) throw new Error("An audit event is not a message.");
  if (kind === "user" && event.type === "user_message") return { id: event.messageId, message: userTextMessage(event) };
  if (kind === "interrupted" && event.type === "turn_interrupted") return { message: userTextMessage(event) };
  if (kind === "assistant" && event.type === "assistant_message") return { id: event.messageId, message: withContent(flatAssistantMessage(event)) };
  if (kind === "agent" && event.type === "agent_message") {
    const { message, messageId: id } = event;
    if (message.role !== "assistant") {
      if (omitted.length) throw new Error("Only an assistant message can omit parts.");
      return { id, message };
    }
    if (omitted.some((part, index) => message.content[part]?.type !== "toolCall" || index > 0 && part <= omitted[index - 1]!)) throw new Error("An omitted part is not a tool call.");
    const skipped = new Set(omitted);
    return { id, message: withContent(agentAssistantMessage(message, (_part, index) => skipped.has(index))) };
  }
  if (kind === "toolCalls") {
    const calls = events.filter(source => source.type === "tool_call");
    if (calls.length === events.length && calls.every(call => call.toolCallId)) return { message: toolCallsMessage(calls) };
  }
  if (kind === "toolResult" && event.type === "tool_result" && event.toolCallId) return { message: toolResultMessage(event, event.toolCallId) };
  throw new Error("A located message does not match its event.");
}

function withContent<T extends AgentMessage>(message: T): T {
  if (!message.content.length) throw new Error("A located message is empty.");
  return message;
}
