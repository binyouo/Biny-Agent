import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { test } from "node:test";
import { defaultConfig } from "../src/config/schema.js";
import type { BrowserLiveUpdate } from "../src/desktop/bridge/browserLive.js";
import type { DesktopBrowserSnapshot } from "../src/desktop/protocol.js";
import { BridgeClient } from "./fixtures/mygo-bridge-client.mjs";

// 使用真实 Electron 和临时 HOME，只在显式指定已打包的运行时时执行。
const runtime = process.env.BINY_MYGO_TEST_RUNTIME;
const electron = runtime && path.resolve(runtime, "../electron/Electron.app/Contents/MacOS/Electron");

const page = `<!doctype html><meta charset="utf-8"><title>实时页面</title><body style="margin:0;height:3000px">
<input id="field" style="position:absolute;left:20px;top:20px;width:200px;height:24px">
<select id="pick" style="position:absolute;left:20px;top:60px;width:200px;height:24px"><option>一</option><optgroup label="更多"><option>二</option><option disabled>三</option></optgroup></select>
<div id="drag" draggable="true" style="position:absolute;left:20px;top:100px;width:80px;height:40px;background:red"></div>
<div id="drop" style="position:absolute;left:250px;top:100px;width:80px;height:40px;background:blue"></div>
<a id="open" href="/next" target="_blank" style="position:absolute;left:20px;top:160px">新标签</a>
<button id="ask" style="position:absolute;left:20px;top:200px;width:80px;height:30px">确认</button>
<script>
window.log = [];
drag.ondragstart = e => e.dataTransfer.setData("text/plain", "拖动内容");
drop.ondragover = e => e.preventDefault();
drop.ondrop = e => { e.preventDefault(); log.push("drop " + e.dataTransfer.getData("text/plain")); };
pick.onchange = () => log.push("pick " + pick.value);
ask.onclick = () => log.push("confirm " + confirm("继续吗？"));
field.onkeydown = e => { if (e.key === "Enter") log.push("enter"); };
setInterval(() => { document.title = JSON.stringify([field.value, Math.round(scrollY), innerWidth, innerHeight, log]); }, 30);
</script>`;

// 请求的返回值不会唤醒测试客户端的等待，这里直接轮询。
async function until<T>(find: () => T, what: string): Promise<NonNullable<T>> {
  for (const deadline = Date.now() + 8_000; ;) {
    const value = find();
    if (value) return value;
    assert.ok(Date.now() < deadline, `等待超时：${what}`);
    await new Promise((resolve) => { setTimeout(resolve, 20); });
  }
}

