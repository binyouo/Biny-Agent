import type { AgentMessage, AgentUserMessage } from "../core/types.js";

export function emotionSnapshotFromPrompt(prompt: string): string | undefined {
  return prompt.match(/Current state:\n([\s\S]*?)\n+HOW TO USE/u)?.[1]?.trim();
}

export function withEmotionHistory(message: AgentUserMessage, snapshot: string): AgentUserMessage {
  const originalContent = message.originalContent ?? message.content;
  const prefix = `<biny_emotion_history>\nYour emotional state during this past exchange:\n${snapshot}\n</biny_emotion_history>`;
  const content = typeof originalContent === "string"
    ? `${prefix}\n\n${originalContent}`
    : [{ type: "text" as const, text: prefix }, ...originalContent];
  return { ...message, content, originalContent, emotionSnapshot: snapshot };
}

export function retainEmotionHistory(messages: AgentMessage[]): AgentMessage[] {
  return messages.map(message => {
    if (message.role !== "user") return message;
    if (message.originalContent !== undefined || message.runtimeContext) return message;
    if (message.emotionSnapshot) return withEmotionHistory(message, message.emotionSnapshot);
    return message;
  });
}

/**
 * 关闭拟人陪伴后发给模型的样子：去掉以前带上的情绪内容，纯情绪消息返回 undefined。
 * 只生成请求视图，会话记录和内存历史不变；结果只取决于消息本身，同一段历史每次得到相同的缓存前缀。
 */
export function withoutEmotion(message: AgentMessage): AgentMessage | undefined {
  if (message.role !== "user") return message;
  if (message.runtimeContext === "emotion") return undefined;
  const { content, originalContent } = message;
  if (originalContent === undefined) return message.emotionSnapshot === undefined ? message : { ...message, emotionSnapshot: undefined };
  const text = firstText(content);
  if (text.startsWith("<biny_emotion_history>\n")) return { ...message, content: originalContent, emotionSnapshot: undefined };
  // 只在宿主加的前缀里找，用户原文出现同样的标记时保留。
  const original = firstText(originalContent);
  const prefix = text.endsWith(original) ? text.slice(0, text.length - original.length) : "";
  const kept = prefix.replace(/<!-- biny-emotion:start -->\n[\s\S]*?\n<!-- biny-emotion:end -->\n*/u, "") + text.slice(prefix.length);
  return {
    ...message,
    content: typeof content === "string" ? kept : content.map((part, index) => index === 0 && part.type === "text" ? { ...part, text: kept } : part),
    emotionSnapshot: undefined
  };
}

function firstText(content: AgentUserMessage["content"]): string {
  if (typeof content === "string") return content;
  return content[0]?.type === "text" ? content[0].text : "";
}
