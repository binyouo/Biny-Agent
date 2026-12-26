/**
 * 在真实 Chromium 里跑一遍浏览器扩展和 Relay：Agent 只在自己的标签页组里工作，用户正在看的标签始终不变。
 * 需要本机有 Playwright 和它的 Chromium（仓库不依赖它）：
 *   PLAYWRIGHT=/path/to/node_modules/playwright pnpm exec tsx scripts/browser-extension-smoke.ts
 * 思路参考 Alma（https://github.com/yetone/alma，MIT）的 scripts/e2e-browser-extension.mjs。
 */
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { BrowserRelay } from "../src/browser/BrowserRelay.js";
import { prepareBrowserExtension, refreshBrowserExtension, writeExtensionCredentials } from "../src/browser/extensionAssets.js";
import { createBrowserRelayTools } from "../src/tools/browserRelay.js";

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT ?? "playwright");
const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "biny-extension-smoke-")));
const extension = path.join(root, "extension");
const credentials = path.join(root, "relay.json");
const step = (text: string): void => console.log(`- ${text}`);

const pages: Record<string, string> = {
  "/mine": "<title>Mine</title><h1>The user's page</h1><textarea id=draft></textarea>",
  "/work": `<title>Work</title><h1>Work</h1><a href="/next" target="_blank">Open next</a>
    <form action="/sent"><label>Name <input name="q" value="old"></label><label>Password <input type="password" value="hunter2secret"></label><button>Send</button></form>
    <button onclick="setTimeout(() => alert('Sure?'), 0)">Ask</button><button onclick="document.title='Pressed'">Press</button><button>Idle</button>
    <select aria-label="Color"><option>Red</option><option>Blue</option></select>
    <input type="file" aria-label="File" onchange="this.files[0].text().then(t => document.getElementById('out').textContent = this.files[0].name + ':' + t)"><p id="out"></p>
    <div style="position:relative;width:120px;height:30px"><button>Covered</button><div style="position:absolute;inset:0;background:red">Cookie banner</div></div>
    <iframe src="http://localhost:PORT/frame"></iframe>`,
  "/next": "<title>Next</title><h1>Next page</h1>",
  "/frame": "<button onclick=\"this.textContent='Frame clicked'\">In frame</button>",
  "/refused": "<title>No</title>Go away"
};
const site = createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://x");
  response.setHeader("content-type", "text/html");
  if (url.pathname === "/refused") response.statusCode = 403;
  if (url.pathname === "/sent") { response.end(`<title>Sent</title><h1>Hello ${url.searchParams.get("q")}</h1>`); return; }
  response.end((pages[url.pathname] ?? "<title>?</title>").replace("PORT", String((site.address() as { port: number }).port)));
});
await new Promise<void>((resolve) => site.listen(0, resolve));
const at = (pathname: string): string => `http://127.0.0.1:${(site.address() as { port: number }).port}${pathname}`;

