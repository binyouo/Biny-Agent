import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { BridgeInput } from "./protocol.js";

type Input = BridgeInput<"render.diagram">;
type Formula = { width: number; height: number; depth: number };
type Result = { image: string; resourceErrors: number } | { formulas: (Formula & { image: string } | null)[] };
const entry = fileURLToPath(import.meta.url);
const runtime = path.resolve(path.dirname(entry), "../../..");
const renderer = path.join(runtime, "shared/out/renderer");

async function renderInWindow(input: Input): Promise<Result> {
  const { app, BrowserWindow, session } = await import("electron");
  await app.whenReady();
  // 独立的内存分区，既不与浏览器共享登录态，也不允许图表引用网络或本地项目资源。
  const isolated = session.fromPartition("biny-diagram");
  const allowed = pathToFileURL(renderer + path.sep).href;
  isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  isolated.setPermissionCheckHandler(() => false);
  isolated.webRequest.onBeforeRequest(({ url }, done) => done({ cancel: !url.startsWith(allowed) && !url.startsWith("data:") }));
  const win = new BrowserWindow({
    show: false, focusable: false, width: 800, height: 600,
    ...(input.language === "math" && { transparent: true, frame: false, width: 2048, height: 768 }),
    webPreferences: { session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", event => event.preventDefault());
  const render = async (): Promise<Result> => {
    await win.loadFile(path.join(renderer, "mygo-diagram.html"));
    if (input.language === "math") {
      // 同一批次共用隔离页面。返回逻辑尺寸和基线，单个 TeX 解析失败时只回退这一项。
      const formulas = [];
      let bytes = 0;
      for (const formula of input.formulas) {
        const layout: Formula | null = await win.webContents.executeJavaScript(
          `window.layoutFormula(${JSON.stringify(formula)},${input.dark})`);
        if (!layout) { formulas.push(null); continue; }
        const { width, height, depth } = layout;
        if (!(width > 0 && width <= 1024 && height > 0 && depth >= 0 && height + depth <= 384)) {
          formulas.push(null);
          continue;
        }
        const bitmap = await win.webContents.capturePage({ x: 0, y: 0, width: width * 2, height: (height + depth) * 2 });
        if (bitmap.isEmpty()) { formulas.push(null); continue; }
        const image = "data:image/png;base64," + bitmap.toPNG({ scaleFactor: 1 }).toString("base64");
        bytes += image.length;
        if (bytes > 12 * 1024 * 1024) throw new Error("公式图像过大。");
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

// 隔离版由 Node 托管。按需启动同包的 Electron，源码只经管道传递，不接触共享档案。
async function renderIsolated(input: Input): Promise<Result> {
  const home = await mkdtemp(path.join(tmpdir(), "biny-diagram-"));
  const electron = path.resolve(runtime, "../electron/Electron.app/Contents/MacOS/Electron");
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = execFile(electron, [entry, "--biny-diagram", `--user-data-dir=${home}`], {
        env: { HOME: home, PATH: "/usr/bin:/bin", LANG: "zh_CN.UTF-8" },
        timeout: 20_000, maxBuffer: 14 * 1024 * 1024, encoding: "utf8"
      }, (error, result) => error ? reject(error) : resolve(result));
      child.stdin?.on("error", () => { /* 进程启动失败由 execFile 报错。 */ });
      child.stdin?.end(JSON.stringify(input));
    });
    const result: Result | { error: string } = JSON.parse(stdout);
    if ("error" in result) throw new Error(result.error);
    return result;
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 3 });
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
  app.setActivationPolicy("prohibited");
  const run = async () => {
    let json = "";
    for await (const chunk of process.stdin.setEncoding("utf8")) json += chunk;
    const { bridgeOperations } = await import("./protocol.js");
    return renderInWindow(bridgeOperations["render.diagram"].parse(JSON.parse(json)));
  };
  void run().catch((error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }))
    .then(result => process.stdout.write(JSON.stringify(result), () => app.exit(0)));
}
