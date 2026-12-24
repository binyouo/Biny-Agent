// 临时：看清 Windows 上没有显示的网页能做什么，整理完问题后删除。
import { appendFileSync } from "node:fs";
import process from "node:process";
import { setTimeout } from "node:timers";
import { app, BaseWindow, BrowserWindow, WebContentsView } from "electron";

const note = (name, value) => appendFileSync(process.env.SURVEY_OUT, JSON.stringify([name, value]) + "\n");
const limit = (task, ms = 6_000) => Promise.race([Promise.resolve().then(task).then((value) => value ?? "done", (error) => `error: ${error.message}`), new Promise((resolve) => setTimeout(() => resolve("timeout"), ms))]);
const page = "data:text/html," + encodeURIComponent(`<body style="margin:0;height:3000px"><button id="b" style="position:absolute;left:20px;top:200px;width:80px;height:30px">x</button><script>window.clicks = 0; b.onclick = () => { clicks++; };</script>`);
app.on("window-all-closed", () => {});
app.whenReady().then(async () => {
  note("gpu", app.getGPUFeatureStatus());
  for (const mode of ["unattached", "hidden window", "hidden view in hidden window"]) {
    const view = new WebContentsView();
    view.setBounds({ x: 0, y: 0, width: 1180, height: 820 });
    if (mode !== "unattached") {
      const host = new BaseWindow({ show: false, frame: false, focusable: false, width: 1180, height: 820 });
      if (mode.startsWith("hidden view")) view.setVisible(false);
      host.contentView.addChildView(view);
    }
    const { webContents: contents } = view, { debugger: page_ } = contents;
    const state = () => limit(() => contents.executeJavaScript("[innerWidth, innerHeight, document.visibilityState, clicks, scrollY]"));
    note(`${mode}: load`, await limit(() => contents.loadURL(page)));
    note(`${mode}: state`, await state());
    page_.attach("1.3");
    note(`${mode}: focus`, await limit(() => page_.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true })));
    note(`${mode}: frame`, await limit(() => contents.executeJavaScript("new Promise(resolve => requestAnimationFrame(() => resolve('frame')))")));
    for (const type of ["mousePressed", "mouseReleased"]) note(`${mode}: ${type}`, await limit(() => page_.sendCommand("Input.dispatchMouseEvent", { type, x: 60, y: 215, button: "left", clickCount: 1 })));
    note(`${mode}: wheel`, await limit(() => page_.sendCommand("Input.dispatchMouseEvent", { type: "mouseWheel", x: 200, y: 300, deltaX: 0, deltaY: 120 })));
    note(`${mode}: after`, await state());
    note(`${mode}: screenshot`, await limit(async () => (await page_.sendCommand("Page.captureScreenshot", { format: "png" })).data.length));
  }
  const win = new BrowserWindow({ show: false, focusable: false, width: 800, height: 600, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  const run = (code) => limit(() => win.webContents.executeJavaScript(code));
  const svg = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20" width="80" height="40"><rect width="40" height="20" fill="red"/></svg>`);
  note("diagram: load", await limit(() => win.loadURL(page)));
  note("diagram: state", await run("[innerWidth, innerHeight, document.visibilityState]"));
  note("diagram: frame", await run("new Promise(resolve => requestAnimationFrame(() => resolve('frame')))"));
  note("diagram: onload", await run(`new Promise((resolve, reject) => { const image = new Image(); image.onload = () => { const canvas = document.createElement("canvas"); canvas.width = 80; canvas.height = 40; const c = canvas.getContext("2d"); c.drawImage(image, 0, 0); resolve([...c.getImageData(5, 5, 1, 1).data]); }; image.onerror = reject; image.src = ${JSON.stringify(svg)}; })`));
  note("diagram: decode", await run(`(async () => { const image = new Image(); image.src = ${JSON.stringify(svg)}; await image.decode(); return image.width; })()`));
  win.webContents.debugger.attach("1.3");
  note("diagram: screenshot", await limit(async () => (await win.webContents.debugger.sendCommand("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 190, width: 120, height: 60, scale: 1 } })).data.length));
  app.exit(0);
});
