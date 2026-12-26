/**
 * 一条回复之后新增和删除的长期记忆。提取在回复结束后进行，结果追加成一条 message_metadata，
 * 键为 createdMemories 与 deletedMemories；用到的记忆在回复自己的 metadata 里，不在这里。
 */
export interface MessageMemories {
  created: string[];
  deleted: string[];
}

function contents(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    const content = typeof item === "object" && item !== null ? (item as { content?: unknown }).content : undefined;
    return typeof content === "string" && content.trim() ? [content.trim()] : [];
  });
}

/** 会话事件里每条回复改动过的记忆，没有改动的回复不列出。 */
export function messageMemories(events: ReadonlyArray<{ type: string; messageId?: string; metadata?: Record<string, unknown> }>): Map<string, MessageMemories> {
  const memories = new Map<string, MessageMemories>();
  for (const event of events) {
    if (event.type !== "message_metadata" || !event.messageId || !event.metadata) continue;
    const created = contents(event.metadata.createdMemories);
    const deleted = contents(event.metadata.deletedMemories);
    if (created.length || deleted.length) memories.set(event.messageId, { created, deleted });
  }
  return memories;
}
