// 用固定的对话记录逐个渲染 MyGo 的聊天画面和设置页，核对版面、标题和实际画出的内容，并生成可以直接查看的截图报告。
// 用法：node scripts/check-mygo-scenes.mjs [--pages] [--update]。聊天画面需要先构建 out/mygo/runtime。
// 版面以 layout.json 里在 macOS 上确认过的结果为准。有意改版后先看截图，再用 --update 更新。
import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, statSync, readFileSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import os from "node:os";
import sharp from "sharp";
import { tsImport } from "tsx/esm/api";
import { pages } from "../tests/fixtures/mygo-ui/pages.mjs";
import { scenarios } from "../tests/fixtures/mygo-ui/scenarios.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const project = path.join(root, "native/mygo-desktop");
const fixtures = path.join(root, "tests/fixtures/mygo-ui");
const read = (file) => JSON.parse(readFileSync(file, "utf8"));
const { buildSessionTimeline } = await tsImport("../src/presentation/sessionTimeline.ts", import.meta.url);
const { buildTimelineRows } = await tsImport("../src/desktop/bridge/timelineRows.ts", import.meta.url);
const { BridgeTaskTranscript } = await tsImport("../src/desktop/bridge/taskView.ts", import.meta.url);
const { timelineItemDetail, findTool } = await tsImport("../src/desktop/bridge/itemDetail.ts", import.meta.url);
const pageMode = process.argv.includes("--pages");
const updating = process.argv.includes("--update");
const chat = scenarios(read(path.join(fixtures, "chat.json")));
const cases = pageMode
  ? pages(chat.find((f) => f.name === "chat"), read(path.join(project, "internal/settings/testdata/settings.json")).snapshot)
  : chat;
const layoutFile = path.join(fixtures, "layout.json");
const layout = read(layoutFile);
const measured = {};
const tmp = mkdtempSync(path.join(os.tmpdir(), "mygo-scenes-"));
const output = path.join(tmp, "shots");
const appTests = path.join(tmp, "app.test");
// 每个场景都要运行一次原生测试，先编译成一个程序，避免反复链接。
const runAppTests = (pattern, env) => execFileSync(appTests, ["-test.count=1", "-test.run", pattern], {
  cwd: path.join(project, "internal/app"), stdio: "inherit", timeout: 120000, env: { ...process.env, ...env }
});

const labels = { agentFailure: "子代理失败与父子代理消息", agent: "子代理与内部脚本", widget: "交互卡片内容", script: "脚本和内部调用", reply: "后台结论回复原文", mixed: "长提问与四阶段执行", source: "重复定位原文", math: "行内公式与分式", date: "日期引用", chat: "消息引用", thinking: "深色思考", tools: "窄屏命令", history: "Computer History", computer: "Computer Use" };
const states = { "": "", "-expanded": " · 展开", "-hover": " · 悬停", "-collapsed": " · 收起卡片" };

// 每个场景必须采集的状态，漏跑展开步骤时不会空报成功。
function requiredStates(name) {
  const required = [""];
  if (["agent", "agentFailure", "date", "mixed", "script", "thinking", "tools"].includes(name)) required.push("-expanded");
  if (["agent", "agentFailure"].includes(name)) required.push("-collapsed");
  if (name === "thinking") required.push("-hover");
  return required;
}

// 空白图的熵不到 0.01，内容最少的卡片也接近 1。
async function checkShot(file) {
  if ((await sharp(file).removeAlpha().stats()).entropy < 0.5) throw Error(path.basename(file) + " 截图是空白的");
}

// 透明的工具栏仍有位置和可访问的按钮。逐个按钮与静止时的像素比较，缺少的图标不会淹没在整屏里。
async function hoverChanges(dir, toolbar) {
  const size = 26;
  const pitch = Math.round((toolbar.W - size) / 4);
  const width = pitch * 4 + size;
  const crop = (suffix) => sharp(path.join(dir, "mygo" + suffix + ".png"))
    .extract({ left: Math.round(toolbar.X), top: Math.round(toolbar.Y), width, height: size }).removeAlpha().raw().toBuffer();
  const [rest, hover] = await Promise.all([crop(""), crop("-hover")]);
  const counts = Array(5).fill(0);
  for (let i = 0; i < rest.length; i += 3) {
    const x = (i / 3) % width;
    if (x % pitch < size && Math.abs(rest[i] - hover[i]) > 24) counts[Math.floor(x / pitch)]++;
  }
  return counts;
}

