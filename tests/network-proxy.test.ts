import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { createServer, type IncomingHttpHeaders } from "node:http";
import test from "node:test";
import { promisify } from "node:util";
import { createProxyAwareFetch, parseMacSystemProxy, resolveProxySettings } from "../src/network/proxyFetch.js";

const macProxyOutput = `<dictionary> {
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7890
  HTTPSProxy : 127.0.0.1
  ExceptionsList : <array> {
    0 : localhost
    1 : 127.0.0.1
    2 : *.local
  }
}`;

test("parses macOS HTTP and HTTPS proxy settings", () => {
  assert.deepEqual(parseMacSystemProxy(macProxyOutput), {
    httpProxy: "http://127.0.0.1:7890",
    httpsProxy: "http://127.0.0.1:7890",
    noProxy: ["localhost", "127.0.0.1", "*.local"]
  });
});

test("environment proxy settings take precedence over macOS settings", () => {
  assert.deepEqual(resolveProxySettings({
    env: { HTTPS_PROXY: "http://env-proxy:8080", NO_PROXY: "chatgpt.com" },
    platform: "darwin",
    systemProxyOutput: macProxyOutput
  }), {
    httpProxy: undefined,
    httpsProxy: "http://env-proxy:8080/",
    allProxy: undefined,
    noProxy: ["chatgpt.com"]
  });
});

test("routes external requests through the detected proxy and bypasses exceptions", async () => {
  const calls: Array<RequestInit | undefined> = [];
  const baseFetch: typeof globalThis.fetch = async (_input, init) => {
    calls.push(init);
    return new Response("ok", { status: 200 });
  };
  const proxyFetch: typeof globalThis.fetch = async (_input, init) => {
    calls.push(init);
    return new Response("ok", { status: 200 });
  };
  const fetcher = createProxyAwareFetch({
    baseFetch,
    env: {},
    platform: "darwin",
    systemProxyOutput: macProxyOutput,
    proxyFetch
  });

  await fetcher("https://chatgpt.com/backend-api/codex/responses");
  await fetcher("https://localhost/internal");

  assert.equal(typeof (calls[0] as RequestInit & { dispatcher?: unknown }).dispatcher, "object");
  assert.equal((calls[1] as RequestInit & { dispatcher?: unknown } | undefined)?.dispatcher, undefined);
});

test("matches proxy exceptions including macOS wildcard entries", async () => {
  const cases: Array<{ entry: string; direct: string[]; proxied: string[] }> = [
    { entry: "127.*", direct: ["127.0.0.1:8080", "127.1.2.3"], proxied: ["128.0.0.1", "10.127.0.1", "1270.example"] },
    { entry: "192.168.*", direct: ["192.168.1.20"], proxied: ["192.169.1.20", "1.192.168.1", "192x168.example"] },
    { entry: "172.2*", direct: ["172.2.0.1", "172.20.0.1", "172.29.0.1"], proxied: ["172.30.0.1", "172.16.0.1"] },
    { entry: "*jd.com", direct: ["jd.com", "www.jd.com", "notjd.com"], proxied: ["jd.com.example", "jdxcom"] },
    { entry: "api.*.example.com", direct: ["api.eu.example.com"], proxied: ["api.example.com", "www.eu.example.com"] },
    { entry: "192.168.*:8080", direct: ["192.168.1.20:8080"], proxied: ["192.168.1.20:9090", "192.168.1.20"] },
    { entry: "a*b*c*d*e*f", direct: ["abcdef", "a1b2c3d4e5f"], proxied: ["abcdfe", "abcdef.example", "acbdef"] },
    { entry: "*a*.*b*.*c*", direct: ["xax.xbx.xcx", "a.b.c"], proxied: ["a.c.b", "abc"] },
    { entry: "10.***.1", direct: ["10.2.3.1"], proxied: ["10.2.3.4", "11.2.3.1"] },
    { entry: "**example.com", direct: ["example.com", "www.example.com"], proxied: ["example.com.test"] },
    { entry: "dev**", direct: ["dev", "dev.example"], proxied: ["my-dev"] },
    { entry: "ab*ba", direct: ["abba", "ab.ba"], proxied: ["aba"] },
    { entry: "*aba*ab.x", direct: ["abaab.x"], proxied: ["abab.x"] },
    { entry: "*:8080", direct: ["example.com:8080"], proxied: ["example.com"] },
    { entry: "[fe80:*]:8080", direct: ["[fe80::1]:8080"], proxied: ["[fe80::1]:9090", "[fd00::1]:8080"] },
    { entry: "WWW.*.Example.com", direct: ["www.eu.example.com."], proxied: ["www.example.com"] },
    { entry: "*.local", direct: ["printer.local", "a.b.local", "local"], proxied: ["notlocal", "printer.local.example"] },
    { entry: ".example.com", direct: ["example.com", "www.example.com"], proxied: ["notexample.com"] },
    { entry: "localhost", direct: ["localhost:3000", "LOCALHOST"], proxied: ["localhost.example", "www.localhost"] },
    { entry: "example.com:8080", direct: ["example.com:8080"], proxied: ["example.com", "example.com:9090"] },
    { entry: "<local>", direct: ["intranet"], proxied: ["intranet.example"] },
    { entry: "*", direct: ["example.com", "127.0.0.1"], proxied: [] }
  ];
  for (const { entry, direct, proxied } of cases) {
    let route = "";
    const fetcher = createProxyAwareFetch({
      env: {},
      platform: "darwin",
      systemProxyOutput: macProxyOutput.replace("0 : localhost\n    1 : 127.0.0.1\n    2 : *.local", `0 : ${entry}`),
      baseFetch: async () => { route = "direct"; return new Response("ok"); },
      proxyFetch: async () => { route = "proxied"; return new Response("ok"); }
    });
    for (const [expected, hosts] of [["direct", direct], ["proxied", proxied]] as const) {
      for (const host of hosts) {
        await fetcher(new URL("/mcp", "http://" + host));
        assert.equal(route, expected, `${entry} should make ${host} ${expected}`);
      }
    }
  }
});

