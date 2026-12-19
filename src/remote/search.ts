/** 手机的全局搜索：在手机看得到的对话里找标题和消息内容，消息用本机的会话检索索引。 */
import { SessionSearchIndex } from "../session/searchIndex.js";
import { searchConversationHistory } from "../session/searchHistory.js";
import { redactSecrets } from "../utils/secrets.js";
import { timelineExcerpt } from "./timeline.js";
import type { RemoteSessionItem } from "./api.js";

const maxSessions = 20;
const maxMessages = 60;

export interface RemoteMessageMatch {
  session: RemoteSessionItem;
  /** 命中的消息；很早的记录没有 ID，手机只打开那条对话。 */
  messageId?: string;
  role: "user" | "assistant";
  excerpt: string;
  time?: string;
}
export interface RemoteSearchResult { sessions: RemoteSessionItem[]; messages: RemoteMessageMatch[] }

export interface RemoteSearch {
  find(query: string, visible: readonly RemoteSessionItem[]): Promise<RemoteSearchResult>;
  close(): Promise<void>;
}

export function createRemoteSearch(): RemoteSearch {
  let index: SessionSearchIndex | undefined;
  return {
    async find(query, visible) {
      const terms = query.toLowerCase().split(/\s+/u).filter(Boolean);
      const sessions = visible.filter(item => {
        const label = `${item.title} ${item.projectName}`.toLowerCase();
        return terms.every(term => label.includes(term));
      }).slice(0, maxSessions);
      const byId = new Map(visible.map(item => [item.id, item]));
      index ??= new SessionSearchIndex();
      const { hits } = await searchConversationHistory(index, query, { limit: maxMessages, sessionIds: [...byId.keys()] });
      const messages = hits.flatMap(hit => {
        const session = byId.get(hit.sessionId);
        if (!session) return [];
        const text = redactSecrets(hit.excerpt);
        const at = Math.max(...terms.map(term => text.toLowerCase().indexOf(term)));
        // 命中的是被遮住的内容时不返回，不能靠搜索试出来。
        if (at < 0 && text !== hit.excerpt) return [];
        return [{ session, messageId: hit.messageId, role: hit.role, excerpt: timelineExcerpt(text, Math.max(0, at), query.length), time: hit.time }];
      });
      return { sessions, messages };
    },
    async close() { await index?.close(); }
  };
}