// 无窗测试画不出原生网页视图，在真实的 WebKit 窗口里回放同一个工具结果，只取卡片内容区。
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

function checkLayout(name, actual, tolerance) {
  const { title, ...found } = actual;
  const confirmed = layout[name] ?? { boxes: {} };
  const boxes = {};
  const failures = [];
  for (const key of updating ? Object.keys(found).filter((key) => key !== "formulas") : Object.keys(confirmed.boxes)) {
    if (!found[key]) {
      failures.push("缺少 " + key);
      continue;
    }
    boxes[key] = Object.fromEntries(Object.entries(found[key]).map(([side, value]) => [side, Math.round(value * 10) / 10]));
    if (updating) continue;
    for (const [side, value] of Object.entries(found[key])) {
      const delta = value - confirmed.boxes[key][side];
      if (!Number.isFinite(delta) || Math.abs(delta) > tolerance(key, side)) failures.push(key + "." + side + " 偏差 " + delta);
    }
  }
  measured[name] = { ...title && { title }, boxes };
  if (!updating) {
    if (!Object.keys(confirmed.boxes).length) failures.push("layout.json 没有这个场景");
    if (title !== confirmed.title) failures.push(`活动标题是「${title}」，应为「${confirmed.title}」`);
  }
  return failures;
}

async function check(f, dir) {
  const actual = read(path.join(dir, "mygo.json"));
  // 系统排版的中文宽度略有出入，气泡左侧和宽度放宽，右边缘单独核对。
  const report = { failures: checkLayout(f.name, actual, (key, side) => key === "user" && ["X", "W"].includes(side) ? 12 : 3) };
  if (f.name === "widget") {
    // 核对夹具中标题、进度条、按钮的深色像素，按钮消失时能发现。
    const { data, info } = await sharp(path.join(dir, "mygo.png")).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    if (info.width !== 468 || info.height !== 128) throw Error("卡片尺寸异常");
    const counts = { title: 0, progress: 0, button: 0 };
    for (let i = 0; i < data.length; i += 3) {
      if (data[i] >= 100 || data[i + 1] >= 160 || data[i + 2] >= 160) continue;
      const x = (i / 3) % info.width;
      const y = Math.floor(i / 3 / info.width);
      if (y < 42) counts.title++;
      else if (y < 60) counts.progress++;
      else if (x < 124) counts.button++;
    }
    report.widget = counts;
    if (counts.title < 200 || counts.progress < 2400 || counts.progress > 2800 || counts.button < 1800) report.failures.push("卡片内容缺失或进度异常");
  } else if (Math.abs(actual.user.X + actual.user.W - actual.answer.X - actual.answer.W) > 3) report.failures.push("用户气泡未与正文右边缘对齐");
  if (f.name === "math") {
    if (actual.formulas?.length !== 2) throw Error("应当同时出现行内和块级公式");
    report.formulas = await Promise.all(actual.formulas.map(async ({ X, Y, W, H }) => {
      const pixels = await sharp(path.join(dir, "mygo.png")).extract({ left: Math.round(X), top: Math.round(Y), width: Math.floor(W), height: Math.floor(H) }).greyscale().raw().toBuffer();
      return pixels.reduce((sum, pixel) => sum + Math.max(0, 220 - pixel), 0);
    }));
    if (report.formulas.some((ink) => ink < 1000)) report.failures.push("公式笔画缺失");
  }
  if (f.name === "thinking") {
    report.hover = await hoverChanges(dir, actual.toolbar);
    if (report.hover.some((n) => n < 12)) report.failures.push("悬停按钮未显示");
  }
  return await finish(f.name, dir, report);
}

