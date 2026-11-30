export const DEFAULT_SIDEBAR_WIDTH = 260;
export const MIN_SIDEBAR_WIDTH = 200;
export const MAX_SIDEBAR_WIDTH = 400;
export const SIDEBAR_RAIL_WIDTH = 78;
export const SIDEBAR_TRANSITION_MS = 500;
export const SIDEBAR_CONTENT_FADE_MS = SIDEBAR_TRANSITION_MS;
export const SIDEBAR_PEEK_OPEN_DELAY_MS = 120;
export const SIDEBAR_PEEK_LEAVE_GRACE_MS = 160;
export const SIDEBAR_PEEK_CLOSE_MS = 200;
export const SIDEBAR_PEEK_PINNING_MS = SIDEBAR_TRANSITION_MS;

export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return DEFAULT_SIDEBAR_WIDTH;
  return Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, Math.round(width)));
}
