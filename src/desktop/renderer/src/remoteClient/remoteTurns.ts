import type { TimelineTurn } from "../sessionTimeline.js";

/** 推送的回合按 id 替换；落盘后 id 可能变化，按用户消息 id 识别同一回合。 */
export function mergeRemoteTurn(turns: TimelineTurn[], turn: TimelineTurn): TimelineTurn[] {
  const index = turns.findIndex(item => item.id === turn.id || (turn.userMessageId !== undefined && item.userMessageId === turn.userMessageId));
  if (index < 0) return [...turns, turn];
  const next = [...turns];
  next[index] = turn;
  return next;
}
