/** 本地会话里消息表情的读取与修改；MessageReactions 从这里取。 */
import { createContext, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { messageReactions, type MessageReaction } from "../../../../../session/reactions.js";
import type { SessionEvent } from "../../../../../session/recorder.js";

export interface ReactionsContextValue {
  reactions: ReadonlyMap<string, MessageReaction[]>;
  react(messageId: string, emoji: string, remove: boolean): void;
}

export const ReactionsContext = createContext<ReactionsContextValue | undefined>(undefined);

/** 会话里的表情：历史事件里的加上这次打开后实时收到的。换会话时清空实时部分。 */
export function useMessageReactions(enabled: boolean, projectId: string | undefined, sessionId: string | undefined, events: SessionEvent[] | undefined, onError: (error: unknown) => void): ReactionsContextValue | undefined {
  const [live, setLive] = useState<{ key: string; reactions: ReadonlyMap<string, MessageReaction[]> }>();
  // 切换会话、收到 Host 推送或再次操作后，旧请求的回包不能覆盖较新的回应。
  const pending = useRef(new Map<string, symbol>());
  const key = `${projectId ?? ""}\0${sessionId ?? ""}`;
  const stored = useMemo(() => enabled && events ? messageReactions(events) : new Map<string, MessageReaction[]>(), [enabled, events]);
  const apply = useCallback((messageId: string, reactions: MessageReaction[]): void => {
    setLive(previous => {
      const next = new Map(previous?.key === key ? previous.reactions : []);
      next.set(messageId, reactions);
      return { key, reactions: next };
    });
  }, [key]);
  useEffect(() => {
    pending.current.clear();
    if (!enabled || !sessionId) return;
    return window.biny.onAgentEvent((envelope) => {
      const event = envelope.event;
      if (envelope.projectId === projectId && event?.type === "message.reactions" && event.sessionId === sessionId) {
        pending.current.delete(event.messageId);
        apply(event.messageId, event.reactions);
      }
    });
  }, [apply, enabled, projectId, sessionId]);
  // 加载更早的消息也会换 events 数组，不能清掉尚未进入历史快照的实时回应。
  useEffect(() => { setLive(undefined); }, [key]);
  const react = useCallback((messageId: string, emoji: string, remove: boolean): void => {
    if (!projectId || !sessionId) return;
    const request = Symbol();
    pending.current.set(messageId, request);
    void window.biny.messageReact(projectId, sessionId, messageId, emoji, remove).then(reactions => {
      if (pending.current.get(messageId) === request) apply(messageId, reactions);
    }).catch(error => {
      if (pending.current.get(messageId) === request) onError(error);
    }).finally(() => {
      if (pending.current.get(messageId) === request) pending.current.delete(messageId);
    });
  }, [apply, onError, projectId, sessionId]);
  return useMemo(() => {
    if (!enabled) return undefined;
    const merged = new Map(stored);
    if (live?.key === key) for (const [messageId, reactions] of live.reactions) merged.set(messageId, reactions);
    return { reactions: merged, react };
  }, [enabled, key, live, react, stored]);
}
