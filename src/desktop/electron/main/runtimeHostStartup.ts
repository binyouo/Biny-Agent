import type { App } from "electron";

export async function startRuntimeHostApp(app: App, start: () => Promise<void>): Promise<void> {
  app.disableHardwareAcceleration();
  if (process.platform === "darwin") {
    app.setActivationPolicy("prohibited");
  }
  await app.whenReady();
  await start();
}
