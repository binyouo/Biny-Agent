// 临时：找出 Windows 上从未显示的窗口怎样才能连续截到公式，整理完问题后删除。用法：electron windows-survey-diagram.mjs <userData>
import { appendFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { pathToFileURL } from "node:url";
import { app, BrowserWindow } from "electron";

const home = process.argv.at(-1), katex = pathToFileURL(path.resolve("node_modules/katex/dist")).href;
const note = (name, value) => appendFileSync(process.env.SURVEY_OUT, JSON.stringify([`diagram ${name}`, value]) + "\n");
const limit = async (task) => {
  const started = Date.now();
  let timer;
  const result = await Promise.race([task().then((value) => value, (error) => `error: ${error.message}`), new Promise((resolve) => { timer = setTimeout(() => resolve("timeout"), 4_000); })]);
  clearTimeout(timer);
  return [result, `${Date.now() - started} ms`];
};
app.setPath("userData", home);
app.disableHardwareAcceleration();
app.on("window-all-closed", () => {});
void app.whenReady().then(async () => {
  const html = path.join(home, "page.html");
  writeFileSync(html, `<!doctype html><link rel="stylesheet" href="${katex}/katex.min.css"><script src="${katex}/katex.min.js"></script><body>
<script>async function layout(tex) { const box = document.createElement("span"); box.style.display = "inline-block"; katex.render(tex, box, { output: "html" }); document.body.replaceChildren(box); box.getBoundingClientRect(); await document.fonts.ready; const { width, height } = box.getBoundingClientRect(); return [Math.ceil(width), Math.ceil(height)]; }</script>`);
  for (const offscreen of [false, true]) {
    const label = offscreen ? "offscreen" : "current";
    const win = new BrowserWindow({ show: false, focusable: false, width: 800, height: 600, transparent: true, frame: false, webPreferences: { sandbox: true, backgroundThrottling: false, offscreen } });
    note(`${label} load`, await limit(async () => { await win.loadFile(html); return "loaded"; }));
    const page = win.webContents.debugger;
    page.attach("1.3");
    await page.sendCommand("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });
    for (const tex of ["E=mc^2", "\\frac{1}{2}", "\\frac{3}{2}", "x_1+".repeat(200) + "x"]) {
      const [size, waited] = await limit(() => win.webContents.executeJavaScript(`layout(${JSON.stringify(tex)})`));
      note(`${label} layout ${tex.slice(0, 12)}`, [size, waited]);
      const [width, height] = Array.isArray(size) ? size : [100, 40];
      note(`${label} capture ${tex.slice(0, 12)}`, await limit(async () => (await page.sendCommand("Page.captureScreenshot", { format: "png", captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 } })).data.length));
    }
    win.destroy();
  }
  app.exit(0);
});
