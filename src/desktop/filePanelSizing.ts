export const DEFAULT_FILE_PANEL_WIDTH = 460;
export const MIN_FILE_PANEL_WIDTH = 320;
export const MAX_FILE_PANEL_WIDTH = 720;

const MIN_CONVERSATION_WIDTH = 320;

export function clampStoredFilePanelWidth(width: number): number {
  return Math.min(MAX_FILE_PANEL_WIDTH, Math.max(MIN_FILE_PANEL_WIDTH, Math.round(width)));
}

export function clampFilePanelWidth(width: number, appWidth: number, sidebarWidth = 0): number {
  const workspaceWidth = Math.max(0, appWidth - sidebarWidth);
  const availableWidth = Math.max(MIN_FILE_PANEL_WIDTH, Math.floor(workspaceWidth - MIN_CONVERSATION_WIDTH));
  const maximumWidth = Math.min(MAX_FILE_PANEL_WIDTH, availableWidth);
  return Math.min(maximumWidth, Math.max(MIN_FILE_PANEL_WIDTH, Math.round(width)));
}
