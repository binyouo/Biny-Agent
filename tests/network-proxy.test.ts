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
