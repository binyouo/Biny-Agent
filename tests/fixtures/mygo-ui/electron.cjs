/* eslint-disable @typescript-eslint/no-require-imports, no-undef */
// Run the production renderer in a hidden, sandboxed window. No preload, live IPC or network.
const { app, BrowserWindow, session } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const [html, input, output] = process.argv.slice(2);
const f = JSON.parse(fs.readFileSync(input));
app.setPath("userData", process.env.HOME);
app.whenReady().then(async () => {
  app.setActivationPolicy("accessory");
  session.defaultSession.webRequest.onBeforeRequest((e, cb) => cb({cancel: !/^(file|data|blob):/.test(e.url)}));
  const win = new BrowserWindow({ width:f.width, height:f.height, frame:false, show:false, webPreferences:{sandbox:true, backgroundThrottling:false} });
  const page = win.webContents;
  let failed = false;
  page.on("console-message", e => {
    if (e.level === "error") { failed = true; console.error(e.message); }
  });
  await win.loadFile(html);
  const rects = await page.executeJavaScript(`(async () => {
    const names = ["主导航","任务输入","发送消息","设置","添加附件"];
    const find = label => document.querySelector('[aria-label="'+label+'"]');
    const stop = performance.now()+8000;
    while (performance.now() < stop && (!find("任务输入") || !document.body.innerText.includes(${JSON.stringify(f.user)}) || !document.querySelector(".markdown-body table"))) await new Promise(requestAnimationFrame);
    await document.fonts.ready;
    await Promise.all(document.getAnimations().filter(a => a.effect.getTiming().iterations !== Infinity).map(a => a.finished.catch(()=>{})));
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    if (!document.body.innerText.includes(${JSON.stringify(f.user)}) || !document.querySelector(".markdown-body table")) throw Error(document.body.innerText.slice(0,500));
    const {x,y,width,height} = document.querySelector(".user-bubble").getBoundingClientRect();
    const result = {user:{X:x,Y:y,W:width,H:height}};
    for (const n of names) {
      if (!find(n)) throw Error(n+" absent "+Array.from(document.querySelectorAll("[aria-label]"),x=>x.ariaLabel));
      const {x,y,width,height}=find(n).getBoundingClientRect();
      result[n]={X:x,Y:y,W:width,H:height};
    }
    return result;
  })()`);
  if (failed) throw Error("基线渲染出现错误");
  fs.writeFileSync(path.join(output,"electron.json"),JSON.stringify(rects,null,2)+"\n");
  const image = await page.capturePage();
  fs.writeFileSync(path.join(output,"electron.png"),image.toPNG({scaleFactor:1}));
  app.exit(0);
}).catch(err=>{ console.error(String(err));app.exit(1); });
