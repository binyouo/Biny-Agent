import type { Dialog, IpcMain, NativeTheme, Shell, SystemPreferences } from "electron";
import type { DesktopQuickChatSettings } from "../../protocol.js";

/** 桌面接口对窗口系统的全部要求，由 MyGo 适配器实现（src/desktop/bridge/windowPort.ts）。 */
export interface DesktopShell {
  ipc: Pick<IpcMain, "handle" | "on" | "removeHandler">;
  dialog: Pick<Dialog, "showOpenDialog" | "showSaveDialog" | "showMessageBox">;
  shell: Pick<Shell, "openExternal" | "openPath" | "showItemInFolder">;
  nativeTheme: Pick<NativeTheme, "themeSource" | "shouldUseDarkColors">;
  systemPreferences?: Pick<SystemPreferences, "isTrustedAccessibilityClient">;
}

/** 快速对话浮窗。窗口由界面进程绘制。 */
export interface QuickChatWindowController {
  isVisible(): boolean;
  isClickThrough(): boolean;
  show(): void;
  hide(): void;
  toggle(): void;
  focus(): void;
  focusInput(): void;
  close(): void;
  setClickThrough(enabled: boolean): void;
  send(channel: string, payload: unknown): void;
  applySettings(settings: DesktopQuickChatSettings): void;
  destroy(): void;
}
