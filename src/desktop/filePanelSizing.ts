export const DEFAULT_FILE_PANEL_WIDTH = 460;
export const MIN_FILE_PANEL_WIDTH = 300;
export const MAX_FILE_PANEL_WIDTH = 4096;

const MIN_CONVERSATION_WIDTH = 360;
const COLLAPSED_SIDEBAR_RESERVE = 190;

export function clampStoredFilePanelWidth(width: number): number {
  return Math.min(MAX_FILE_PANEL_WIDTH, Math.max(MIN_FILE_PANEL_WIDTH, Math.round(width)));
}

export function filePanelMaxWidth(appWidth: number, sidebarWidth = 0): number {
  const leftReserve = sidebarWidth > 0 ? sidebarWidth : COLLAPSED_SIDEBAR_RESERVE;
  return Math.max(Math.min(MIN_FILE_PANEL_WIDTH, appWidth), Math.floor(appWidth - leftReserve - MIN_CONVERSATION_WIDTH));
}

export function clampFilePanelWidth(width: number, appWidth: number, sidebarWidth = 0): number {
  const maximumWidth = filePanelMaxWidth(appWidth, sidebarWidth);
  return Math.min(maximumWidth, Math.max(MIN_FILE_PANEL_WIDTH, Math.round(width)));
}
