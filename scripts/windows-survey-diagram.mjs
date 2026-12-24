// 临时：找出 Windows 上从未显示的窗口怎样才能截到公式，整理完问题后删除。用法：electron windows-survey-diagram.mjs <userData>
import { appendFileSync } from "node:fs";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { app, BaseWindow, BrowserWindow, WebContentsView } from "electron";

const note = (name, value) => appendFileSync(process.env.SURVEY_OUT, JSON.stringify([`diagram ${name}`, value]) + "\n");
const limit = async (task) => {
  const started = Date.now();
  let timer;
  const result = await Promise.race([task().then((value) => value, (error) => `error: ${error.message}`), new Promise((resolve) => { timer = setTimeout(() => resolve("timeout"), 4_000); })]);
  clearTimeout(timer);
  return [result, `${Date.now() - started} ms`];
};
const variants = {
  "transparent (current)": { transparent: true, frame: false },
  "frameless": { frame: false },
  "framed": {},
  "offscreen": { frame: false, webPreferences: { offscreen: true } },
  "view": undefined
};
app.setPath("userData", process.argv.at(-1));
app.disableHardwareAcceleration();
app.on("window-all-closed", () => {});
void app.whenReady().then(async () => {
  for (const [name, options] of Object.entries(variants)) {
    for (const focus of [false, true]) {
      const size = { show: false, focusable: false, width: 800, height: 600 };
      const webPreferences = { sandbox: true, backgroundThrottling: false, ...options?.webPreferences };
      let host, contents;
      if (options) {
        host = new BrowserWindow({ ...size, ...options, webPreferences });
        contents = host.webContents;
      } else {
        host = new BaseWindow({ ...size, frame: false });
        const view = new WebContentsView({ webPreferences });
        view.setBounds({ x: 0, y: 0, width: 800, height: 600 });
        host.contentView.addChildView(view);
        contents = view.webContents;
      }
      const label = `${name}${focus ? " + focus" : ""}`;
      note(`${label} load`, await limit(async () => { await contents.loadURL("data:text/html,<body style='margin:0;font:40px serif'>x = 1"); return "loaded"; }));
      const page = contents.debugger;
      page.attach("1.3");
      note(`${label} background`, await limit(async () => { await page.sendCommand("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } }); return "set"; }));
      if (focus) await limit(() => page.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true }));
      note(`${label} page`, await limit(() => contents.executeJavaScript("document.fonts.ready.then(() => [document.visibilityState, devicePixelRatio])")));
      const clip = { x: 0, y: 0, width: 200, height: 60, scale: 1 };
      for (const captureBeyondViewport of [false, true]) {
        note(`${label} capture beyond=${captureBeyondViewport}`, await limit(async () => (await page.sendCommand("Page.captureScreenshot", { format: "png", captureBeyondViewport, clip })).data.length));
      }
      note(`${label} capturePage`, await limit(async () => (await contents.capturePage()).getSize()));
      contents.close();
      host.destroy();
    }
  }
  app.exit(0);
});
