/* eslint-disable @typescript-eslint/no-require-imports, no-undef */
const { app, BrowserWindow, session } = require("electron");
const assert = require("node:assert/strict");
const path = require("node:path");
const root = process.argv[2];
app.setPath("userData", root);
app.setActivationPolicy("prohibited");
app.on("window-all-closed", () => {});
app.whenReady().then(async () => {
  let external = 0;
  session.defaultSession.webRequest.onBeforeRequest(({ url }, done) => {
    const cancel = !/^(file|about|data|blob):/.test(url);
    if (cancel) external++;
    done({ cancel });
  });
  for (const name of ["interactive", "incomplete", "music"]) {
    const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
    const page = win.webContents;
    await win.loadFile(path.join(root, name + ".html"));
    const frame = page.mainFrame.frames[0];
    const state = await frame.executeJavaScript(`(async () => {
      const end = performance.now() + 8000;
      const button = () => document.querySelector("button:not([disabled])");
      while (!button()) {
        if (performance.now() > end) throw Error("未找到可操作按钮");
        await new Promise(requestAnimationFrame);
      }
      const b = button();
      const before = b.textContent;
      if (!document.querySelector("canvas")) b.click();
      return [self.origin, typeof window.mygo, typeof window.biny, typeof require, before, b.textContent, b.getAttribute("aria-label")];
    })()`);
    assert.deepEqual(state.slice(0, 4), ["null", "undefined", "undefined", "undefined"]);
    if (name === "music") assert.equal(state[6], "播放音乐");
    else assert.deepEqual(state.slice(4, 6), name === "interactive" ? ["ready", "42"] : ["demo", "demo"]);
    win.destroy();
  }
  assert.equal(external, 0);
  app.exit(0);
}).catch(error => { console.error(error); app.exit(1); });
