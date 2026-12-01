import type { TimelineTurn } from "../sessionTimeline.js";

export function mergeRemoteTurn(turns: TimelineTurn[], turn: TimelineTurn): TimelineTurn[] {
  const index = turns.findIndex(item => item.id === turn.id || (turn.userMessageId !== undefined && item.userMessageId === turn.userMessageId));
  if (index < 0) return [...turns, turn];
  const next = [...turns];
  next[index] = turn;
  return next;
}
