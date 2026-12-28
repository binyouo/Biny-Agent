import path from "node:path";
import { fileURLToPath } from "node:url";
import { systemUpstream } from "./webProxy.js";
import type { BridgeInput } from "./protocol.js";

type Input = BridgeInput<"render.diagram">;
type Formula = { width: number; height: number; depth: number };
type Result = { image: string; svg?: string; remoteResources: number; resourceErrors: number } | { formulas: (Formula & { image: string } | null)[] };
const runtime = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
// 公式图片的边长和总像素上限。超过时降低倍率，仍放不下才退回 TeX 源码。
const formulaSide = 8_192;
const formulaPixels = 24_000_000;
const formulaBytes = 12 * 1024 * 1024;
const renderer = path.join(runtime, "shared/out/renderer");

async function renderInWindow(input: Input): Promise<Result> {
  const { BrowserWindow, session } = await import("./electron/index.js");
  // 独立的内存分区，既不与浏览器共享登录态，也不允许图表引用本地项目资源。图表依次渲染，用户点按加载图标的那一次才放行 https。
  const partition = "biny-diagram";
  const network = input.language === "infographic" && input.network === true;
  await session.fromPartition(partition).route({
    check: async url => { if (!network || url.protocol !== "https:") throw new Error("图表不能访问网络。"); }, upstream: systemUpstream
  });
  const win = new BrowserWindow({
    show: false, focusable: false, width: 800, height: 600,
    ...(input.language === "math" && { transparent: true, frame: false }),
    webPreferences: { partition, disableDialogs: true }
  });
  const render = async (): Promise<Result> => {
    await win.loadFile(path.join(renderer, "mygo-diagram.html"));
    if (input.language === "math") {
      // 同一批次共用隔离页面。返回逻辑尺寸和基线，单个 TeX 解析失败时只回退这一项。
      // 截图的像素数还要乘上窗口所在屏幕的缩放，排版时先除掉，图片大小才不随屏幕变化。
      const screen = await win.webContents.executeJavaScript("window.devicePixelRatio") as number;
      const { debugger: page } = win.webContents;
      const formulas = [];
      let bytes = 0;
      for (const formula of input.formulas) {
        const measure = (ratio: number): Promise<Formula | null> => win.webContents.executeJavaScript(
          `window.layoutFormula(${JSON.stringify(formula)},${input.dark},${ratio / screen})`) as Promise<Formula | null>;
        const fits = ({ width, height, depth }: Formula, ratio: number): boolean => width > 0 && height > 0 && depth >= 0
          && Math.max(width, height + depth) * ratio <= formulaSide && width * (height + depth) * ratio * ratio <= formulaPixels;
        let ratio = 2;
        let layout = await measure(ratio);
        if (layout && !fits(layout, ratio)) layout = await measure(ratio = 1);
        if (!layout || !fits(layout, ratio)) { formulas.push(null); continue; }
        const clip = { x: 0, y: 0, width: Math.round(layout.width * ratio / screen), height: Math.round((layout.height + layout.depth) * ratio / screen), scale: 1 };
        // 窗口现成的画面可能还停在上一个公式。调试协议先重绘再截，超出窗口的部分也会画出来。
        const { data } = await page.sendCommand("Page.captureScreenshot", { clip }) as { data: string };
        const image = "data:image/png;base64," + data;
        // 一项太大只影响它自己，同一批的其他公式照常返回。
        if (bytes + image.length > formulaBytes) { formulas.push(null); continue; }
        bytes += image.length;
        formulas.push({ ...layout, image });
      }
      return { formulas };
    }
    const result = await win.webContents.executeJavaScript(`window.renderDiagram(${JSON.stringify(input)})`) as Extract<Result, { image: string }>;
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

let queue = Promise.resolve();
let pending = 0;
export async function renderDiagram(input: Input): Promise<Result> {
  if (pending >= 12) throw new Error("等待渲染的图表太多，请稍后重试。");
  pending++;
  const task = queue.then(() => renderInWindow(input));
  queue = task.then(() => {}, () => {});
  try { return await task; } finally { pending--; }
}
