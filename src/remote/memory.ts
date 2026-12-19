/** 手机的记忆页：列出、查找和修改电脑上的长期记忆。内容先脱敏，来源对话只给手机看得到的。 */
import type { MemoryEntry } from "../agent/context/memoryTypes.js";
import { redactSecrets } from "../utils/secrets.js";
import type { RemoteSessionItem } from "./api.js";

export type RemoteMemoryEntry = Pick<MemoryEntry, "id" | "content" | "source" | "durability" | "updatedAt" | "archivedAt" | "threadId" | "messageId">;
export type RemoteMemoryChange = { action: "add"; content: string } | { action: "update"; id: string; content: string } | { action: "archive" | "restore" | "delete"; id: string };

export interface RemoteMemoryStore {
  entries(archived: boolean, offset: number, limit: number): Promise<{ entries: RemoteMemoryEntry[]; total: number }>;
  /** 语义检索命中的记忆 ID，最相关的在前；没有配置向量模型时会失败。 */
  similar(query: string): Promise<string[]>;
  clear?(): Promise<void>;
  change(change: RemoteMemoryChange): Promise<void>;
}

export interface RemoteMemoryItem {
  id: string;
  content: string;
  manual: boolean;
  temporary: boolean;
  archived?: true;
  updatedAt: string;
  /** 正文有内容被遮住；手机不能改，保存会把遮住后的文字写回去。 */
  redacted?: true;
  /** 从哪条对话记下的，以及是哪条消息；那条对话已经删除时没有。 */
  session?: RemoteSessionItem;
  messageId?: string;
}

export const remoteMemoryPageSize = 50;
const maxMatches = 50;
const scanPageSize = 1_000;
/** 语义检索要先算向量，可能很慢；等这么久还没有结果就只返回文字匹配的。 */
const similarMs = 4_000;

export function remoteMemoryItem(entry: RemoteMemoryEntry, sessions: ReadonlyMap<string, RemoteSessionItem>): RemoteMemoryItem {
  const content = redactSecrets(entry.content);
  const session = entry.threadId === undefined ? undefined : sessions.get(entry.threadId);
  return { id: entry.id, content, manual: entry.source === "manual", temporary: entry.durability === "temporary", updatedAt: entry.updatedAt,
    archived: entry.archivedAt === undefined ? undefined : true, redacted: content === entry.content ? undefined : true, session, messageId: session && entry.messageId };
}

/** 文字包含全部关键词的在前，语义相近的接在后面；语义检索不可用时只有前者。 */
export async function searchRemoteMemory(store: RemoteMemoryStore, query: string): Promise<RemoteMemoryEntry[]> {
  const similar = within(store.similar(query), similarMs).catch(() => []);
  const all: RemoteMemoryEntry[] = [];
  for (;;) {
    const page = await store.entries(false, all.length, scanPageSize);
    all.push(...page.entries);
    if (page.entries.length === 0 || all.length >= page.total) break;
  }
  const terms = query.toLowerCase().split(/\s+/u).filter(Boolean);
  // 在脱敏后的文字里找：被遮住的内容不能靠搜索试出来。
  const matched = all.filter(entry => { const text = redactSecrets(entry.content).toLowerCase(); return terms.every(term => text.includes(term)); });
  const found = new Map(matched.map(entry => [entry.id, entry]));
  const byId = new Map(all.map(entry => [entry.id, entry]));
  for (const id of await similar) {
    const entry = byId.get(id);
    if (entry) found.set(id, entry);
  }
  return [...found.values()].slice(0, maxMatches);
}

async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => { reject(new Error("Timed out.")); }, ms); })])
    .finally(() => { clearTimeout(timer); });
}
