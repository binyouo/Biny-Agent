import type { IpcMain, IpcMainInvokeEvent } from "electron";
import type { AppshotEvent } from "../../../computer/appshotsProtocol.js";

/** 独立的原生窗口只通过私有管道调用服务，不向 Electron 网页注册处理函数。 */
export interface NativeServicePort {
  ipc: Pick<IpcMain, "handle" | "removeHandler">;
  event: IpcMainInvokeEvent;
  navigate(target: { sessionId?: string; projectId?: string; revealBrowser?: boolean }): void;
  appshot(event: AppshotEvent): void;
  show(visible: boolean): Promise<void>;
}
