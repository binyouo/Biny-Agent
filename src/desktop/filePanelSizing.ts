export const DEFAULT_FILE_PANEL_WIDTH = 460;
export const MIN_FILE_PANEL_WIDTH = 300;
/** 只拦截异常的持久化值；实际上限由窗口宽度决定。 */
export const MAX_FILE_PANEL_WIDTH = 4096;

const MIN_CONVERSATION_WIDTH = 360;
/** 左侧栏收起时，窗口按钮与浮动操作仍占用的左侧宽度。 */
const COLLAPSED_SIDEBAR_RESERVE = 190;

export function clampStoredFilePanelWidth(width: number): number {
  return Math.min(MAX_FILE_PANEL_WIDTH, Math.max(MIN_FILE_PANEL_WIDTH, Math.round(width)));
}

export function filePanelMaxWidth(appWidth: number, sidebarWidth = 0): number {
  const leftReserve = sidebarWidth > 0 ? sidebarWidth : COLLAPSED_SIDEBAR_RESERVE;
  return Math.max(Math.min(MIN_FILE_PANEL_WIDTH, appWidth), Math.floor(appWidth - leftReserve - MIN_CONVERSATION_WIDTH));
}

/** 按应用外壳和左侧栏的实际流宽度收敛面板；检查器始终和对话区并排。 */
export function clampFilePanelWidth(width: number, appWidth: number, sidebarWidth = 0): number {
  const maximumWidth = filePanelMaxWidth(appWidth, sidebarWidth);
  return Math.min(maximumWidth, Math.max(MIN_FILE_PANEL_WIDTH, Math.round(width)));
}
