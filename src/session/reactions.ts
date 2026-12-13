/**
 * 消息上的表情回应。你和 Biny 都能给任何一条消息加表情：每条最多 12 个，同一个表情只算一次；
 * 你能删任何一个，Biny 只能删自己加的。回执表情（默认 👀）也是 Biny 加的一个回应。
 *
 * 存法：会话里追加一条 message_metadata，metadata.reactions 是这条消息当前的完整列表，以最后一条为准。
 * 不新增会话事件类型，旧版本读到时只当作一条不认识的元数据跳过。纯函数，渲染层和手机端也用。
 */

export interface MessageReaction {
  emoji: string;
  by: "user" | "assistant";
}

export const messageReactionLimit = 12;

/** 表情库：前 13 个有用途说明，后 7 个没有。消息下方「添加回应」从这里选。 */
export const reactionLibrary: ReadonlyArray<{ emoji: string; meaning?: string }> = [
  { emoji: "😂", meaning: "好笑" }, { emoji: "🤣", meaning: "笑翻" }, { emoji: "🔥", meaning: "厉害" }, { emoji: "❤️", meaning: "暖心" },
  { emoji: "👍", meaning: "同意、支持" }, { emoji: "😢", meaning: "难过、同情" }, { emoji: "😮", meaning: "意外" }, { emoji: "🥺", meaning: "可爱、感动" },
  { emoji: "💪", meaning: "鼓励" }, { emoji: "🎉", meaning: "庆祝" }, { emoji: "👀", meaning: "好奇" }, { emoji: "😏", meaning: "调侃" },
  { emoji: "🤔", meaning: "值得想想" },
  { emoji: "😆" }, { emoji: "🥰" }, { emoji: "💕" }, { emoji: "💯" }, { emoji: "😔" }, { emoji: "🥳" }, { emoji: "👏" }
];

// 一个表情符号，可带变体选择符、肤色和零宽连接的组合（如 ❤️、👍🏻、🧑‍💻）；不收文字。
const emojiPart = String.raw`(?:\p{Emoji_Modifier_Base}\ufe0f?\p{Emoji_Modifier}|\p{Extended_Pictographic}\ufe0f?)`;
const emojiPattern = new RegExp(String.raw`^(?:${emojiPart}(?:\u200d${emojiPart})*|\p{Regional_Indicator}{2}|[0-9#*]\ufe0f?\u20e3)$`, "u");

export function isReactionEmoji(value: string): boolean {
  return value.length <= 16 && emojiPattern.test(value);
}

/**
 * 加或删一个表情，返回新的列表；不允许的操作抛错。
 * 加一个已经有的表情不改变什么；满 12 个时不能再加；Biny 删不了你加的。
 */
export function applyReaction(current: readonly MessageReaction[], change: { emoji: string; by: "user" | "assistant"; remove?: boolean }): MessageReaction[] {
  if (!isReactionEmoji(change.emoji)) throw new Error("A reaction must be a single emoji.");
  const existing = current.find(reaction => reaction.emoji === change.emoji);
  if (change.remove) {
    if (!existing) return [...current];
    if (change.by === "assistant" && existing.by !== "assistant") throw new Error("Biny can only remove its own reactions.");
    return current.filter(reaction => reaction.emoji !== change.emoji);
  }
  if (existing) return [...current];
  if (current.length >= messageReactionLimit) throw new Error(`A message can have at most ${String(messageReactionLimit)} reactions.`);
  return [...current, { emoji: change.emoji, by: change.by }];
}

/** 从一条 message_metadata 的 metadata 里读出表情列表；不是表情记录时返回 undefined。 */
export function reactionsFromMetadata(metadata: Record<string, unknown>): MessageReaction[] | undefined {
  const value = metadata.reactions;
  if (!Array.isArray(value)) return undefined;
  const reactions = new Map<string, MessageReaction>();
  for (const item of value) {
    if (typeof item !== "object" || item === null) continue;
    const { emoji, by } = item as { emoji?: unknown; by?: unknown };
    if (typeof emoji !== "string" || !isReactionEmoji(emoji) || (by !== "user" && by !== "assistant")) continue;
    // 重复记录只占一个位置。归属冲突时保留用户的回应，避免助手误删。
    const existing = reactions.get(emoji);
    if (existing ? by === "user" : reactions.size < messageReactionLimit) reactions.set(emoji, { emoji, by });
  }
  return [...reactions.values()];
}

/** 会话事件里每条消息当前的表情，后写的覆盖先写的。 */
export function messageReactions(events: ReadonlyArray<{ type: string; messageId?: string; metadata?: Record<string, unknown> }>): Map<string, MessageReaction[]> {
  const reactions = new Map<string, MessageReaction[]>();
  for (const event of events) {
    if (event.type !== "message_metadata" || !event.messageId || !event.metadata) continue;
    const list = reactionsFromMetadata(event.metadata);
    if (list) reactions.set(event.messageId, list);
  }
  return reactions;
}
