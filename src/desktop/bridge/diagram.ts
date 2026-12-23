import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { BridgeInput } from "./protocol.js";

type Input = BridgeInput<"render.diagram">;
type Formula = { width: number; height: number; depth: number };
type Result = { image: string; svg?: string; remoteResources: number; resourceErrors: number } | { formulas: (Formula & { image: string } | null)[] };
const entry = fileURLToPath(import.meta.url);
const runtime = path.resolve(path.dirname(entry), "../../..");
// 公式图片的边长和总像素上限。超过时降低倍率，仍放不下才退回 TeX 源码。
const formulaSide = 8_192;
const formulaPixels = 24_000_000;
const formulaBytes = 12 * 1024 * 1024;
const renderer = path.join(runtime, "shared/out/renderer");

function painted(pixels: Buffer): boolean {
  let clear = false, ink = false;
  for (let i = 3; i < pixels.length && !(clear && ink); i += 4) {
    if (pixels[i] === 0) clear = true; else ink = true;
  }
  return clear && ink;
}

async function renderInWindow(input: Input): Promise<Result> {
  const { app, BrowserWindow, session } = await import("electron");
  await app.whenReady();
  // 独立的内存分区，既不与浏览器共享登录态，也不允许图表引用本地项目资源。图表依次渲染，用户点按加载图标的那一次才放行 https。
  const isolated = session.fromPartition("biny-diagram");
  const allowed = pathToFileURL(renderer + path.sep).href;
  isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  isolated.setPermissionCheckHandler(() => false);
  const network = input.language === "infographic" && input.network === true;
  isolated.webRequest.onBeforeRequest(({ url }, done) => done({ cancel: !url.startsWith(allowed) && !url.startsWith("data:") && !(network && url.startsWith("https://")) }));
  const win = new BrowserWindow({
    show: false, focusable: false, width: 800, height: 600,
    ...(input.language === "math" && { transparent: true, frame: false, width: 2048, height: 768, enableLargerThanScreen: true }),
    webPreferences: { session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", event => event.preventDefault());
  const render = async (): Promise<Result> => {
    await win.loadFile(path.join(renderer, "mygo-diagram.html"));
    if (input.language === "math") {
      // 同一批次共用隔离页面。返回逻辑尺寸和基线，单个 TeX 解析失败时只回退这一项。
      // 截图的像素数还要乘上窗口所在屏幕的缩放，排版时先除掉，图片大小才不随屏幕变化。
      const screen: number = await win.webContents.executeJavaScript("window.devicePixelRatio");
      const formulas = [];
      let bytes = 0;
      for (const formula of input.formulas) {
        const measure = (ratio: number): Promise<Formula | null> => win.webContents.executeJavaScript(
          `window.layoutFormula(${JSON.stringify(formula)},${input.dark},${ratio / screen})`);
        const fits = ({ width, height, depth }: Formula, ratio: number): boolean => width > 0 && height > 0 && depth >= 0
          && Math.max(width, height + depth) * ratio <= formulaSide && width * (height + depth) * ratio * ratio <= formulaPixels;
        let ratio = 2;
        let layout = await measure(ratio);
        if (layout && !fits(layout, ratio)) layout = await measure(ratio = 1);
        if (!layout || !fits(layout, ratio)) { formulas.push(null); continue; }
        const area = { width: Math.round(layout.width * ratio / screen), height: Math.round((layout.height + layout.depth) * ratio / screen) };
        const [width = 0, height = 0] = win.getContentSize();
        if (area.width > width || area.height > height) {
          win.setContentSize(Math.max(width, area.width), Math.max(height, area.height));
          await win.webContents.executeJavaScript("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))");
        }
        let bitmap = await win.webContents.capturePage({ x: 0, y: 0, ...area });
        // 窗口首次绘制可能还没就绪。公式四周留了透明边，画好后必然同时有透明和不透明的像素。
        for (let retry = 0; retry < 5 && !painted(bitmap.toBitmap()); retry++) {
          await new Promise(resolve => setTimeout(resolve, 50));
          bitmap = await win.webContents.capturePage({ x: 0, y: 0, ...area });
        }
        const image = bitmap.isEmpty() ? "" : "data:image/png;base64," + bitmap.toPNG({ scaleFactor: 1 }).toString("base64");
        // 一项太大只影响它自己，同一批的其他公式照常返回。
        if (!image || bytes + image.length > formulaBytes) { formulas.push(null); continue; }
        bytes += image.length;
        formulas.push({ ...layout, image });
      }
      return { formulas };
    }
    const result: Extract<Result, { image: string }> = await win.webContents.executeJavaScript(`window.renderDiagram(${JSON.stringify(input)})`);
    if (!result.image.startsWith("data:image/png;base64,") || result.image.length > 12 * 1024 * 1024) throw new Error("图表数据无效。");
    return result;
  };
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([render(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("图表渲染超时。")), 15_000);
    })]);
  } finally {
    clearTimeout(timer);
    if (!win.isDestroyed()) win.destroy();
  }
}

// 隔离版由 Node 托管。按需启动同包的 Electron，源码只经进程通道传递，不接触共享档案。
async function renderIsolated(input: Input): Promise<Result> {
  const home = await mkdtemp(path.join(tmpdir(), "biny-diagram-"));
  const windows = process.platform === "win32";
  const electron = path.resolve(runtime, "../electron", windows ? "electron.exe" : "Electron.app/Contents/MacOS/Electron");
  try {
    const result = await new Promise<Result | { error: string }>((resolve, reject) => {
      // Windows 上 Electron 主进程读不到标准输入，用 Node 的进程通道收发。
      const child = spawn(electron, [entry, "--biny-diagram", `--user-data-dir=${home}`], {
        env: windows ? { SystemRoot: process.env.SystemRoot, TEMP: home, TMP: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home }
          : { HOME: home, PATH: "/usr/bin:/bin", LANG: "zh_CN.UTF-8" },
        stdio: ["ignore", "ignore", "ignore", "ipc"], timeout: 20_000
      });
      child.once("error", reject);
      child.once("message", (message) => resolve(message as Result | { error: string }));
      // 通道在消息全部送达后才断开，不会丢掉退出前发出的结果。
      child.once("disconnect", () => reject(new Error("图表渲染进程没有返回结果。")));
      child.send(input, (error) => { if (error) reject(error); });
    });
    if ("error" in result) throw new Error(result.error);
    return result;
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

let queue = Promise.resolve();
let pending = 0;
export async function renderDiagram(input: Input): Promise<Result> {
  if (pending >= 12) throw new Error("等待渲染的图表太多，请稍后重试。");
  pending++;
  const task = queue.then(() => process.versions.electron ? renderInWindow(input) : renderIsolated(input));
  queue = task.then(() => {}, () => {});
  try { return await task; } finally { pending--; }
}

if (process.versions.electron && process.argv[1] === entry && process.argv.includes("--biny-diagram")) {
  const { app } = await import("electron");
  app.on("window-all-closed", () => {});
  if (process.platform === "darwin") app.setActivationPolicy("prohibited");
  const run = async () => {
    const [message] = await once(process, "message") as [unknown];
    const { bridgeOperations } = await import("./protocol.js");
    return renderInWindow(bridgeOperations["render.diagram"].parse(message));
  };
  void run().catch((error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }))
    .then(result => process.send!(result, () => app.exit(0)));
}
