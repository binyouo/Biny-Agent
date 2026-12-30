import { build } from "vite";
import react from "@vitejs/plugin-react";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { createRequire } from "node:module";
import { cpSync, mkdtempSync, statSync, readFileSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import os from "node:os";
import sharp from "sharp";
import { tsImport } from "tsx/esm/api";
import { pages } from "../tests/fixtures/mygo-ui/pages.mjs";
import { scenarios } from "../tests/fixtures/mygo-ui/scenarios.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const fixtures = path.join(root, "tests/fixtures/mygo-ui");
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const { buildSessionTimeline } = await tsImport("../src/desktop/renderer/src/sessionTimeline.ts", import.meta.url);
const { buildTimelineRows } = await tsImport("../src/desktop/bridge/timelineRows.ts", import.meta.url);
const { BridgeTaskTranscript } = await tsImport("../src/desktop/bridge/taskView.ts", import.meta.url);
const { timelineItemDetail, findTool } = await tsImport("../src/desktop/bridge/itemDetail.ts", import.meta.url);
const chat = read(path.join(fixtures, "chat.json"));
const pageMode = process.argv.includes("--pages");
const updating = process.argv.includes("--update");
const layoutFile = path.join(fixtures, "layout.json");
const layout = read(layoutFile);
const measured = {};
const cases = pageMode
  ? pages(scenarios(chat).find((f) => f.name === "chat"), read(path.join(root, "native/mygo-desktop/internal/settings/testdata/settings.json")).snapshot)
  : scenarios(chat);
const tmp = mkdtempSync(path.join(os.tmpdir(), "mygo-compare-"));
const output = path.join(tmp, "shots");
const appTests = path.join(tmp, "app.test");
// 每个场景都要运行一次原生测试，先编译成一个程序，避免反复链接。
const runAppTests = (pattern, env) => execFileSync(appTests, ["-test.count=1", "-test.run", pattern], {
  cwd: path.join(root, "native/mygo-desktop/internal/app"), stdio: "inherit", timeout: 120000, env: { ...process.env, ...env }
});

async function comparePixels(dir, suffix, area) {
  const pixels = async (name) => {
    const image = sharp(path.join(dir, name + suffix + ".png")).removeAlpha();
    // 空白图与正常画面的差异可能正好落在允许范围内，先确认截到了内容。空白图的熵不到 0.01，内容最少的卡片也接近 1。
    if ((await image.stats()).entropy < 0.5) throw Error(name + suffix + " 截图是空白的");
    return (area ? image.extract(area) : image).raw().toBuffer({ resolveWithObject: true });
  };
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
  const size = name === "mygo" ? 26 : 28;
  const pitch = Math.round((toolbar.W - size) / 4);
  const width = pitch * 4 + size;
  const crop = (suffix) =>
    sharp(path.join(dir, name + suffix + ".png"))
      .extract({ left: Math.round(toolbar.X), top: Math.round(toolbar.Y), width, height: size })
      .removeAlpha()
      .raw()
      .toBuffer();
  const [rest, hover] = await Promise.all([crop(""), crop("-hover")]);
  const counts = Array(5).fill(0);
  for (let i = 0; i < rest.length; i += 3) {
    const x = (i / 3) % width;
    if (x % pitch < size && Math.abs(rest[i] - hover[i]) > 24) counts[Math.floor(x / pitch)]++;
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
  runAppTests("^TestNativeEmbeddedFrames$/^card$", { BINY_MYGO_EMBED_ROOT: web });
  const image = sharp(path.join(web, "mygo.png"));
  const { width, height } = await image.metadata();
  const scale = height / 128;
  if (![1, 2].includes(scale)) throw Error("原生卡片高度错误 " + height);
  await image.resize(width / scale).flatten({ background: "#fff" }).png().toFile(path.join(dir, "mygo.png"));
  writeFileSync(path.join(dir, "mygo.json"), JSON.stringify({ frame: { W: width / scale, H: height / scale } }));
}

// MyGo 的消息列宽、正文字号、标题栏和输入区有意与 Electron 不同，版面以 layout.json 里确认过的结果为准。
// 内容、标题、折叠状态和控件是否存在仍与 Electron 核对。有意改版后先看截图，再用 --update 更新。
function checkLayout(name, actual, keys, tolerance) {
  const boxes = (measured[name] ??= { boxes: {}, pixels: {} }).boxes;
  const deltas = {};
  const failures = [];
  for (const key of keys) {
    if (!actual[key]) {
      failures.push("缺少 " + key);
      continue;
    }
    boxes[key] = Object.fromEntries(Object.entries(actual[key]).map(([dimension, value]) => [dimension, Math.round(value * 10) / 10]));
    if (updating) continue;
    for (const [dimension, value] of Object.entries(actual[key])) {
      const delta = value - layout[name]?.boxes[key]?.[dimension];
      deltas[key + "." + dimension] = Math.round(delta * 10) / 10;
      if (!Number.isFinite(delta) || Math.abs(delta) > tolerance(key, dimension)) failures.push(key + "." + dimension + " 偏差 " + delta);
    }
  }
  return { deltas, failures };
}

// 与 Electron 的像素差应当稳定在确认过的水平，突然变大或变小都说明画面变了。
function checkPixels(name, state, fraction) {
  measured[name].pixels[state] = Math.round(fraction * 10000) / 10000;
  if (updating || Math.abs(fraction - layout[name]?.pixels[state]) <= 0.02) return [];
  return [`${state} 像素差 ${(fraction * 100).toFixed(2)}%，确认过的是 ${((layout[name]?.pixels[state] ?? NaN) * 100).toFixed(2)}%`];
}

async function compare(f, dir) {
  const expected = read(path.join(dir, "electron.json"));
  const actual = read(path.join(dir, "mygo.json"));
  const report = { deltas: {}, pixels: {}, failures: [] };
  if (expected.title !== actual.title) report.failures.push("活动标题不匹配");
  // 系统排版的中文宽度略有出入，气泡左侧和宽度放宽，右边缘单独核对。
  const { deltas, failures } = checkLayout(f.name, actual, Object.keys(expected).filter((key) => key !== "title" && key !== "formulas"),
    (key, dimension) => key === "user" && ["X", "W"].includes(dimension) ? 12 : 3);
  report.deltas = deltas;
  report.failures.push(...failures);
  if (f.name === "widget") {
    for (const side of ["W", "H"]) if (Math.abs(actual.frame[side] - expected.frame[side]) > 3) report.failures.push("卡片尺寸 " + side);
  } else if (Math.abs(actual.user.X + actual.user.W - actual.answer.X - actual.answer.W) > 3) report.failures.push("用户气泡未与正文右边缘对齐");
  if (f.name === "widget") {
    // 整张图的 5% 容差可能漏掉消失的按钮。单独核对夹具中标题、进度条、按钮的深色像素。
    report.widget = {};
    for (const name of ["electron", "mygo"]) {
      const { data, info } = await sharp(path.join(dir, name + ".png")).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      if (info.width !== 468 || info.height !== 128) throw Error(name + " 卡片尺寸异常");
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
      if (counts.title < 200 || counts.progress < 2400 || counts.progress > 2800 || counts.button < 1800)
        report.failures.push(name + " 卡片内容缺失或进度异常");
    }
  }
  if (f.name === "math") {
    // 单个公式即使完全消失也达不到整屏的差异阈值，在两端各自的公式范围内检查笔画。
    // MyGo 正文字号更大，不同屏幕的抗锯齿也有出入，笔画总量会多出一半以上。
    if (expected.formulas?.length !== 2 || actual.formulas?.length !== 2) throw Error("应当同时出现行内和块级公式");
    report.formulas = [];
    for (const [i, bounds] of expected.formulas.entries()) {
      const { X, Y, W, H } = actual.formulas[i];
      const ink = async (name, bounds) => {
        const pixels = await sharp(path.join(dir, name + ".png")).extract(bounds).greyscale().raw().toBuffer();
        return pixels.reduce((sum, pixel) => sum + Math.max(0, 220 - pixel), 0);
      };
      const [electron, mygo] = await Promise.all([
        ink("electron", bounds), ink("mygo", { left: Math.round(X), top: Math.round(Y), width: Math.floor(W), height: Math.floor(H) })
      ]);
      report.formulas.push({ bounds, electron, mygo });
      if (electron < 1000 || mygo < electron * 0.5 || mygo > electron * 1.9) report.failures.push("公式笔画缺失或溢出");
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
    let dialog;
    if (f.name === "date" && suffix) {
      // 两端遮罩的灰度差正好在逐像素阈值附近，整屏比较会随机器跳动。遮罩单独核对深浅，像素只比较弹窗。
      const { X, Y, W, H } = actual.date;
      dialog = { left: Math.round(X), top: Math.round(Y), width: Math.floor(W), height: Math.floor(H) };
      const corner = async (name) => (await sharp(path.join(dir, name + suffix + ".png")).extract({ left: 0, top: 0, width: 40, height: 40 }).greyscale().raw().toBuffer())[0];
      report.scrim = { electron: await corner("electron"), mygo: await corner("mygo") };
      if (Math.abs(report.scrim.electron - report.scrim.mygo) > 50) report.failures.push("弹窗遮罩深浅不一致");
    }
    const fraction = await comparePixels(dir, suffix, dialog);
    report.pixels[f.name + suffix] = fraction;
    report.failures.push(...checkPixels(f.name, f.name + suffix, fraction));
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

// 使用同一组模拟响应，裁出有实际内容的区域，单独检查卡片和开关的位置。
async function comparePages() {
  const fixture = path.join(tmp, "pages.json");
  writeFileSync(fixture, JSON.stringify(cases[0]));
  execFileSync("go", ["test", "./internal/app", "./internal/settings", "-run", "^Test(Routines|SettingsPage)Fixture$", "-count=1"], {
    cwd: path.join(root, "native/mygo-desktop"),
    stdio: "inherit",
    env: { ...process.env, BINY_MYGO_PAGE_FIXTURE: fixture, BINY_MYGO_SHOTS: tmp }
  });
  // MyGo 的个人助手把例行任务放在对话右侧，没有对应的 Electron 页面，由原生测试核对内容，这里只留截图。
  const personal = ["personal-plan", "personal-runs"].map((name) => {
    cpSync(path.join(tmp, name + ".png"), path.join(output, name + ".png"));
    return `<a href="${name}.png"><img src="${name}.png" alt="MyGo ${name}"></a>`;
  });
  const html = [`<section><h2>个人助手 · 只有 MyGo</h2><div>${personal.join("")}</div></section>`];
  for (const { name } of cases) {
    const title = { history: "Computer History", computer: "Computer Use" }[name];
    const dir = path.join(output, name);
    // 原版设置是主窗口里的弹层，MyGo 是同样大小的独立窗口，各取自己的内容区。
    const crop = { left: 463, top: 91, width: 766, height: 738 };
    const crops = { electron: crop, mygo: { ...crop, left: 213, top: 1 } };
    cpSync(path.join(tmp, "settings-" + name + "-dark-new.png"), path.join(dir, "mygo.png"));
    const expected = read(path.join(dir, "electron.json"));
    const actual = read(path.join(tmp, name + ".json"));
    const failures = [];
    const labels = Object.keys(actual);
    if (labels.length !== { history: 1, computer: 4 }[name]) throw Error("缺少测量项 " + name);
    for (const label of labels) if (!expected[label]) failures.push("Electron 缺少 " + label);
    const checked = checkLayout(name, actual, labels, () => 3);
    failures.push(...checked.failures);
    for (const engine of ["electron", "mygo"]) {
      await sharp(path.join(dir, engine + ".png")).extract(crops[engine]).png().toFile(path.join(dir, engine + "-page.png"));
    }
    const pixels = await comparePixels(dir, "-page");
    failures.push(...checkPixels(name, name, pixels));
    if (failures.length) process.exitCode = 1;
    writeFileSync(path.join(dir, "comparison.json"), JSON.stringify({ crops, expected, actual, deltas: checked.deltas, pixels, failures }, null, 2) + "\n");
    console.log(name, { deltas: checked.deltas, pixels, failures });
    html.push(`<section><h2>${title} · 像素差 ${(pixels * 100).toFixed(2)}% · <a href="${name}/comparison.json">查看测量结果</a></h2>
      <div>${["electron", "mygo"].map(engine => `<a href="${name}/${engine}.png"><img src="${name}/${engine}-page.png" alt="${engine} ${title}"></a>`).join("")}</div></section>`);
  }
  return html;
}

try {
  const renderer = path.join(root, "src/desktop/renderer");
  const input = path.join(tmp, "input.json");
  writeFileSync(input, JSON.stringify(Object.fromEntries(cases.map((f) => [f.name, f]))));
  for (const f of cases) mkdirSync(path.join(output, f.name), { recursive: true });
  // 设置页的对拍稍后直接调用 go test，这里先编译好，到时使用缓存。
  const compiled = promisify(execFile)("go", pageMode ? ["test", "-run", "^$", "./internal/app", "./internal/settings"] : ["test", "-mod=readonly", "-c", "-o", appTests, "./internal/app"], {
    cwd: path.join(root, "native/mygo-desktop"), maxBuffer: 16_000_000
  });
  await Promise.all([compiled, build({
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
  })]);
  execFileSync(
    createRequire(import.meta.url)("electron"),
    [path.join(fixtures, "electron.cjs"), path.join(tmp, "renderer/index.html"), input, output],
    { env: { HOME: tmp, PATH: process.env.PATH, LANG: "zh_CN.UTF-8" }, stdio: "inherit", timeout: 60000 }
  );
  const sections = pageMode ? await comparePages() : [];
  if (!pageMode) for (const f of cases) {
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
    runAppTests(pattern, { BINY_MYGO_TEST_RUNTIME: path.join(root, "out/mygo/runtime"), BINY_MYGO_FIXTURE: data, BINY_MYGO_SHOTS: dir });
    sections.push(...(await compare(f, dir)));
  }
  writeFileSync(
    path.join(output, "index.html"),
    `<!doctype html>
    <html lang="zh-CN"><meta charset="utf-8"><title>MyGo 界面对拍</title>
    <style>body{font:14px system-ui;margin:2vw;color:#282828}h1,h2{font-size:16px}a{color:#256b72}
    div{display:grid;grid-template-columns:1fr 1fr;gap:1vw}img{width:100%}section{margin:32px 0}</style>
    <h1>左侧 Electron · 右侧 MyGo</h1>
    ${pageMode ? "<p>深色窗口，使用相同模拟数据。点击截图查看完整窗口。差异按内容区内任一颜色通道相差超过 24 的像素计算。</p>" : `<p>点击截图查看原图。原生交互截图包括 <a href="chat/mygo-reference.png">引用预览</a>、<a href="chat/mygo-backlinks.png">反向引用</a>、<a href="chat/mygo-selection.png">选区引用</a>。</p>`}
    ${sections.join("")}</html>`
  );
  if (!pageMode) checkReport();
  if (updating && !process.exitCode) writeFileSync(layoutFile, JSON.stringify({ ...layout, ...measured }, null, 2) + "\n");
} finally {
  if (process.env.BINY_MYGO_SHOTS) cpSync(output, path.resolve(process.env.BINY_MYGO_SHOTS), { recursive: true });
  rmSync(tmp, { recursive: true, force: true });
}
