import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { test } from "node:test";
import { fixedUpstream, WebProxy } from "../src/desktop/bridge/webProxy.js";
import { assertFetchableUrl } from "../src/tools/web/addressPolicy.js";

async function listen(server: net.Server): Promise<number> {
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  return (server.address() as net.AddressInfo).port;
}

async function connect(port: number, target: string, login: string): Promise<{ status: string; socket: net.Socket }> {
  const socket = net.connect(port, "127.0.0.1");
  socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\nProxy-Authorization: Basic ${Buffer.from(login).toString("base64")}\r\n\r\n`);
  const [data] = await new Promise<[Buffer]>((resolve) => { socket.once("data", (chunk: Buffer) => { resolve([chunk]); }); });
  return { status: data.toString().split(" ")[1]!, socket };
}

void test("本机代理按用户名套用规则，拒绝内网地址和错误的密码", async (t) => {
  const site = http.createServer((_request, response) => { response.end("ok"); });
  const sitePort = await listen(site);
  const proxy = new WebProxy(undefined);
  const { port, password } = await proxy.open();
  t.after(() => { proxy.close(); site.close(); site.closeAllConnections(); });
  proxy.set("open", { upstream: () => undefined });
  proxy.set("guard", { check: async (url) => { await assertFetchableUrl(url); }, upstream: () => undefined });
  // 解析时是公网地址，连接时却到了本机。
  proxy.set("rebind", { check: async (url) => { await assertFetchableUrl(url, { resolveHostname: () => Promise.resolve(["93.184.216.34"]) }); }, upstream: () => undefined });

  const target = `127.0.0.1:${String(sitePort)}`;
  const accepted = await connect(port, target, `open:${password}`);
  assert.equal(accepted.status, "200");
  assert.equal((await connect(port, target, `guard:${password}`)).status, "502");
  assert.equal((await connect(port, `localhost:${String(sitePort)}`, `rebind:${password}`)).status, "502");
  assert.equal((await connect(port, target, "open:wrong")).status, "407");
  assert.equal((await connect(port, target, `other:${password}`)).status, "407");

  const body = await new Promise<string>((resolve, reject) => {
    http.get({ port, host: "127.0.0.1", path: `http://${target}/`, headers: { "proxy-authorization": `Basic ${Buffer.from(`open:${password}`).toString("base64")}` } }, (response) => {
      let text = ""; response.on("data", (chunk: Buffer) => { text += chunk.toString(); }); response.on("end", () => { resolve(text); });
    }).on("error", reject);
  });
  assert.equal(body, "ok");

  // 改规则时断开旧连接。
  const closed = new Promise<void>((resolve) => { accepted.socket.once("close", () => { resolve(); }); });
  proxy.set("open", { upstream: () => undefined });
  await closed;
});

void test("上游代理支持 HTTP 和 SOCKS5，并把域名交给代理解析", async (t) => {
  const echo = net.createServer((socket) => { socket.pipe(socket); });
  const echoPort = await listen(echo);
  const asked: string[] = [];
  const socks = net.createServer((socket) => {
    socket.once("data", () => {
      socket.write(Buffer.from([5, 0]));
      socket.once("data", (request: Buffer) => {
        asked.push(request.subarray(5, 5 + request[4]!).toString());
        const target = net.connect(echoPort, "127.0.0.1", () => { socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0])); socket.pipe(target).pipe(socket); });
      });
    });
  });
  const web = http.createServer();
  web.on("connect", (request, socket: net.Socket) => {
    asked.push(request.url!);
    const target = net.connect(echoPort, "127.0.0.1", () => { socket.write("HTTP/1.1 200 OK\r\n\r\n"); socket.pipe(target).pipe(socket); });
  });
  const socksPort = await listen(socks), webPort = await listen(web);
  const proxy = new WebProxy(undefined);
  const { port, password } = await proxy.open();
  const opened: net.Socket[] = [];
  t.after(() => { proxy.close(); for (const socket of opened) socket.destroy(); for (const server of [echo, socks, web]) server.close(); });
  for (const [rules, expected] of [[`socks5://127.0.0.1:${String(socksPort)}`, "site.test"], [`127.0.0.1:${String(webPort)}`, "site.test:443"]] as const) {
    proxy.set("env", { upstream: fixedUpstream(rules) });
    const { status, socket } = await connect(port, "site.test:443", `env:${password}`);
    opened.push(socket);
    assert.equal(status, "200");
    assert.equal(asked.at(-1), expected);
    const reply = new Promise<string>((resolve) => { socket.once("data", (data: Buffer) => { resolve(data.toString()); }); });
    socket.write("ping");
    assert.equal(await reply, "ping");
  }
});

void test("代理规则按协议选择，并遵守例外", () => {
  const upstream = fixedUpstream("http=a:1;https=b:2", "*.skip.test");
  assert.equal(upstream(new URL("http://x.test/")), "http://a:1");
  assert.equal(upstream(new URL("https://x.test/")), "http://b:2");
  assert.equal(upstream(new URL("https://a.skip.test/")), undefined);
  assert.equal(upstream(new URL("http://localhost:3000/")), undefined);
  assert.equal(fixedUpstream("a:1", "<-loopback>")(new URL("http://localhost/")), "http://a:1");
  assert.throws(() => fixedUpstream("socks4://a:1"));
});
