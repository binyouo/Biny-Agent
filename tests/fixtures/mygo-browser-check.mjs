// 由 tests/mygo-bridge-browser-service.test.ts 用随包的 Node 启动：经由真实的界面通道运行浏览器服务，逐项检查 Agent 用到的操作。
// 数据都在测试给出的临时目录里。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const bridge = (name) => import(pathToFileURL(path.join(process.env.CHECK_RUNTIME, "dist/desktop/bridge", name)).href);
const { takeBridgeChannel } = await bridge("channel.js");
const { input, output } = await takeBridgeChannel()();
const { BridgeFrameDecoder } = await bridge("framing.js");
const { BridgeOutbox } = await bridge("outbox.js");
const { BridgeWindowPort } = await bridge("windowPort.js");
const { connectNative, receiveNative, isolatePartition, session, BrowserWindow } = await bridge("electron/index.js");
const outbox = new BridgeOutbox({ write: (frame) => output.write(frame), onDrain: (listener) => output.on("drain", listener) }, { onError: console.error });
const port = new BridgeWindowPort((message) => outbox.send(message));
const decoder = new BridgeFrameDecoder();
input.on("data", (chunk) => {
  for (const { id, op, params } of decoder.push(chunk)) {
    if (op === "window.reply") port.settle(params.id, params.result, params.error);
    if (op === "native.event") receiveNative(params.name, params.payload);
    outbox.send({ type: "response", id, result: op === "hello" ? { protocol: params.protocol } : {} });
  }
});
input.on("end", () => process.exit(0));
const home = process.env.CHECK_HOME;
const downloads = path.join(home, "downloads");
await connectNative((op, body) => port.request("native", { ...body, op }), { userData: home, downloads });

const hits = [];
const site = http.createServer((request, response) => {
  hits.push(`${request.headers.host} ${request.url}`);
  const html = (body, headers = {}) => { response.writeHead(200, { "content-type": "text/html; charset=utf-8", ...headers }); response.end(`<!doctype html>${body}`); };
  switch (request.url.split("?")[0]) {
    case "/": html(`<title>首页</title><input id="name"><button id="go" onclick="document.title='点了 '+event.isTrusted+' '+document.querySelector('#name').value">去</button>
      <a id="next" href="/next">下一页</a><button id="ask" onclick="document.title='回答 '+confirm('确定吗')">问</button><a id="file" href="/file" download>下载</a>`, { "set-cookie": "login=yes; Path=/" }); break;
    case "/next": html("<title>第二页</title><p>第二页内容</p>"); break;
    case "/tall": html("<title>长页</title><div style='height:2500px;background:linear-gradient(red,blue)'></div>"); break;
    case "/inner": html(`<title>内网</title><p>内网内容</p>`); break;
    case "/outer": html(`<title>外面</title><p>正文</p><img src="http://127.0.0.1:${port_}/secret.png"><script>fetch("http://localhost:${port_}/secret").catch(()=>{})</script>`); break;
    case "/redirect": response.writeHead(302, { location: `http://127.0.0.1:${port_}/redirected` }); response.end(); break;
    case "/file": response.writeHead(200, { "content-disposition": "attachment; filename=\"a.txt\"" }); response.end(`cookie=${request.headers.cookie ?? ""}`); break;
    default: response.writeHead(404); response.end();
  }
});
await new Promise((resolve) => site.listen(0, "::", resolve));
const port_ = site.address().port;
const origin = `http://127.0.0.1:${port_}`;

const { DesktopBrowserService } = await import(pathToFileURL(path.join(process.env.CHECK_RUNTIME, "dist/desktop/electron/main/DesktopBrowserService.js")).href);
const { saveBrowserDownloads } = await bridge("browserDownloads.js");
const service = new DesktopBrowserService(async () => undefined, () => undefined, undefined, undefined, () => undefined, isolatePartition);
const saved = [];
saveBrowserDownloads((contents) => service.downloadPolicy(contents), (download) => saved.push(download));
const agent = (method, args = {}) => service.executeAutomation(method, { projectId: "p", ...args }, AbortSignal.timeout(20_000));
const until = async (what, check) => { for (let i = 0; i < 100; i++) { const value = await check(); if (value) return value; await new Promise((resolve) => setTimeout(resolve, 50)); } throw new Error(`没有等到${what}`); };
const png = (result) => { const data = Buffer.from(result.data, "base64"); return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) }; };

