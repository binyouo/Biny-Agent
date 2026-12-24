// 临时：看清 Windows 上加密密钥和没有显示的网页的行为，整理完问题后删除。用法：electron windows-survey-electron.mjs <userData> <encrypt|decrypt|view>
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { setTimeout } from "node:timers";
import { app, BaseWindow, safeStorage, WebContentsView } from "electron";

const [home, mode] = process.argv.slice(-2);
if (home === "--biny-encryption-key") {
  app.setPath("userData", mode);
  void app.whenReady().then(() => { app.exit(0); });
} else {
  const note = (name, value) => appendFileSync(process.env.SURVEY_OUT, JSON.stringify([`${path.basename(home)} ${name}`, value]) + "\n");
  const limit = (task, ms = 6_000) => Promise.race([Promise.resolve().then(task).then((value) => value ?? "done", (error) => `error: ${error.message}`), new Promise((resolve) => setTimeout(() => resolve("timeout"), ms))]);
  app.setPath("userData", home);
  app.on("window-all-closed", () => {});
  if (mode === "view") app.disableHardwareAcceleration();
  void app.whenReady().then(async () => {
    const secret = path.join(home, "secret");
    if (mode === "encrypt") {
      writeFileSync(secret, safeStorage.encryptString("保存的密钥"));
      process.kill(process.pid, "SIGKILL");
    } else if (mode === "decrypt") {
      note("decrypt", await limit(() => safeStorage.decryptString(readFileSync(secret))));
      app.exit(0);
    } else {
      // 放在看不见的窗口里的网页，没人用时应当是隐藏的，不再绘制。
      const host = new BaseWindow({ show: false, frame: false, focusable: false, skipTaskbar: true, enableLargerThanScreen: true, width: 1180, height: 820 });
      const view = new WebContentsView();
      view.setBounds({ x: 0, y: 0, width: 1180, height: 820 });
      host.contentView.addChildView(view);
      const { webContents: contents } = view;
      await limit(() => contents.loadURL("data:text/html,<script>window.count=0;(function f(){count++;requestAnimationFrame(f)})()</script>"));
      contents.debugger.attach("1.3");
      const emulate = (enabled) => limit(() => contents.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled }));
      const rate = async (name) => note(`frames per second, ${name}`, await limit(() => contents.executeJavaScript("(async () => { const before = count; await new Promise(r => setTimeout(r, 1500)); return [document.visibilityState, Math.round((count - before) / 1.5)]; })()")));
      await rate("idle"); await emulate(true); await rate("operated"); await emulate(false); await rate("idle again");
      await limit(() => contents.debugger.sendCommand("Page.enable"));
      await emulate(true); await limit(() => contents.debugger.sendCommand("Page.startScreencast", { format: "jpeg" })); await rate("watched");
      await limit(() => contents.debugger.sendCommand("Page.stopScreencast")); await emulate(false); await rate("left");
      app.exit(0);
    }
  });
}