await prepareBrowserExtension(extension);
const makeRelay = async (): Promise<BrowserRelay> => {
  const relay = new BrowserRelay(credentials, { onCredentials: (value) => writeExtensionCredentials(value, extension) });
  relay.extensionVersion = await refreshBrowserExtension(extension);
  await relay.start();
  return relay;
};
let relay = await makeRelay();
const context = await chromium.launchPersistentContext(path.join(root, "profile"), {
  channel: "chromium", headless: true, viewport: null, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]
});
try {
  context.on("dialog", () => undefined);
  const mine = context.pages()[0] ?? await context.newPage();
  await mine.goto(at("/mine"));
  await mine.fill("#draft", "half a sentence");
  const connected = async (): Promise<void> => {
    for (let i = 0; !relay.status().connected && i < 200; i++) await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(relay.status().state, "ready");
  };
  await connected();
  step(`扩展读到目录里的凭据，自己连接：${relay.status().browsers[0]!.browserName}`);

  const tools = createBrowserRelayTools(credentials, { workspaceRoot: root, ignore: [] });
  let images = 0;
  const run = async (name: string, args: Record<string, unknown> = {}, sessionId = "chat-a", signal?: AbortSignal) => {
    const tool = tools.find((item) => item.name === `ChromeRelay${name}`)!;
    const execution = await tool.resolveExecution(tool.schema.parse(args));
    assert.ok(!("isError" in execution));
    return await execution.execute({ toolCallId: name, operationId: name, sessionId, signal, onImage: () => { images++; return true; } }) as { text: string; tabId: number; browserId: string };
  };
  const list = async (sessionId = "chat-a") => (await run("ListTabs", {}, sessionId) as unknown as { browsers: Array<{ tabs: Array<{ id: number; url: string; active: boolean; owner: string; group?: string }> }> }).browsers[0]!.tabs;
  const user = (await list()).find((tab) => tab.url === at("/mine"))!.id;
  const undisturbed = async (when: string): Promise<void> => {
    const tab = (await list()).find((item) => item.id === user);
    assert.ok(tab?.active && tab.owner === "user" && tab.url === at("/mine") && !tab.group, when);
    assert.equal(await mine.inputValue("#draft"), "half a sentence", when);
  };
  const ref = (text: string, label: string): string => new RegExp(`${label}.*\\[ref=(e\\d+)\\]`).exec(text)?.[1] ?? assert.fail(`${label} 没有编号：\n${text}`);

  await assert.rejects(run("Read"), /NO_TAB/);
  let page = await run("Open", { url: at("/work") });
  const work = page.tabId;
  assert.match(page.text, /Work/);
  assert.ok(!page.text.includes("hunter2secret"), "密码不会出现在页面内容里");
  assert.equal((await list()).find((tab) => tab.id === work)?.group, "Biny");
  await undisturbed("打开网页后");
  step("网页在自己的标签页组里打开，密码不外露");

  const other = await run("Open", { url: at("/next") }, "chat-b");
  assert.equal((await list("chat-b")).find((tab) => tab.id === other.tabId)?.group, "Biny 2");
  assert.equal((await list()).find((tab) => tab.id === other.tabId)?.owner, "agent");
  step("第二个会话有自己的标签页组");

  const copy = await run("Read", { tabId: user });
  assert.notEqual(copy.tabId, user);
  assert.match(copy.text, /user's own tab/);
  await assert.rejects(run("Close", { tabId: user }), /UNACTIONABLE/);
  await run("Close", { tabId: copy.tabId });
  await undisturbed("读取用户的标签后");
  step("指名用户的标签时另开一个，用户的标签关不掉");

  page = await run("SelectTab", { tabId: work });
  const refs = page.text;
  assert.match((await run("Click", { ref: ref(refs, "\"Idle\"") })).text, /NO_EFFECT/);
  assert.doesNotMatch((await run("Click", { ref: ref(refs, "\"Press\"") })).text, /NO_EFFECT/);
  await assert.rejects(run("Click", { ref: ref(refs, "\"Covered\"") }), /UNACTIONABLE.*covered/);
  await assert.rejects(run("Click", { ref: "#nowhere" }), /nothing on the page matches/);
  await assert.rejects(run("Click", { ref: "e999" }), /STALE_REF/);
  step("没有效果、被遮挡、找不到都如实说明，编号在操作后仍然有效");

  assert.match((await run("Click", { ref: ref(refs, "\"In frame\"") })).text, /Frame clicked/);
  step("能操作别的网站的 iframe");
  assert.match((await run("SelectOption", { ref: ref(refs, "\"Color\""), values: ["Blue"] })).text, /Blue/);
  await writeFile(path.join(root, "note.txt"), "你好");
  assert.match((await run("Upload", { ref: ref(refs, "\"File\""), paths: ["note.txt"] })).text, /note\.txt:你好/);
  await run("Download", { url: at("/next"), path: "next.html" });
  assert.match(await readFile(path.join(root, "next.html"), "utf8"), /Next page/);
  await run("Screenshot", { path: "work.png" });
  assert.equal(images, 1);
  assert.equal(String(await run("Eval", { code: "1 + 1" }).then((value) => value.text)), "2");
  assert.match((await run("Scroll", { direction: "down" })).text, /Scrolled down/);
  step("选择、上传、下载、截图、脚本和滚动可用");

  page = await run("Click", { ref: ref(refs, "\"Open next\"") });
  assert.match(page.text, /opened a new tab/);
  assert.notEqual(page.tabId, work);
  await undisturbed("链接打开新标签后");
  await run("SelectTab", { tabId: work });
  step("链接打开的新标签归会话所有，不抢用户的标签");

  assert.match((await run("Click", { ref: ref(refs, "\"Ask\"") })).text, /alert dialog is open/);
  await assert.rejects(run("Read"), /DIALOG_OPEN/);
  assert.match((await run("Dialog", { accept: true })).text, /Accepted/);
  step("网页对话框会报告出来，由 Agent 回答");

  page = await run("Type", { ref: ref(refs, "\"Name\""), value: "Biny 你好", submit: true });
  assert.match(page.text, /Hello Biny 你好/);
  assert.match((await run("Back")).text, /Work/);
  await assert.rejects(run("Navigate", { url: at("/refused") }), /SITE_REFUSED/);
  step("输入替换原有内容并提交，后退和网站拒绝都能识别");

  const controller = new AbortController();
  const waiting = run("Wait", { text: "never", timeoutSeconds: 30 }, "chat-a", controller.signal);
  setTimeout(() => controller.abort(), 300);
  await assert.rejects(waiting);
  assert.match((await run("Read", {}, "chat-b")).text, /Next page/);
  step("取消一个会话的等待，另一个会话照常工作");

  const { browserId } = relay.status().browsers[0]!;
  await relay.close();
  relay = await makeRelay();
  assert.match((await run("Read", {}, "chat-b")).text, /Next page/);
  assert.equal(relay.status().browsers[0]!.browserId, browserId);
  step("Biny 重启后自动连回来，会话还在原来的标签里");

  await relay.disconnect();
  await new Promise((resolve) => setTimeout(resolve, 3000));
  assert.equal(relay.status().state, "off");
  await relay.connect();
  await connected();
  await undisturbed("全部操作之后");
  step("撤销后不再连接，恢复后自动连上，用户的标签始终没变");
} finally {
  await context.close();
  await relay.close();
  site.close();
  await rm(root, { recursive: true, force: true });
}
