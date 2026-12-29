import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type IncomingHttpHeaders } from "node:http";
import test from "node:test";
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
