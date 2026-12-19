/** 用户是否正在主对话里打字；只给头像用，单独放开，打字时不重渲染整个界面。 */
const typingHoldMs = 4_000;
const typingListeners = new Set<() => void>();
let typingTimer: ReturnType<typeof setTimeout> | undefined;
export const isPersonalTyping = (): boolean => typingTimer !== undefined;
const notifyTyping = (): void => { for (const listener of typingListeners) listener(); };

/** 正在主对话里打字：人物低头听着，停下几秒后恢复。 */
export function notePersonalTyping(): void {
  const started = typingTimer === undefined;
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => { typingTimer = undefined; notifyTyping(); }, typingHoldMs);
  if (started) notifyTyping();
}

export function subscribePersonalTyping(listener: () => void): () => void {
  typingListeners.add(listener);
  return () => { typingListeners.delete(listener); };
}