async function finish(name, dir, report) {
  writeFileSync(path.join(dir, "report.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(name, report);
  if (report.failures.length) process.exitCode = 1;
  const sections = [];
  for (const suffix of requiredStates(name)) {
    await checkShot(path.join(dir, "mygo" + suffix + ".png"));
    const src = `${name}/mygo${suffix}.png`;
    sections.push(`<section><h2>${labels[name]}${states[suffix]} · <a href="${name}/report.json">查看核对结果</a></h2><a href="${src}"><img src="${src}" alt="${labels[name]}${states[suffix]}"></a></section>`);
  }
  return sections;
}

// 使用同一组模拟响应渲染个人助手的例行任务和两个设置页。
async function checkPages() {
  const fixture = path.join(tmp, "pages.json");
  writeFileSync(fixture, JSON.stringify(cases[0]));
  execFileSync("go", ["test", "./internal/app", "./internal/settings", "-run", "^Test(Routines|SettingsPage)Fixture$", "-count=1"], {
    cwd: project, stdio: "inherit", env: { ...process.env, BINY_MYGO_PAGE_FIXTURE: fixture, BINY_MYGO_SHOTS: tmp }
  });
  const sections = ["personal-plan", "personal-runs"].map((name) => {
    cpSync(path.join(tmp, name + ".png"), path.join(output, name + ".png"));
    return `<section><h2>个人助手</h2><a href="${name}.png"><img src="${name}.png" alt="${name}"></a></section>`;
  });
  for (const { name } of cases) {
    const dir = path.join(output, name);
    cpSync(path.join(tmp, "settings-" + name + "-dark-new.png"), path.join(dir, "mygo.png"));
    sections.push(...await finish(name, dir, { failures: checkLayout(name, read(path.join(tmp, name + ".json")), () => 3) }));
  }
  return sections;
}

async function checkChats() {
  execFileSync("go", ["test", "-mod=readonly", "-c", "-o", appTests, "./internal/app"], { cwd: project, stdio: "inherit" });
  const sections = [];
  for (const f of cases) {
    const dir = path.join(output, f.name);
    const turns = buildSessionTimeline(f.events, []);
    if (f.name === "widget") {
      if (process.platform !== "darwin") {
        console.log("跳过交互卡片：只在 macOS 上使用系统 WebKit。");
        continue;
      }
      await captureWidget(turns, dir);
      sections.push(...await check(f, dir));
      continue;
    }
    const rows = buildTimelineRows(turns, new WeakMap(), { sessionId: f.session.id, readOnly: false });
    const detailId = f.name === "script" ? "script" : ["tools", "mixed"].includes(f.name) ? "call-1" : rows.find((row) => row.activity)?.activity.phases[0].id;
    if (f.activity && !detailId) throw Error(f.name + " 缺少活动项");
    let task, detail = detailId && timelineItemDetail(turns, detailId);
    if (f.inspection) {
      const transcript = new BridgeTaskTranscript(f.inspection.taskRunId, undefined, async () => f.inspection);
      task = await transcript.read(findTool(turns, "task-1"), f.inspection.name, f.session.id);
      detail = timelineItemDetail(transcript.turns, "script");
      if ((!detail && f.name === "agent") || !task.rows.length) throw Error("缺少子代理执行详情");
    }
    const data = path.join(dir, "fixture.json");
    writeFileSync(data, JSON.stringify({ ...f, rows, task, detail }));
    runAppTests(f.name === "chat" ? "^Test(ChatFixture|MessageSelectionQuote|MessageReferenceAndCopyMenus)$" : "^TestChatFixture$",
      { BINY_MYGO_TEST_RUNTIME: path.join(root, "out/mygo/runtime"), BINY_MYGO_FIXTURE: data, BINY_MYGO_SHOTS: dir });
    sections.push(...await check(f, dir));
  }
  return sections;
}

try {
  for (const f of cases) mkdirSync(path.join(output, f.name), { recursive: true });
  const sections = await (pageMode ? checkPages() : checkChats());
  const html = `<!doctype html>
    <html lang="zh-CN"><meta charset="utf-8"><title>MyGo 画面核对</title>
    <style>body{font:14px system-ui;margin:2vw;color:#282828}h1,h2{font-size:16px}a{color:#256b72}img{max-width:100%}section{margin:32px 0}</style>
    <h1>MyGo 画面核对</h1>
    ${pageMode ? "" : `<p>原生交互截图包括 <a href="chat/mygo-reference.png">引用预览</a>、<a href="chat/mygo-backlinks.png">反向引用</a>、<a href="chat/mygo-selection.png">选区引用</a>。</p>`}
    ${sections.join("")}</html>`;
  writeFileSync(path.join(output, "index.html"), html);
  for (const [, file] of html.matchAll(/(?:src|href)="([^"]+)"/gu)) if (!statSync(path.join(output, file)).size) throw Error("报告文件为空 " + file);
  if (updating && !process.exitCode) writeFileSync(layoutFile, JSON.stringify({ ...layout, ...measured }, null, 2) + "\n");
} finally {
  if (process.env.BINY_MYGO_SHOTS) cpSync(output, path.resolve(process.env.BINY_MYGO_SHOTS), { recursive: true });
  rmSync(tmp, { recursive: true, force: true });
}
