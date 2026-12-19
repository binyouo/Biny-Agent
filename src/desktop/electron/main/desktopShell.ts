import type { Dialog, IpcMain, NativeTheme, Shell, SystemPreferences } from "electron";

/**
 * 桌面接口对窗口系统的全部要求。Electron 直接传入自己的模块；
 * 原生窗口的适配器实现同一组方法，两种界面因此共用同一份接口处理。
 */
export interface DesktopShell {
  ipc: Pick<IpcMain, "handle" | "on" | "removeHandler">;
  dialog: Pick<Dialog, "showOpenDialog" | "showSaveDialog" | "showMessageBox">;
  shell: Pick<Shell, "openExternal" | "openPath" | "showItemInFolder">;
  nativeTheme: Pick<NativeTheme, "themeSource" | "shouldUseDarkColors">;
  systemPreferences?: Pick<SystemPreferences, "isTrustedAccessibilityClient">;
}
