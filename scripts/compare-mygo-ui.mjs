import { build } from "vite";
import react from "@vitejs/plugin-react";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { cpSync, mkdtempSync, statSync, readFileSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import os from "node:os";
import sharp from "sharp";
import { tsImport } from "tsx/esm/api";
import { scenarios } from "../tests/fixtures/mygo-ui/scenarios.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const fixtures = path.join(root, "tests/fixtures/mygo-ui");
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const { buildSessionTimeline } = await tsImport("../src/desktop/renderer/src/sessionTimeline.ts", import.meta.url);
const { buildTimelineRows } = await tsImport("../src/desktop/bridge/timelineRows.ts", import.meta.url);
const { BridgeTaskTranscript } = await tsImport("../src/desktop/bridge/taskView.ts", import.meta.url);
const { timelineItemDetail, findTool } = await tsImport("../src/desktop/bridge/itemDetail.ts", import.meta.url);
const cases = scenarios(read(path.join(fixtures, "chat.json")));
const tmp = mkdtempSync(path.join(os.tmpdir(), "mygo-compare-"));
const output = path.join(tmp, "shots");

async function comparePixels(dir, suffix) {
  const pixels = (name) =>
    sharp(path.join(dir, name + suffix + ".png"))
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
  const [old, next] = await Promise.all([pixels("electron"), pixels("mygo")]);
  if (old.info.width !== next.info.width || old.info.height !== next.info.height) throw Error("截图尺寸不一致");
  let count = 0;
  for (let i = 0; i < old.data.length; i += 3) {
    if ([0, 1, 2].some((j) => Math.abs(old.data[i + j] - next.data[i + j]) > 24)) count++;
  }
  return count / (old.info.width * old.info.height);
}

// A transparent toolbar still has bounds and accessible buttons. Compare each
// button with its own resting pixels so a missing icon cannot hide in a full frame.
async function hoverChanges(dir, name, toolbar) {
  const crop = (suffix) =>
    sharp(path.join(dir, name + suffix + ".png"))
      .extract({ left: Math.round(toolbar.X), top: Math.round(toolbar.Y), width: 156, height: 28 })
      .removeAlpha()
      .raw()
      .toBuffer();
  const [rest, hover] = await Promise.all([crop(""), crop("-hover")]);
  const counts = Array(5).fill(0);
  for (let i = 0; i < rest.length; i += 3) {
    const x = (i / 3) % 156;
    if (x % 32 < 28 && Math.abs(rest[i] - hover[i]) > 24) counts[Math.floor(x / 32)]++;
  }
  return counts;
}

// Tester does not composite native web views. Replay the same tool result in
// a real WebKit window and compare only the iframe's logical content area.
async function captureWidget(turns, dir) {
  const { widgetPreview } = await import(pathToFileURL(path.join(root, "out/mygo/runtime/dist/desktop/bridge/embeds.js")).href);
  const widget = await widgetPreview(findTool(turns, "widget"), false);
  if (!widget.executable) throw Error("交互卡片未完成");
  const web = mkdtempSync(path.join(tmp, "webkit-"));
  writeFileSync(path.join(web, "card.html"), widget.document);
  const expected = read(path.join(dir, "electron.json"));
  const widgetWidth = Math.round(expected.frame.W);
  execFileSync("go", ["test", "-mod=readonly", "-count=1", "-run", "^TestNativeEmbeddedFrames$/^card$", "./internal/app"], {
    cwd: path.join(root, "native/mygo-desktop"), stdio: "inherit", timeout: 120000,
    env: { ...process.env, BINY_MYGO_EMBED_ROOT: web, BINY_MYGO_EMBED_WIDTH: String(widgetWidth) }
  });
  const image = sharp(path.join(web, "mygo.png"));
  const { width, height } = await image.metadata();
  const scale = height / 128;
  if (![1, 2].includes(scale)) throw Error("原生卡片高度错误 " + height);
  await image.resize(width / scale).flatten({ background: "#fff" }).png().toFile(path.join(dir, "mygo.png"));
  writeFileSync(path.join(dir, "mygo.json"), JSON.stringify({ frame: { W: width / scale, H: height / scale } }));
}

async function compare(f, dir) {
  const expected = read(path.join(dir, "electron.json"));
  const actual = read(path.join(dir, "mygo.json"));
  const report = { deltas: {}, pixels: {}, failures: [] };
  if (expected.title !== actual.title) report.failures.push("活动标题不匹配");
  for (const [key, box] of Object.entries(expected)) {
    if (key === "title" || key === "formulas") continue;
    for (const [dimension, value] of Object.entries(box)) {
      if (f.name === "widget" && ["X", "Y"].includes(dimension)) continue;
      const delta = actual[key]?.[dimension] - value;
      report.deltas[key + "." + dimension] = Math.round(delta * 10) / 10;
      // System text shaping differs for CJK. Keep the bubble's right edge pinned separately.
      const tolerance = key === "user" && ["X", "W"].includes(dimension) ? 12 : 3;
      if (!Number.isFinite(delta) || Math.abs(delta) > tolerance) report.failures.push(key + "." + dimension);
    }
  }
  const right = (bubble) => bubble.X + bubble.W;
  if (f.name !== "widget" && Math.abs(right(expected.user) - right(actual.user)) > 3) report.failures.push("用户气泡右边缘");
  if (f.name === "widget") {
    // 整张图的 5% 容差可能漏掉消失的按钮。单独核对夹具中标题、进度条、按钮的深色像素。
    report.widget = {};
    const widgetWidth = Math.round(expected.frame.W);
    const progressScale = (widgetWidth - 32) / (468 - 32);
    for (const name of ["electron", "mygo"]) {
      const { data, info } = await sharp(path.join(dir, name + ".png")).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      if (info.width !== widgetWidth || info.height !== 128) throw Error(name + " 卡片尺寸异常");
      const counts = { title: 0, progress: 0, button: 0 };
      for (let i = 0; i < data.length; i += 3) {
        if (data[i] >= 100 || data[i + 1] >= 160 || data[i + 2] >= 160) continue;
        const x = (i / 3) % info.width;
        const y = Math.floor(i / 3 / info.width);
        if (y < 42) counts.title++;
        else if (y < 60) counts.progress++;
        else if (x < 124) counts.button++;
      }
      report.widget[name] = counts;
      const minProgress = Math.round(2400 * progressScale), maxProgress = Math.round(2800 * progressScale);
      if (counts.title < 200 || counts.progress < minProgress || counts.progress > maxProgress || counts.button < 1800)
        report.failures.push(name + " 卡片内容缺失或进度异常");
    }
  }
  if (f.name === "math") {
    // 单个公式即使完全消失也达不到整屏的差异阈值。按 Electron 的真实字形范围检查两端笔画。
    if (expected.formulas?.length !== 2) throw Error("应当同时出现行内和块级公式");
    report.formulas = [];
    for (const bounds of expected.formulas) {
      const ink = async (name) => {
        const pixels = await sharp(path.join(dir, name + ".png")).extract(bounds).greyscale().raw().toBuffer();
        return pixels.reduce((sum, pixel) => sum + Math.max(0, 220 - pixel), 0);
      };
      const [electron, mygo] = await Promise.all([ink("electron"), ink("mygo")]);
      report.formulas.push({ bounds, electron, mygo });
      if (electron < 1000 || mygo < electron * 0.5 || mygo > electron * 1.6) report.failures.push("公式笔画缺失或溢出");
    }
  }
  const suffixes = [""];
  if (f.activity || f.dateDetail || f.inspection) suffixes.push("-expanded");
  if (f.inspection) suffixes.push("-collapsed");
  if (f.name === "thinking") {
    suffixes.push("-hover");
    report.hover = {};
    for (const [name, boxes] of [
      ["electron", expected],
      ["mygo", actual]
    ]) {
      const counts = await hoverChanges(dir, name, boxes.toolbar);
      report.hover[name] = counts;
      if (counts.some((n) => n < 12)) report.failures.push(name + " 悬停按钮未显示");
    }
  }
  for (const suffix of suffixes) {
    const fraction = await comparePixels(dir, suffix);
    report.pixels[f.name + suffix] = fraction;
    if (fraction > 0.05) report.failures.push(f.name + suffix + " 像素差超过 5%");
  }
  writeFileSync(path.join(dir, "comparison.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(f.name, report);
  if (report.failures.length) process.exitCode = 1;
  return suffixes.map((suffix) => {
    const label =
      { agentFailure: "子代理失败与父子代理消息", agent: "子代理与内部脚本", widget: "交互卡片内容 · Chromium 和 WebKit", script: "脚本和内部调用", reply: "后台结论回复原文", mixed: "长提问与四阶段执行", source: "重复定位原文", math: "行内公式与分式", date: "日期引用", chat: "消息引用", thinking: "深色思考", tools: "窄屏命令" }[f.name] +
      { "": "", "-expanded": " · 展开", "-hover": " · 悬停", "-collapsed": " · 收起卡片" }[suffix];
    const percent = (100 * report.pixels[f.name + suffix]).toFixed(2);
    return `<section><h2>${label} · 像素差 ${percent}% · <a href="${f.name}/comparison.json">查看测量结果</a></h2>
      <div>${["electron", "mygo"]
        .map((name) => {
          const src = `${f.name}/${name}${suffix}.png`;
          return `<a href="${src}"><img src="${src}" alt="${name} ${label}"></a>`;
        })
        .join("")}</div></section>`;
  });
}

// 独立列出必须采集的状态，避免删掉夹具或漏跑展开步骤时空报成功。
function checkReport() {
  const html = readFileSync(path.join(output, "index.html"), "utf8");
  for (const name of ["agent", "agentFailure", "chat", "date", "math", "mixed", "reply", "script", "source", "thinking", "tools", "widget"]) {
    const { pixels } = read(path.join(output, name, "comparison.json"));
    const states = [name];
    if (["agent", "agentFailure", "date", "mixed", "script", "thinking", "tools"].includes(name)) states.push(name + "-expanded");
    if (name === "agent" || name === "agentFailure") states.push(name + "-collapsed");
    if (name === "thinking") states.push("thinking-hover");
    for (const state of states) {
      if (!Number.isFinite(pixels[state])) throw Error("缺少像素对拍 " + state);
      for (const engine of ["electron", "mygo"]) {
        if (!html.includes(`src="${name}/${engine}${state.slice(name.length)}.png"`)) throw Error("报告缺少截图 " + engine + " " + state);
      }
    }
  }
  for (const [, file] of html.matchAll(/(?:src|href)="([^"]+)"/gu)) {
    if (!statSync(path.join(output, file)).size) throw Error("报告文件为空 " + file);
  }
}

try {
  const renderer = path.join(root, "src/desktop/renderer");
  const input = path.join(tmp, "input.json");
  writeFileSync(input, JSON.stringify(Object.fromEntries(cases.map((f) => [f.name, f]))));
  for (const f of cases) mkdirSync(path.join(output, f.name), { recursive: true });
  await build({
    configFile: false,
    root: renderer,
    base: "./",
    logLevel: "error",
    publicDir: false,
    plugins: [
      react(),
      {
        name: "fixture",
        transformIndexHtml: {
          order: "pre",
          handler: (html) =>
            html.replace(
              '<script type="module" src="/src/main.tsx">',
              '<script type="module" src="/fixture.js"></script><script type="module" src="/src/main.tsx">'
            )
        }
      }
    ],
    resolve: { alias: { "/fixture.js": path.join(fixtures, "setup.js"), "fixture-input": input } },
    build: { outDir: path.join(tmp, "renderer"), minify: false, reportCompressedSize: false }
  });
  execFileSync(
    createRequire(import.meta.url)("electron"),
    [path.join(fixtures, "electron.cjs"), path.join(tmp, "renderer/index.html"), input, output],
    { env: { HOME: tmp, PATH: process.env.PATH, LANG: "zh_CN.UTF-8" }, stdio: "inherit", timeout: 60000 }
  );
  const sections = [];
  for (const f of cases) {
    const dir = path.join(output, f.name);
    const turns = buildSessionTimeline(f.events, []);
    if (f.name === "widget") {
      await captureWidget(turns, dir);
      sections.push(...(await compare(f, dir)));
      continue;
    }
    const rows = buildTimelineRows(turns, new WeakMap(), { sessionId: f.session.id, readOnly: false });
    const detailId = f.name === "script" ? "script" : ["tools", "mixed"].includes(f.name) ? "call-1" : rows.find((row) => row.activity)?.activity.phases[0].id;
    const data = path.join(dir, "fixture.json");
    if (f.activity && !detailId) throw Error(f.name + " 缺少活动项");
    let task, detail = detailId && timelineItemDetail(turns, detailId);
    if (f.inspection) {
      const transcript = new BridgeTaskTranscript(f.inspection.taskRunId, undefined, async () => f.inspection);
      task = await transcript.read(findTool(turns, "task-1"), f.inspection.name, f.session.id);
      detail = timelineItemDetail(transcript.turns, "script");
      if ((!detail && f.name === "agent") || !task.rows.length) throw Error("缺少子代理执行详情");
    }
    writeFileSync(data, JSON.stringify({ ...f, rows, task, detail }));
    const pattern =
      f.name === "chat"
        ? "^Test(ChatFixture|MessageSelectionQuote|MessageReferenceAndCopyMenus)$"
        : "^TestChatFixture$";
    execFileSync("go", ["test", "./internal/app", "-run", pattern, "-count=1"], {
      cwd: path.join(root, "native/mygo-desktop"),
      stdio: "inherit",
      env: { ...process.env, BINY_MYGO_TEST_RUNTIME: path.join(root, "out/mygo/runtime"), BINY_MYGO_FIXTURE: data, BINY_MYGO_SHOTS: dir }
    });
    sections.push(...(await compare(f, dir)));
  }
  writeFileSync(
    path.join(output, "index.html"),
    `<!doctype html>
    <html lang="zh-CN"><meta charset="utf-8"><title>聊天界面对拍</title>
    <style>body{font:14px system-ui;margin:2vw;color:#282828}h1,h2{font-size:16px}a{color:#256b72}
    div{display:grid;grid-template-columns:1fr 1fr;gap:1vw}img{width:100%}section{margin:32px 0}</style>
    <h1>左侧 Electron · 右侧 MyGo</h1>
    <p>点击截图查看原图。原生交互截图包括 <a href="chat/mygo-reference.png">引用预览</a>、<a href="chat/mygo-backlinks.png">反向引用</a>、<a href="chat/mygo-selection.png">选区引用</a>。</p>
    ${sections.join("")}</html>`
  );
  checkReport();
} finally {
  if (process.env.BINY_MYGO_SHOTS) cpSync(output, path.resolve(process.env.BINY_MYGO_SHOTS), { recursive: true });
  rmSync(tmp, { recursive: true, force: true });
}