const checks = {
  async "打开、输入、点击"() {
    const state = service.browserAction("p", { type: "new", url: `${origin}/` });
    globalThis.tabId = state.activeId;
    await until("首页", async () => (await agent("status")).page?.title === "首页");
    await agent("fill", { selector: "#name", value: "你好" });
    await agent("click", { selector: "#go" });
    await until("点击结果", async () => (await agent("status")).page.title === "点了 true 你好");
  },
  async "导航、后退、历史"() {
    await agent("click", { selector: "#next" });
    await until("第二页", async () => (await agent("status")).page.title === "第二页");
    await agent("back");
    assert.match((await agent("status")).page.url, /\/$/u);
    const history = await agent("history");
    assert.equal(history.length, 2, JSON.stringify(history));
    await agent("reload");
  },
  async "读取页面结构和截图"() {
    const dom = await agent("read_dom");
    assert.match(JSON.stringify(dom), /下一页/u);
    assert.ok(png(await agent("screenshot")).width >= 1180);
    await agent("navigate", { url: `${origin}/tall` });
    const full = png(await agent("screenshot", { fullPage: true }));
    assert.ok(full.height / full.width > 2, JSON.stringify(full));
  },
  async "导出 PDF，MHTML 给出原因"() {
    assert.equal(Buffer.from((await agent("export", { format: "pdf" })).data, "base64").subarray(0, 4).toString(), "%PDF");
    await assert.rejects(agent("export", { format: "mhtml" }), /MHTML/u);
  },
  async "网页弹窗"() {
    await agent("navigate", { url: `${origin}/` });
    await agent("dialog", { action: "watch" }).catch((error) => { if (!/Unknown|Unsupported/u.test(String(error))) throw error; });
    await agent("click", { selector: "#ask" });
    await until("弹窗回答", async () => /^回答/u.test((await agent("status")).page.title) || (await agent("dialog", { action: "accept" }).catch(() => undefined), false));
  },
  async "带登录状态下载"() {
    const cookies = await session.fromPartition("persist:biny-browser").cookies.get({ url: origin });
    assert.deepEqual(cookies.map(({ name, value }) => `${name}=${value}`), ["login=yes"]);
    const file = await service.downloadFile(`${origin}/file`);
    assert.equal(Buffer.from(file.data, "base64").toString(), "cookie=login=yes");
    await agent("click", { selector: "#file" });
    await until("下载完成", () => saved.at(-1)?.state === "completed");
    assert.equal(readFileSync(path.join(downloads, "a.txt"), "utf8"), "cookie=login=yes");
  },
  async "读取网页时挡住内网"() {
    const read = (url, allow) => service.readWebPage({ url, engine: "browser", allowPrivateNetwork: allow }, AbortSignal.timeout(20_000));
    await assert.rejects(read(`${origin}/inner`, false), /Refused|loopback|内网|不可访问/u);
    assert.match(JSON.stringify(await read(`${origin}/inner`, true)), /内网内容/u);
    // site.test 当作公网地址，由上游代理转到测试网站。网页访问本机时，无论哪种写法和请求方式都到不了网站。
    const upstream = http.createServer().on("connect", (request, socket, head) => {
      const target = net.connect(port_, "127.0.0.1", () => { socket.write("HTTP/1.1 200 OK\r\n\r\n"); target.write(head); target.pipe(socket).pipe(target); });
      target.on("error", () => socket.destroy());
      socket.on("error", () => target.destroy());
    });
    await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const partition = "guard-check";
    await session.fromPartition(partition).route({
      check: async (url) => { if (url.hostname !== "site.test") throw new Error("拒绝"); }, upstream: () => `http://127.0.0.1:${upstream.address().port}`
    });
    const window = new BrowserWindow({ show: false, webPreferences: { partition } });
    const run = (code) => window.webContents.executeJavaScript(code);
    await window.loadURL("http://site.test/outer");
    assert.match(await run("document.body.innerText"), /正文/u);
    hits.length = 0;
    const hosts = ["127.0.0.1", "localhost", "a.localhost", "localhost.", "127.1", "0.0.0.0", "[::1]", "[::]", "[::ffff:127.0.0.1]", "[::ffff:0.0.0.0]", "[::127.0.0.1]", "user@127.0.0.1", os.hostname(), ...Object.values(os.networkInterfaces()).flat().filter((item) => !item.internal && !item.scopeid).map((item) => item.family === "IPv6" ? `[${item.address}]` : item.address)];
    await run(`Promise.all(${JSON.stringify(hosts)}.flatMap((host) => {
      const url = "http://" + host + ":${port_}/secret";
      const image = new Image(); image.src = url + "-image";
      const frame = document.createElement("iframe"); frame.src = url + "-frame"; document.body.append(frame);
      let socket; try { socket = new WebSocket("ws://" + host + ":${port_}/socket"); } catch {}
      return [fetch(url.replace("user@", ""), { mode: "no-cors" }).catch(() => {}), new Promise((done) => setTimeout(done, 1500))];
    }).concat(fetch("/redirect", { mode: "no-cors" }).catch(() => {}))).then(() => 0)`);
    assert.equal(await run("typeof RTCPeerConnection"), "undefined");
    for (const host of [...hosts, "site.test/redirect?"]) await window.loadURL(`http://${host}${host.includes("/") ? "" : `:${port_}`}/inner`).catch(() => undefined);
    window.destroy();
    upstream.close();
    assert.deepEqual(hits.filter((hit) => !hit.startsWith("site.test ")), [], "受保护的网页访问到了本机");
  },
  async "浮窗里显示后收回"() {
    service.browserAction("p", { type: "float", tabId: globalThis.tabId });
    await until("浮窗", async () => (await agent("evaluate", { expression: "innerWidth" }).catch(() => undefined), service.browserAction("p", { type: "select", tabId: globalThis.tabId }).tabs[0].floating));
    service.browserAction("p", { type: "float", tabId: globalThis.tabId });
    await agent("click", { selector: "#go" });
    await until("收回后仍能点击", async () => /^点了 true/u.test((await agent("status")).page.title));
  }
};
for (const [name, check] of Object.entries(checks)) {
  const started = performance.now();
  let error;
  try { await check(); } catch (cause) { error = String(cause?.stack ?? cause).slice(0, 900); }
  outbox.send({ type: "check", name, ms: Math.round(performance.now() - started), error });
}
outbox.send({ type: "check", name: "" });
