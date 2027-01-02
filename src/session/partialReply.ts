import type { SessionEvent } from "./recorder.js";

// 带上 metadata 标记，类型收窄才不会把普通回答也排除掉。
type PartialReply = Extract<SessionEvent, { type: "assistant_message" }> & { metadata: { partial: true } };

/**
 * 停止或断线时已经显示、但没有生成完的正文。只用于还原界面：
 * 继续和重试会重新生成这一步，把半截回答放进模型上下文会让历史以助手消息结尾，无法继续请求。
 */
export function isPartialReply(event: SessionEvent): event is PartialReply {
  return event.type === "assistant_message" && event.metadata?.partial === true;
}