test("many wildcards against a long host do not stall the process", async () => {
  // 匹配是同步的，卡住时本进程的超时无法触发，所以放在子进程里，由超时结束它。
  const script = `
    const { createProxyAwareFetch } = await import(${JSON.stringify(new URL("../src/network/proxyFetch.ts", import.meta.url).href)});
    const host = Array(4).fill("a".repeat(60)).join(".");
    const routes = [];
    for (const entry of ["*a".repeat(40) + "*b*", "*a".repeat(40) + "*"]) {
      const fetcher = createProxyAwareFetch({
        env: {}, platform: "darwin",
        systemProxyOutput: ${JSON.stringify(macProxyOutput)}.replace("*.local", entry),
        baseFetch: async () => { routes.push("direct"); return new Response("ok"); },
        proxyFetch: async () => { routes.push("proxied"); return new Response("ok"); }
      });
      await fetcher("http://" + host);
    }
    console.log(JSON.stringify({ length: host.length, routes }));
  `;
  const { stdout } = await promisify(execFile)(process.execPath,
    ["--import", import.meta.resolve("tsx"), "--input-type=module", "--eval", script], { timeout: 15_000, killSignal: "SIGKILL" });
  assert.deepEqual(JSON.parse(stdout), { length: 243, routes: ["proxied", "direct"] });
});

test("keeps direct fetch when no proxy is configured", async () => {
  const calls: Array<RequestInit | undefined> = [];
  const baseFetch: typeof globalThis.fetch = async (_input, init) => {
    calls.push(init);
    return new Response("ok", { status: 200 });
  };
  const fetcher = createProxyAwareFetch({ baseFetch, env: {}, platform: "linux" });
  await fetcher("https://example.test");

  assert.equal(calls.length, 1);
  assert.equal(calls[0], undefined);
});

test("follows a host fetch replacement created after runtime construction", async () => {
  const originalFetch = globalThis.fetch;
  let called = false;
  const fetcher = createProxyAwareFetch({ env: {}, platform: "linux" });
  globalThis.fetch = (async () => {
    called = true;
    return new Response("ok", { status: 200 });
  }) as typeof fetch;
  try {
    await fetcher("https://example.test");
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(called, true);
});

test("omits browser Fetch Metadata headers on direct requests when configured", { timeout: 10_000 }, async () => {
  const received: IncomingHttpHeaders[] = [];
  const server = createServer((request, response) => {
    received.push({ ...request.headers });
    request.resume();
    response.writeHead(200, { "content-type": "text/plain" }).end("ok");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");

  try {
    const fetcher = createProxyAwareFetch({ env: {}, platform: "linux", omitBrowserFetchMetadata: true });
    const response = await fetcher(`http://127.0.0.1:${address.port}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-custom": "keep-me" },
      body: "{}"
    });
    assert.equal(response.status, 200);
    assert.equal(await response.text(), "ok");
    assert.equal(received.length, 1);
    assert.equal(received[0]?.["sec-fetch-mode"], undefined);
    assert.equal(received[0]?.["sec-fetch-site"], undefined);
    assert.equal(received[0]?.["sec-fetch-dest"], undefined);
    assert.equal(received[0]?.["sec-fetch-user"], undefined);
    assert.equal(received[0]?.["x-custom"], "keep-me");
  } finally {
    const closed = new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    server.closeAllConnections();
    await closed;
  }
});

test("omitBrowserFetchMetadata still respects global fetch replacement", async () => {
  const originalFetch = globalThis.fetch;
  let called = false;
  const fetcher = createProxyAwareFetch({ env: {}, platform: "linux", omitBrowserFetchMetadata: true });
  globalThis.fetch = (async () => {
    called = true;
    return new Response("ok", { status: 200 });
  }) as typeof fetch;
  try {
    await fetcher("https://example.test");
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(called, true);
});
