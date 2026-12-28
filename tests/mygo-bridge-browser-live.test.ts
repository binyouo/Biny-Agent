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
import { BridgeClient, createSharedSandbox, packagedNode } from "./fixtures/mygo-bridge-client.mjs";

// 使用系统网页引擎和临时 HOME，只在显式指定已打包的运行时时执行。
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
  const client = new BridgeClient(path.join(runtime!, "shared"), sandbox, { node: packagedNode(runtime!), web: true });
  try {
    await client.call("hello", { protocol: 2 });
    await run({ client, root, url, project: (await client.openProject(sandbox.project)).project });
  } finally {
    await client.close();
    server.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

type PageState = [string, number, number, number, string[]];

test("面板显示共享标签，弹窗、权限和离开前的询问交给用户，下载存进系统目录", options, async () => {
  await withBrowser(async ({ client, root, url, project }) => {
    const opened = await client.desktop("browserAction", project.id, { type: "new", url }) as DesktopBrowserSnapshot;
    const tabId = opened.activeId!;
    const latest = (): DesktopBrowserSnapshot | undefined => client.events.findLast((event: { method?: string }) => event.method === "browserState")?.payload;
    const pageShows = async (check: (value: PageState) => boolean, what: string): Promise<void> => {
      await until(() => {
        const title = latest()?.tabs.find(({ id }) => id === tabId)?.title;
        return title?.startsWith("[") && check(JSON.parse(title));
      }, what);
    };
    // 用户的点击由系统直接交给网页，测试里用 Agent 的点击代替。点击停在弹窗上时照常返回。
    const endpoint = JSON.parse(readFileSync(path.join(root, ".config/biny/computer-desktop.json"), "utf8")) as { endpoint: string; token: string };
    const agent = async (method: string, args: object = {}): Promise<unknown> => await requestBrowser(endpoint, method, { ...args, projectId: project.id });
    const click = (selector: string): void => { void agent("click", { selector }).catch(() => undefined); };
    await pageShows(() => true, "页面加载");

    const page = await client.desktop("browserLiveShow", project.id, tabId, true);
    assert.ok(typeof page === "string" && page.length > 0, "返回界面用来找到网页的编号");
    assert.equal(await client.desktop("browserLiveShow", project.id, tabId, true), page);
    let dialog: BrowserLiveUpdate["dialog"] | undefined;
    const reading = (async () => {
      while (true) {
        const update = await client.desktop("browserLiveNext", project.id, tabId) as BrowserLiveUpdate | null;
        if (!update) return;
        ({ dialog } = update);
      }
    })();
    const answer = async (accept: boolean): Promise<void> => {
      dialog = undefined;
      await client.desktop("browserLiveInput", project.id, tabId, [{ type: "dialog", accept }]);
    };

    click("#ask");
    assert.deepEqual(await until(() => dialog, "网页弹窗"), { confirm: true, message: "继续吗？" });
    await answer(true);
    await pageShows(([, , , , log]) => log.includes("confirm true"), "回答弹窗");

    // Windows 的“下载”是系统登记的目录，不能换成临时目录。
    const downloads = () => client.events.filter((event: { method?: string }) => event.method === "browserDownload").map(({ payload }: { payload: object }) => payload);
    for (const [index, name] of process.platform === "win32" ? [] : ["report.txt", "report (2).txt"].entries()) {
      click("#save");
      await until(() => downloads().length === (index + 1) * 2, "下载完成");
      const file = path.join(root, "Downloads", name);
      assert.deepEqual(downloads().slice(index * 2), [{ path: file, state: "started" }, { path: file, state: "completed" }]);
      assert.equal(readFileSync(file, "utf8"), "报告正文");
    }

    const address = () => latest()!.tabs.find(({ id }) => id === tabId)!.url.slice(url.length);
    const navigate = async (name: string): Promise<void> => { await client.desktop("browserAction", project.id, { type: "navigate", tabId, url: `${url}${name}` }); };
    await navigate("guard");
    await pageShows(([, , , , log]) => address() === "guard" && log.length === 0, "打开会拦着离开的网页");
    await agent("cua", { action: { action: "click", x: 60, y: 32 } });
    await agent("cua", { action: { action: "type", text: "没保存" } });
    await pageShows(([name]) => name === "没保存", "填写内容");
    for (const accept of [false, true]) {
      dialog = undefined;
      await navigate("left");
      assert.deepEqual(await until(() => dialog, "离开前询问"), { confirm: true, message: "离开此网页？你所做的更改可能不会保存。", refuse: "取消", agree: "离开" });
      await until(() => address() === "guard", "回答前留在原来的网页");
      await answer(accept);
    }
    await until(() => address() === "left", "同意后离开");

    click("#open");
    const second = await until(() => latest()!.tabs.find(({ id }) => id !== tabId), "网页打开新标签");
    assert.equal(second.url, `${url}next`);
    assert.notEqual(await client.desktop("browserLiveShow", project.id, second.id, true), page);
    await reading;
    const last = client.desktop("browserLiveNext", project.id, second.id);
    await client.desktop("browserLiveShow", project.id, second.id, false);
    assert.equal(await last, null, "收起面板后不再等待弹窗");
    await assert.rejects(client.desktop("browserLiveShow", project.id, "missing", true), /标签不可用/u);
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
        await client.desktop("browserLiveShow", project.id, activeId, true);
        void (async () => { while (await client.desktop("browserLiveNext", project.id, activeId)); })().catch(() => undefined);
      }
      await agent("click", { selector: "#paint" });
      const { channels: [red] } = await sharp(await shot()).extract({ left: 0, top: 0, width: 8, height: 8 }).stats();
      assert.ok(Math.abs(red!.mean - 60 * round) < 20, `点击后立刻截图应当是点击后的画面，第 ${round} 次是 ${red!.mean}`);
    }
  });
});
