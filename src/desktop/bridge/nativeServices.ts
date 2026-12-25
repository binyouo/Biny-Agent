import { powerMonitor } from "electron";
import type { RemoteScreenHost } from "../../remote/screen.js";
import type { AgentConfigStore } from "../../config/store.js";
import type { ActivityRecorderService } from "../electron/main/ActivityRecorderService.js";
import { createAppshotsService } from "../electron/main/appshotsService.js";
import { createComputerUseService } from "../electron/main/computerUseService.js";
import type { DesktopBrowserService } from "../electron/main/DesktopBrowserService.js";
import type { DesktopProjectService } from "../electron/main/DesktopProjectService.js";
import type { NativeServicePort } from "../electron/main/nativeServicePort.js";
import { createElectronRemoteRtcHost, type RemoteIceServer } from "../electron/main/remoteRtcHost.js";

// 只由随包的 Electron 辅助进程加载。两项服务复用原版控制器、授权和 Swift 进程管理。
export async function attachNativeServices(port: NativeServicePort, browser: DesktopBrowserService,
  projects: DesktopProjectService, store: AgentConfigStore, ready: () => Promise<void>, activity: ActivityRecorderService,
  iceServers: () => Promise<RemoteIceServer[]>) {
  const computer = await createComputerUseService(browser, () => undefined, ready, store, undefined, port);
  const shots = await createAppshotsService(store, projects, () => undefined, port).catch(async (error: unknown) => {
    await computer.close();
    throw error;
  });
  const pause = (): void => {
    if (computer.controller.status().state !== "disabled") computer.controller.control("pause");
  };
  const lock = () => activity.handlePowerEvent("lock-screen");
  const unlock = () => activity.handlePowerEvent("unlock-screen");
  const suspend = () => activity.handlePowerEvent("suspend");
  const resume = () => activity.handlePowerEvent("resume");
  powerMonitor.on("lock-screen", lock);
  powerMonitor.on("unlock-screen", unlock);
  powerMonitor.on("suspend", suspend);
  powerMonitor.on("resume", resume);
  powerMonitor.on("lock-screen", pause);
  powerMonitor.on("suspend", pause);
  // 已连接的手机或电脑据此查看、操作这台 Mac。
  const screen: RemoteScreenHost = { ...computer.remoteScreen, rtc: createElectronRemoteRtcHost({ agentWindow: computer.screenWindow, iceServers }) };
  return {
    screen,
    release: (sessionId: string) => computer.controller.release(sessionId),
    pause,
    async close() {
      powerMonitor.off("lock-screen", lock);
      powerMonitor.off("unlock-screen", unlock);
      powerMonitor.off("suspend", suspend);
      powerMonitor.off("resume", resume);
      powerMonitor.off("lock-screen", pause);
      powerMonitor.off("suspend", pause);
      try { await shots.close(); } finally { await computer.close(); }
    }
  };
}
