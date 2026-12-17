import { powerMonitor } from "electron";
import type { AgentConfigStore } from "../../config/store.js";
import { createAppshotsService } from "../electron/main/appshotsService.js";
import { createComputerUseService } from "../electron/main/computerUseService.js";
import type { DesktopBrowserService } from "../electron/main/DesktopBrowserService.js";
import type { DesktopProjectService } from "../electron/main/DesktopProjectService.js";
import type { NativeServicePort } from "../electron/main/nativeServicePort.js";

// 只由随包的 Electron 辅助进程加载。两项服务复用原版控制器、授权和 Swift 进程管理。
export async function attachNativeServices(port: NativeServicePort, browser: DesktopBrowserService,
  projects: DesktopProjectService, store: AgentConfigStore, ready: () => Promise<void>) {
  const computer = await createComputerUseService(browser, () => undefined, ready, store, undefined, port);
  const shots = await createAppshotsService(store, projects, () => undefined, port).catch(async (error: unknown) => {
    await computer.close();
    throw error;
  });
  const pause = (): void => {
    if (computer.controller.status().state !== "disabled") computer.controller.control("pause");
  };
  powerMonitor.on("lock-screen", pause);
  powerMonitor.on("suspend", pause);
  return {
    release: (sessionId: string) => computer.controller.release(sessionId),
    async close() {
      powerMonitor.off("lock-screen", pause);
      powerMonitor.off("suspend", pause);
      try { await shots.close(); } finally { await computer.close(); }
    }
  };
}
