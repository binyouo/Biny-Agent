/* eslint-disable @typescript-eslint/no-require-imports, no-undef */
// Run the production renderer in a hidden, sandboxed window. No preload, live IPC or network.
const { app, BrowserWindow, session } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const [html, input, output] = process.argv.slice(2);
app.setPath("userData", process.env.HOME);
app.on("window-all-closed", () => {});

async function measure(f, expanded) {
  const waitFor = async (test) => {
    const stop = performance.now() + 8000;
    while (!test()) {
      if (performance.now() >= stop) throw Error("未渲染 " + test + " " + document.body.innerText.slice(0, 500));
      await new Promise(requestAnimationFrame);
    }
    await document.fonts.ready;
    await Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect.getTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => {}))
    );
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  };
  const find = (selector) => document.querySelector(selector);
  await waitFor(() => document.body.innerText.includes(f.user) && find(".execution-assistant-step .markdown-body"));
  if (f.reference) {
    await waitFor(() => find(".markdown-deeplink")?.title === "打开本地引用");
    const link = find(".markdown-deeplink");
    if (link.textContent !== f.reference.label || link.getAttribute("href") !== f.reference.uri)
      throw Error("引用链接不匹配");
  }
  if (f.name === "math") {
    await waitFor(() => document.querySelectorAll(".markdown-body .katex").length === 2 && find(".katex-display .mfrac"));
  }
  const result = {};
  function box(key, selector) {
    const { x, y, width, height } = find(selector).getBoundingClientRect();
    result[key] = { X: x, Y: y, W: width, H: height };
  }
  if (f.name === "math") {
    result.formulas = Array.from(document.querySelectorAll(".markdown-body .katex"), (formula) => {
      const parts = Array.from(formula.querySelectorAll(".katex-html > .base"), (part) => part.getBoundingClientRect());
      if (!parts.length) throw Error("缺少公式正文");
      const left = Math.floor(Math.min(...parts.map(b => b.left))) - 2;
      const top = Math.floor(Math.min(...parts.map(b => b.top))) - 4;
      return { left, top, width: Math.ceil(Math.max(...parts.map(b => b.right))) - left + 2,
        height: Math.ceil(Math.max(...parts.map(b => b.bottom))) - top + 8 };
    });
  }
  box("user", ".user-bubble");
  box("answer", ".execution-assistant-step .markdown-body");
  for (const n of ["主导航", "任务输入", "发送消息", "设置", "添加附件"]) box(n, '[aria-label="' + n + '"]');
  if (f.name === "date" && expanded) {
    find(".markdown-deeplink").click();
    await waitFor(() => find(".date-reference-dialog")?.innerText.includes("读取本机日历"));
    const dialog = find(".date-reference-dialog");
    const labels = ["日期详情", "Asia/Shanghai", f.user, "工作事实", "索引会话 s1 的原文", "一次性任务", "运行记录", "本机日历"];
    if (!labels.every(text => dialog.innerText.includes(text))) throw Error("日期详情缺失");
    box("date", ".date-reference-dialog");
    return { date: result.date };
  }
  if (f.activity) {
    if (expanded) {
      if (f.name === "thinking") {
        find(".chat-phase-avatar").click();
        await waitFor(() => find(".chat-activity-thinking")?.innerText.includes("先核对请求编号"));
      } else {
        find(".chat-activity-summary").click();
        await waitFor(() => find(".chat-tool-row"));
        find(".chat-tool-row").click();
        await waitFor(() => find(".chat-tool-row-detail [aria-label=命令输出]")?.innerText.trim() === "attempt-1");
      }
      box("rail", ".chat-activity-rail");
      box("detail", f.name === "thinking" ? ".chat-activity-thinking" : ".chat-tool-row-detail [aria-label=命令输出]");
      box("expandedAnswer", ".execution-assistant-step .markdown-body");
      return { rail: result.rail, detail: result.detail, expandedAnswer: result.expandedAnswer };
    }
    box("activity", ".chat-activity");
    result.titleStart = { X: find(".chat-activity-verb").getBoundingClientRect().x };
    result.title = find(".chat-activity-summary").innerText.trim().replace(/\s+/gu, " ");
    if (find(".chat-activity-rail")) throw Error("初始活动未折叠");
  }
  return result;
}
app
  .whenReady()
  .then(async () => {
    app.setActivationPolicy("accessory");
    session.defaultSession.webRequest.onBeforeRequest((e, cb) => cb({ cancel: !/^(file|data|blob):/.test(e.url) }));
    for (const f of Object.values(JSON.parse(fs.readFileSync(input)))) {
      const dir = path.join(output, f.name);
      const win = new BrowserWindow({
        width: f.width,
        height: f.height,
        frame: false,
        show: false,
        enableLargerThanScreen: true,
        webPreferences: { sandbox: true, backgroundThrottling: false }
      });
      const page = win.webContents;
      let failed = false;
      page.on("console-message", (e) => {
        if (e.level === "error") {
          failed = true;
          console.error(e.message);
        }
      });
      await win.loadFile(html, { search: f.name });
      const capture = (expanded) => page.executeJavaScript(`(${measure.toString()})(${JSON.stringify(f)},${expanded})`);
      const rects = await capture(false);
      const save = async (name) =>
        fs.writeFileSync(path.join(dir, name + ".png"), (await page.capturePage()).toPNG({ scaleFactor: 1 }));
      await save("electron");
      if (f.name === "thinking") {
        const { X, Y, W, H } = rects.activity;
        page.sendInputEvent({ type: "mouseMove", x: Math.round(X + W / 2), y: Math.round(Y + H / 2) });
        rects.toolbar = await page.executeJavaScript(`(async () => {
          const buttons = document.querySelector(".assistant-actions-buttons");
          const stop = performance.now() + 3000;
          while (getComputedStyle(buttons).opacity !== "1") {
            if (performance.now() > stop) throw Error("悬停未显示回复工具栏");
            await new Promise(requestAnimationFrame);
          }
          for (const name of ["复制回复", "朗读回复", "添加表情回应", "更多回复操作", "重新生成"]) {
            if (!buttons.querySelector('[aria-label="' + name + '"]')) throw Error("缺少按钮 " + name);
          }
          const { x, y, width, height } = buttons.getBoundingClientRect();
          return { X: x, Y: y, W: width, H: height };
        })()`);
        await save("electron-hover");
      }
      if (f.activity || f.dateDetail) {
        Object.assign(rects, await capture(true));
        await save("electron-expanded");
      }
      win.destroy();
      if (failed) throw Error("基线渲染出现错误");
      fs.writeFileSync(path.join(dir, "electron.json"), JSON.stringify(rects, null, 2) + "\n");
    }
    app.exit(0);
  })
  .catch((err) => {
    console.error(String(err));
    app.exit(1);
  });
