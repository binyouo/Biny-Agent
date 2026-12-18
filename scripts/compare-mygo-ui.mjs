import { build } from "vite";
import react from "@vitejs/plugin-react";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { cpSync, mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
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
const { timelineItemDetail } = await tsImport("../src/desktop/bridge/itemDetail.ts", import.meta.url);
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

async function compare(f, dir) {
  const expected = read(path.join(dir, "electron.json"));
  const actual = read(path.join(dir, "mygo.json"));
  const report = { deltas: {}, pixels: {}, failures: [] };
  if (expected.title !== actual.title) report.failures.push("活动标题不匹配");
  for (const [key, box] of Object.entries(expected)) {
    if (key === "title" || key === "formulas") continue;
    for (const [dimension, value] of Object.entries(box)) {
      const delta = actual[key]?.[dimension] - value;
      report.deltas[key + "." + dimension] = Math.round(delta * 10) / 10;
      // System text shaping differs for CJK. Keep the bubble's right edge pinned separately.
      const tolerance = key === "user" && ["X", "W"].includes(dimension) ? 12 : 3;
      if (!Number.isFinite(delta) || Math.abs(delta) > tolerance) report.failures.push(key + "." + dimension);
    }
  }
  const right = (bubble) => bubble.X + bubble.W;
  if (Math.abs(right(expected.user) - right(actual.user)) > 3) report.failures.push("用户气泡右边缘");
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
  if (f.activity || f.dateDetail) suffixes.push("-expanded");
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
      { reply: "后台结论回复原文", mixed: "长提问与四阶段执行", source: "重复定位原文", math: "行内公式与分式", date: "日期引用", chat: "消息引用", thinking: "深色思考", tools: "窄屏命令" }[f.name] +
      { "": "", "-expanded": " · 展开", "-hover": " · 悬停" }[suffix];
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
    const rows = buildTimelineRows(turns, new WeakMap(), { sessionId: f.session.id, readOnly: false });
    const detailId = ["tools", "mixed"].includes(f.name) ? "call-1" : rows.find((row) => row.activity)?.activity.phases[0].id;
    const data = path.join(dir, "fixture.json");
    if (f.activity && !detailId) throw Error(f.name + " 缺少活动项");
    writeFileSync(data, JSON.stringify({ ...f, rows, detail: detailId && timelineItemDetail(turns, detailId) }));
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
} finally {
  if (process.env.BINY_MYGO_SHOTS) cpSync(output, path.resolve(process.env.BINY_MYGO_SHOTS), { recursive: true });
  rmSync(tmp, { recursive: true, force: true });
}