test("共享浏览器标签在面板里实时显示并接受操作", {
  skip: process.platform !== "darwin" || !runtime || !electron, timeout: 60_000
}, async () => {
  const root = mkdtempSync("/tmp/biny-live-");
  const server = createServer((_request, response) => { response.setHeader("content-type", "text/html"); response.end(page); });
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/`;
  mkdirSync(path.join(root, "Library/Application Support/Biny"), { recursive: true });
  mkdirSync(path.join(root, ".config/biny"), { recursive: true });
  writeFileSync(path.join(root, ".config/biny/config.json"), JSON.stringify(defaultConfig), { mode: 0o600 });
  const env = { HOME: root, PATH: process.env.PATH, LANG: "zh_CN.UTF-8", BINY_MYGO_SHARED: "1" };
  const client = new BridgeClient(path.join(runtime!, "shared"), { root, env }, { node: electron });
  try {
    await client.call("hello", { protocol: 2 });
    mkdirSync(path.join(root, "project"));
    const { project } = await client.openProject(path.join(root, "project"));
    const opened = await client.desktop("browserAction", project.id, { type: "new", url }) as DesktopBrowserSnapshot;
    const tabId = opened.activeId!;
    const latest = (): DesktopBrowserSnapshot | undefined => client.events.findLast((event: { method?: string }) => event.method === "browserState")?.payload;
    const state = (): [string, number, number, number, string[]] | undefined => {
      const title = latest()?.tabs.find(({ id }) => id === tabId)?.title;
      return title?.startsWith("[") ? JSON.parse(title) : undefined;
    };
    const pageShows = async (check: (value: [string, number, number, number, string[]]) => boolean, what: string): Promise<void> => {
      await until(() => { const value = state(); return value && check(value); }, what);
    };
    await pageShows(() => true, "页面加载");
    const input = async (...events: object[]): Promise<void> => { await client.desktop("browserLiveInput", project.id, tabId, events); };
    const click = async (x: number, y: number): Promise<void> => {
      await input({ type: "move", x, y, modifiers: 0, pressed: false }, { type: "press", x, y, modifiers: 0, button: "left", clicks: 1 }, { type: "release", x, y, modifiers: 0, button: "left", clicks: 1 });
    };

    await client.desktop("browserLiveShow", project.id, tabId, { x: 100, y: 100, width: 500, height: 400 });
    // 与界面相同：取到一份变化后再取下一份。
    const seen: BrowserLiveUpdate = {};
    let shown = true;
    const reading = (async () => {
      for (;;) {
        const update = await client.desktop("browserLiveNext", project.id, tabId) as BrowserLiveUpdate | null;
        if (!update) break;
        Object.assign(seen, update);
      }
      shown = false;
    })();
    reading.catch(() => undefined);
    const frame = await until(() => seen.frame, "第一帧画面");
    assert.deepEqual([frame.width, frame.height], [500, 400]);
    assert.equal(Buffer.from(frame.image, "base64").readUInt16BE(0), 0xffd8, "画面是 JPEG");
    await pageShows(([, , width, height]) => width === 500 && height === 400, "网页视口与面板一致");

    await click(60, 32);
    assert.equal(await until(() => seen.cursor, "指针形状"), "text");
    assert.equal((await until(() => seen.caret, "输入位置")).x, 20);
    await input({ type: "compose", text: "ni", caret: 2 }, { type: "text", text: "你好" }, { type: "keyDown", key: "a", text: "a", modifiers: 0 }, { type: "keyUp", key: "a", modifiers: 0 });
    await pageShows(([name]) => name === "你好a", "输入法和按键");
    await input({ type: "command", command: "selectAll" }, { type: "keyDown", key: "Backspace", modifiers: 0 }, { type: "keyDown", key: "Enter", modifiers: 0 });
    await pageShows(([name, , , , log]) => name === "" && log.includes("enter"), "编辑命令");

    await click(60, 72);
    const choices = await until(() => seen.choices, "下拉选项");
    assert.deepEqual(choices.items.map(({ label, group, disabled }) => [label, group, disabled]), [["一", undefined, false], ["二", "更多", false], ["三", "更多", true]]);
    assert.deepEqual([choices.selected, choices.x, choices.y], [0, 20, 60]);
    await input({ type: "choose", index: 1 });
    await pageShows(([, , , , log]) => log.includes("pick 二"), "选择下拉项");

    await input({ type: "press", x: 40, y: 120, modifiers: 0, button: "left", clicks: 1 });
    for (const x of [46, 60, 90, 200, 280]) await input({ type: "move", x, y: 120, modifiers: 0, pressed: true });
    await input({ type: "move", x: 285, y: 120, modifiers: 0, pressed: true }, { type: "release", x: 285, y: 120, modifiers: 0, button: "left", clicks: 1 });
    await pageShows(([, , , , log]) => log.includes("drop 拖动内容"), "网页内拖放");

    await click(60, 215);
    const dialog = await until(() => seen.dialog, "网页弹窗");
    assert.deepEqual(dialog, { confirm: true, message: "继续吗？" });
    await input({ type: "dialog", accept: true });
    await pageShows(([, , , , log]) => log.includes("confirm true"), "回答弹窗");

    await input({ type: "wheel", x: 200, y: 300, modifiers: 0, deltaX: 0, deltaY: 120 });
    await pageShows(([, scroll]) => scroll === 120, "滚动");
    await client.desktop("browserLiveShow", project.id, tabId, { x: 100, y: 100, width: 640, height: 300 });
    await pageShows(([, , width, height]) => width === 640 && height === 300, "缩放视口");
    await until(() => seen.frame?.width === 640 || undefined, "缩放后的画面");

    await input({ type: "wheel", x: 200, y: 200, modifiers: 0, deltaX: 0, deltaY: -200 });
    await pageShows(([, scroll]) => scroll === 0, "滚回顶部");
    await click(35, 170);
    const second = await until(() => latest()!.tabs.find(({ id }) => id !== tabId), "网页打开新标签");
    assert.equal(second.url, `${url}next`);
    assert.equal(shown, true, "新标签出现时原画面仍在，由界面决定切换");
    await client.desktop("browserLiveShow", project.id, second.id, { x: 100, y: 100, width: 500, height: 400 });
    await reading;
    assert.ok((await client.desktop("browserLiveNext", project.id, second.id) as BrowserLiveUpdate).frame, "切换后显示新标签");
    const last = client.desktop("browserLiveNext", project.id, second.id).then(async (update: BrowserLiveUpdate | null) => {
      while (update) update = await client.desktop("browserLiveNext", project.id, second.id) as BrowserLiveUpdate | null;
    });
    await client.desktop("browserLiveShow", project.id, second.id, { $null: true });
    await last;
    await assert.rejects(client.desktop("browserLiveShow", project.id, "missing", { x: 0, y: 0, width: 100, height: 100 }), /标签不可用/u);
    await assert.rejects(client.desktop("browserLiveInput", project.id, tabId, [{ type: "script", code: "1" }]));
  } finally {
    await client.close();
    server.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
