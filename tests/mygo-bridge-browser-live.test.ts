import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import { defaultConfig } from "../src/config/schema.js";
import type { BrowserLiveUpdate } from "../src/desktop/bridge/browserLive.js";
import type { DesktopBrowserSnapshot } from "../src/desktop/protocol.js";
import { requestBrowser } from "../src/tools/browser.js";
import { primaryBrowserModifier } from "../src/browser/keyInput.js";
import { BridgeClient, createSharedSandbox, packagedElectron } from "./fixtures/mygo-bridge-client.mjs";

// 使用真实 Electron 和临时 HOME，只在显式指定已打包的运行时时执行。
const runtime = process.env.BINY_MYGO_TEST_RUNTIME;

const page = `<!doctype html><meta charset="utf-8"><title>实时页面</title><body style="margin:0;height:3000px">
<input id="field" style="position:absolute;left:20px;top:20px;width:200px;height:24px">
<select id="pick" style="position:absolute;left:20px;top:60px;width:200px;height:24px"><option>一</option><optgroup label="更多"><option>二</option><option disabled>三</option></optgroup></select>
<div id="drag" draggable="true" style="position:absolute;left:20px;top:100px;width:80px;height:40px;background:red"></div>
<div id="drop" style="position:absolute;left:250px;top:100px;width:80px;height:40px;background:blue"></div>
<a id="open" href="/next" target="_blank" style="position:absolute;left:20px;top:160px">新标签</a>
<button id="ask" style="position:absolute;left:20px;top:200px;width:80px;height:30px">确认</button>
<button id="notify" style="position:absolute;left:20px;top:240px;width:80px;height:30px">通知</button>
<a id="save" href="/report.txt" style="position:absolute;left:20px;top:280px">下载</a>
<button id="paint" style="position:absolute;left:120px;top:200px;width:80px;height:30px">换色</button><div id="haze"></div>
<script>
window.log = [];
drag.ondragstart = e => e.dataTransfer.setData("text/plain", "拖动内容");
drop.ondragover = e => e.preventDefault();
drop.ondrop = e => { e.preventDefault(); log.push("drop " + e.dataTransfer.getData("text/plain")); };
pick.onchange = () => log.push("pick " + pick.value);
ask.onclick = () => log.push("confirm " + confirm("继续吗？"));
const request = async () => log.push("notify " + await Notification.requestPermission());
notify.onclick = request;
let painted = 0;
paint.onclick = () => {
  document.body.style.background = "rgb(" + 60 * ++painted + ",0,0)";
  haze.innerHTML = '<p style="position:absolute;left:400px;top:20px;filter:blur(5px);will-change:transform">画面</p>'.repeat(300);
};
if (location.pathname === "/unwatched") request();
if (location.pathname === "/guard") onbeforeunload = e => { e.preventDefault(); };
field.onkeydown = e => { if (e.key === "Enter") log.push("enter"); else if ((e.metaKey || e.ctrlKey) && e.key === "b") log.push((e.metaKey ? "⌘" : "^") + e.key); };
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

const options = { skip: !runtime, timeout: 60_000 };

const primary = primaryBrowserModifier();

/** 在临时主目录里启动共享模式的后台，打开一个项目，结束后清理。 */
async function withBrowser(run: (context: { client: InstanceType<typeof BridgeClient>; root: string; url: string; project: { id: string } }) => Promise<void>): Promise<void> {
  const sandbox = createSharedSandbox("biny-live-");
  const { root } = sandbox;
  const server = createServer((request, response) => {
    if (request.url === "/report.txt") response.setHeader("content-disposition", "attachment");
    response.setHeader("content-type", request.url === "/report.txt" ? "text/plain" : "text/html");
    response.end(request.url === "/report.txt" ? "报告正文" : page);
  });
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/`;
  writeFileSync(path.join(root, ".config/biny/config.json"), JSON.stringify(defaultConfig), { mode: 0o600 });
  const client = new BridgeClient(path.join(runtime!, "shared"), sandbox, { node: packagedElectron(runtime) });
  try {
    await client.call("hello", { protocol: 2 });
    await run({ client, root, url, project: (await client.openProject(sandbox.project)).project });
  } finally {
    await client.close();
    server.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

test("共享浏览器标签在面板里实时显示并接受操作", options, async () => {
  await withBrowser(async ({ client, root, url, project }) => {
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
    await input({ type: "text", text: "一次" }, { type: "command", command: "undo" }, { type: "keyDown", key: "b", modifiers: primary }, { type: "keyUp", key: "b", modifiers: primary });
    await pageShows(([name, , , , log]) => name === "" && log.includes(primary === 4 ? "⌘b" : "^b"), "撤销，以及交给网页的组合键");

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

    await click(60, 255);
    const { host } = new URL(url);
    const asked = await until(() => seen.dialog?.agree && seen.dialog, "网页申请权限时在面板里询问");
    assert.deepEqual(asked, { confirm: true, message: `${host} 想发送系统通知，要允许吗？`, refuse: "不允许", agree: "允许" });
    await input({ type: "dialog", accept: true });
    await pageShows(([, , , , log]) => log.includes("notify granted"), "允许后网页得到权限");

    // Windows 的“下载”是系统登记的目录，不能换成临时目录。
    const downloads = () => client.events.filter((event: { method?: string }) => event.method === "browserDownload").map(({ payload }: { payload: object }) => payload);
    for (const [index, name] of process.platform === "win32" ? [] : ["report.txt", "report (2).txt"].entries()) {
      await click(35, 290);
      await until(() => downloads().length === (index + 1) * 2, "下载完成");
      const file = path.join(root, "Downloads", name);
      assert.deepEqual(downloads().slice(index * 2), [{ path: file, state: "started" }, { path: file, state: "completed" }]);
      assert.equal(readFileSync(file, "utf8"), "报告正文");
    }

    const address = () => latest()!.tabs.find(({ id }) => id === tabId)!.url.slice(url.length);
    const navigate = async (name: string): Promise<void> => { await client.desktop("browserAction", project.id, { type: "navigate", tabId, url: `${url}${name}` }); };
    await navigate("guard");
    await pageShows(([, , , , log]) => address() === "guard" && log.length === 0, "打开会拦着离开的网页");
    await click(60, 32);
    await input({ type: "text", text: "没保存" });
    await pageShows(([name]) => name === "没保存", "填写内容");
    for (const accept of [false, true]) {
      seen.dialog = undefined;
      await navigate("left");
      const leaving = await until(() => seen.dialog, "离开前询问");
      assert.deepEqual(leaving, { confirm: true, message: "离开此网页？你所做的更改可能不会保存。", refuse: "取消", agree: "离开" });
      await until(() => address() === "guard", "回答前留在原来的网页");
      await input({ type: "dialog", accept });
    }
    await until(() => address() === "left", "同意后离开");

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
  });
});

test("Agent 在没有显示出来的标签里操作和截图，网页申请权限一律拒绝", options, async () => {
  await withBrowser(async ({ client, root, url, project }) => {
    const endpoint = JSON.parse(readFileSync(path.join(root, ".config/biny/computer-desktop.json"), "utf8")) as { endpoint: string; token: string };
    const agent = async (method: string, args: object = {}): Promise<any> => await requestBrowser(endpoint, method, { ...args, projectId: project.id, sessionId: "agent-1" });
    const shot = async (): Promise<Buffer> => Buffer.from((await agent("screenshot")).data, "base64");
    const shows = async (check: (value: [string, number, number, number, string[]]) => boolean, what: string): Promise<void> => {
      await until(() => {
        const { tabs } = client.events.findLast((event: { method?: string }) => event.method === "browserState").payload as DesktopBrowserSnapshot;
        const title = tabs.find((tab) => tab.url.endsWith("/unwatched"))?.title;
        return title?.startsWith("[") && check(JSON.parse(title));
      }, what);
    };
    await agent("navigate", { url: `${url}unwatched` });
    await shows(([, , , , log]) => log.includes("notify denied"), "没有人在看的网页得不到权限");
    const { dialog: dismissed } = await agent("click", { selector: "#ask" });
    assert.deepEqual(dismissed, { state: "dismissed", type: "confirm", message: "继续吗？" }, "没有人能回答的弹窗按取消处理，并告诉 Agent");
    await agent("dialog", { action: "watch" });
    assert.equal((await agent("click", { selector: "#ask" })).dialog.state, "open", "点击不等弹窗关闭");
    await assert.rejects(agent("read_dom"), /停在弹窗上/u);
    await agent("dialog", { action: "accept" });
    await agent("dialog_auto", { action: "arm", behavior: "accept" });
    assert.equal((await agent("click", { selector: "#ask" })).dialog, undefined);
    await shows(([, , , , log]) => log.join() === "notify denied,confirm false,confirm true,confirm true", "三次弹窗的回答");
    await agent("dialog", { action: "stop" });
    await agent("dialog", { action: "watch" });
    await agent("click", { selector: "#ask" });
    await agent("navigate", { url: `${url}guard` });
    await agent("fill", { selector: "#field", value: "没保存" });
    await agent("cua", { action: { action: "click", x: 60, y: 255 } });
    await agent("navigate", { url: `${url}unwatched` });
    await shows(([, , , , log]) => log.join() === "notify denied", "弹窗没回答、网页拦着离开时都能换网页");
    const before = await shot();
    assert.equal(before.subarray(1, 4).toString(), "PNG");
    assert.equal(before.readUInt32BE(16) % 1180, 0, "截图与网页视口等宽");
    await agent("fill", { selector: "#field", value: "要被替换的文字" });
    await agent("cua", { action: { action: "keypress", key: "a", modifiers: [primary === 4 ? "Meta" : "Control"] } });
    await agent("press", { key: "Backspace" });
    await shows(([name]) => name === "", "用组合键全选后删除");
    await assert.rejects(agent("press", { key: primary === 4 ? "Meta+v" : "Control+v" }), /剪贴板/u);
    await agent("fill", { selector: "#field", value: "由 Agent 填写" });
    await agent("press", { selector: "#field", key: "Enter" });
    await agent("cua", { action: { action: "click", x: 60, y: 255 } });
    await agent("cua", { action: { action: "scroll", x: 200, y: 300, deltaX: 0, deltaY: 120 } });
    await shows(([name, scroll, , , log]) => name === "由 Agent 填写" && scroll === 120 && log.join() === "notify denied,enter,notify denied", "填写、按键、点击和滚动");
    assert.match(JSON.stringify(await agent("read_dom")), /下载/u);
    assert.equal((await shot()).equals(before), false, "截图是当时的画面");
    const { activeId } = client.events.findLast((event: { method?: string }) => event.method === "browserState").payload as DesktopBrowserSnapshot;
    for (const round of [1, 2, 3, 4]) {
      if (round === 3) {
        await client.desktop("browserLiveShow", project.id, activeId, { x: 100, y: 100, width: 700, height: 500 });
        void (async () => { while (await client.desktop("browserLiveNext", project.id, activeId)); })().catch(() => undefined);
      }
      await agent("click", { selector: "#paint" });
      const { channels: [red] } = await sharp(await shot()).extract({ left: 0, top: 0, width: 8, height: 8 }).stats();
      assert.ok(Math.abs(red!.mean - 60 * round) < 20, `点击后立刻截图应当是点击后的画面，第 ${round} 次是 ${red!.mean}`);
    }
  });
});
