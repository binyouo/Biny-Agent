/* eslint-disable @typescript-eslint/no-require-imports, no-undef */
// Run the production renderer in a hidden, sandboxed window. No preload, live IPC or network.
const { app, BrowserWindow, session } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const [html, input, output] = process.argv.slice(2);
app.setPath("userData", process.env.HOME);
app.on("window-all-closed", () => {});

// Retina 屏上的截图是逻辑尺寸的 2 倍，统一缩到 1 倍，与确认过的基准一致。
async function screenshot(page, region) {
  const image = await page.capturePage(region);
  const ratio = await page.executeJavaScript("devicePixelRatio");
  const { width, height } = image.getSize();
  return (ratio === 1 ? image : image.resize({ width: Math.round(width / ratio), height: Math.round(height / ratio), quality: "best" })).toPNG();
}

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
  if (f.page) {
    const button = (text) => [...document.querySelectorAll("button")].find((el) => el.innerText.trim() === text);
    await waitFor(() => button("例行任务") && window.fixtureMenu);
    if (f.name === "routines") button("例行任务").click();
    else {
      window.fixtureMenu("activity-settings");
      if (f.name === "computer") {
        await waitFor(() => button("Computer Use"));
        button("Computer Use").click();
      }
    }
    const target = { routines: "主动问候", history: "2235", computer: "1.2.3" }[f.name];
    await waitFor(() => document.body.innerText.includes(target));
    const selector = f.name === "routines" ? ".biny-personal-box"
      : f.name === "computer" ? ".computer-use-settings [role=switch]" : ".activity-switch";
    const boxes = {};
    for (const element of document.querySelectorAll(selector)) {
      const { x: X, y: Y, width: W, height: H } = element.getBoundingClientRect();
      boxes[element.getAttribute("aria-label")] = { X, Y, W, H };
    }
    return boxes;
  }
  if (f.reference) {
    await waitFor(() => find(".markdown-deeplink")?.title === "打开本地引用");
    const link = find(".markdown-deeplink");
    if (link.textContent !== f.reference.label || link.getAttribute("href") !== f.reference.uri)
      throw Error("引用链接不匹配");
  }
  if (expanded && (f.name === "source" || f.name === "reply")) {
    const link = find(f.name === "source" ? ".markdown-deeplink" : ".biny-reply-to");
    for (let i = 0; i < (f.name === "source" ? 2 : 1); i++) {
      link.focus();
      if (document.activeElement !== link) throw Error("引用不能获得焦点");
      link.click();
      await waitFor(() => document.activeElement.dataset.messageId === f.events[0].messageId);
    }
    return {};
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
  if (f.name === "widget") {
    const selector = '.chat-widget[data-executable="true"] iframe';
    const draft = '.chat-widget-actions [title="继续检查请求记录"]';
    const input = find('[aria-label="任务输入"]');
    if (expanded) {
      await waitFor(() => find('.chat-widget-actions [title="https://example.org/report"]')?.innerText === "打开链接");
      if (input.value !== "继续检查请求记录 " || document.querySelectorAll(".user-bubble").length !== 1)
        throw Error("草稿丢失或卡片自行发出了消息");
      return {};
    }
    await waitFor(() => find(selector)?.offsetHeight === 128 && find(draft)?.innerText === "填入输入框");
    if (input.value) throw Error("卡片未经确认修改了输入框");
    box("frame", selector);
    find(draft).click();
    await waitFor(() => input.value === "继续检查请求记录 " && !find(draft));
    return result;
  }
  if (f.name === "reply") {
    await waitFor(() => find(".biny-reply-to") && document.body.innerText.includes("后台核对完毕。"));
    const reply = find(".biny-reply-to");
    if (reply.innerText !== "回复自「" + f.user + "」") throw Error(reply.innerText);
    const { x, y, height } = reply.getBoundingClientRect();
    result.reply = { X: x, Y: y, H: height };
    box("notice", ".automated-turn-label");
    box("conclusion", ".biny-reply-to ~ * .markdown-body");
  }
  box("user", ".user-bubble");
  const answer = f.inspection ? ".subagent-entry ~ .execution-assistant-step .markdown-body" : ".execution-assistant-step .markdown-body";
  if (f.inspection) {
    await waitFor(() => find(".subagent-card[open] .subagent-model")?.innerText === "demo-1" &&
      find(".subagent-transcript strong")?.innerText === "请求编号" && find(answer));
    const heading = find(".subagent-card-header");
    for (const label of ["检查请求记录", "文档助手", f.name === "agentFailure" ? "失败" : "已完成"]) if (!heading.innerText.includes(label)) throw Error("子代理标题缺少 " + label);
    if (expanded === "collapsed") {
      heading.click();
      await waitFor(() => find(".subagent-card:not([open])") && !find(".subagent-card-body") && find(answer));
      box("collapsedCard", ".subagent-card");
      box("collapsedAnswer", answer);
      return { collapsedCard: result.collapsedCard, collapsedAnswer: result.collapsedAnswer };
    }
    if (f.name === "agentFailure") {
      if (find(".subagent-card-outcome")?.innerText !== f.inspection.reason || find(".subagent-messages")?.open !== false)
        throw Error("子代理失败详情或消息折叠状态不正确");
      if (expanded) {
        find(".subagent-messages summary").click();
        await waitFor(() => find(".subagent-messages[open] strong")?.innerText === "本地记录");
        box("expandedCard", ".subagent-card");
        box("expandedAnswer", answer);
        return result;
      }
    }
    if (!expanded) {
      box("card", ".subagent-card");
      box("header", ".subagent-card-header");
      box("scroll", ".subagent-card-scroll");
      if (find(".chat-activity-rail")) throw Error("子代理的工具未折叠");
    }
  }
  box("answer", answer);
  if (f.name === "chat") box("table", ".markdown-table-block table");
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
  if (f.activity || (f.inspection && expanded)) {
    if (expanded) {
      if (f.name === "script" || f.inspection) {
        find(".chat-activity-summary").click();
        await waitFor(() => find(".chat-tool-row"));
        find(".chat-tool-row").click();
        await waitFor(() => find(".script-calls-toggle"));
        if (find(".script-child-calls")) throw Error("内部调用未折叠");
        find(".script-calls-toggle").click();
        await waitFor(() => find(".script-child-call > button"));
        find(".script-child-call > button").click();
        await waitFor(() => find(".script-child-detail")?.innerText.includes("package demo"));
        for (const text of ["demo.go", "读取完成", "42", "300ms"]) {
          if (!find(".script-result").innerText.includes(text)) throw Error("脚本详情缺少 " + text);
        }
        box("rail", ".chat-activity-rail");
        box("script", ".script-result");
        box("calls", ".script-child-calls");
        box("expandedAnswer", answer);
        return { rail: result.rail, script: result.script, calls: result.calls, expandedAnswer: result.expandedAnswer };
      }
      if (f.name === "thinking") {
        find(".chat-activity-summary").click();
        await waitFor(() => find(".chat-activity-thinking")?.innerText.includes("先核对请求编号"));
      } else {
        find(".chat-activity-summary").click();
        await waitFor(() => find(".chat-tool-row"));
        if (f.name === "mixed") {
          const nodes = document.querySelectorAll(".chat-activity-phase");
          if (nodes.length !== 4 || !nodes[2].innerText.includes("复查执行结果") || !nodes[3].innerText.includes("attempt-2"))
            throw Error("四阶段执行顺序错误 " + find(".chat-activity-rail").innerText);
        }
        find(".chat-tool-row").click();
        await waitFor(() => find(".chat-tool-row-detail [aria-label=命令输出]")?.innerText.trim() === "attempt-1");
      }
      box("rail", ".chat-activity-rail");
      box("detail", f.name === "thinking" ? ".chat-think-body" : ".chat-tool-row-detail [aria-label=命令输出]");
      box("expandedAnswer", answer);
      return { rail: result.rail, detail: result.detail, expandedAnswer: result.expandedAnswer };
    }
    box("activity", ".chat-activity");
    result.titleStart = { X: find(".chat-activity-verb").getBoundingClientRect().x };
    const rest = find(".chat-activity-rest");
    // 隐藏元素的 innerText 会回退到 textContent，不能把悬停详情算进静止状态的标题。
    result.title = [find(".chat-activity-verb").innerText, rest.getClientRects().length ? rest.innerText : ""].join(" ").trim();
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
      const capture = (expanded) => page.executeJavaScript(`(${measure.toString()})(${JSON.stringify(f)},${JSON.stringify(expanded)})`);
      const rects = await capture(false);
      // 等待窗口合成器提交切页后的画面，隐藏窗口的第一帧可能仍是对话页。
      const settle = async () => {
        await page.capturePage();
        await page.executeJavaScript("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
      };
      if (f.page) await settle();
      const save = async (name) =>
        fs.writeFileSync(path.join(dir, name + ".png"), await screenshot(page));
      if (f.name === "widget") {
        const { X, Y, W, H } = rects.frame;
        const region = { x: Math.round(X), y: Math.round(Y), width: Math.round(W), height: Math.round(H) };
        fs.writeFileSync(path.join(dir, "electron.png"), await screenshot(page, region));
        await page.mainFrame.frames[0].executeJavaScript('document.querySelector("button").click()');
        await capture(true);
        await save("electron-window");
      } else await save("electron");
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
      if (f.name === "source" || f.name === "reply") await capture(true);
      if (f.activity || f.dateDetail || f.inspection) {
        Object.assign(rects, await capture(true));
        // 弹窗的淡入在合成器里进行，隐藏窗口的第一帧可能仍是淡入途中的画面。
        if (f.dateDetail) await settle();
        await save("electron-expanded");
      }
      if (f.inspection) {
        Object.assign(rects, await capture("collapsed"));
        await save("electron-collapsed");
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
