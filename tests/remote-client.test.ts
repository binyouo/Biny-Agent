import assert from "node:assert/strict";
import { test } from "node:test";
import { parseRemotePairingUrl, remotePairingUrl } from "../src/remote/address.js";
import { connectRemoteHost } from "../src/remote/client.js";
import { generateConnectCode } from "../src/remote/crypto.js";
import { relayWithHost, until } from "./helpers/remoteRelay.js";

const code = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

test("pairing links accept only the encrypted biny connect form", () => {
  assert.deepEqual(parseRemotePairingUrl(`biny://connect?v=1&e2e=1&u=${encodeURIComponent("https://relay.example.com")}&k=${code}`), { relay: "https://relay.example.com", code });
  assert.deepEqual(parseRemotePairingUrl(`  biny://connect?k=${code}&u=http%3A%2F%2F127.0.0.1%3A8787&e2e=1&v=1\n`), { relay: "http://127.0.0.1:8787", code });
  const fresh = generateConnectCode();
  assert.deepEqual(parseRemotePairingUrl(remotePairingUrl("https://relay.example.com", fresh)), { relay: "https://relay.example.com", code: fresh });
  for (const link of [
    "",
    `https://connect?v=1&e2e=1&u=https%3A%2F%2Frelay.example.com&k=${code}`,
    `biny://other?v=1&e2e=1&u=https%3A%2F%2Frelay.example.com&k=${code}`,
    `biny://connect/path?v=1&e2e=1&u=https%3A%2F%2Frelay.example.com&k=${code}`,
    `biny://connect?v=2&e2e=1&u=https%3A%2F%2Frelay.example.com&k=${code}`,
    `biny://connect?v=1&e2e=0&u=https%3A%2F%2Frelay.example.com&k=${code}`,
    `biny://connect?v=1&e2e=1&u=http%3A%2F%2Frelay.example.com&k=${code}`,
    `biny://connect?v=1&e2e=1&u=https%3A%2F%2Fuser%40relay.example.com&k=${code}`,
    `biny://connect?v=1&e2e=1&u=https%3A%2F%2Frelay.example.com%2F&k=${code}`,
    `biny://connect?v=1&e2e=1&u=https%3A%2F%2Frelay.example.com&k=${code.slice(1)}`,
    `biny://connect?v=1&e2e=1&u=https%3A%2F%2Frelay.example.com&k=${code.slice(0, -1)}B`,
    `biny://connect?v=1&e2e=1&u=https%3A%2F%2Frelay.example.com&k=${code}&extra=1`,
    `biny://connect?v=1&v=1&u=https%3A%2F%2Frelay.example.com&k=${code}`,
    `biny://connect?v=1&e2e=1&u=https%3A%2F%2Frelay.example.com&k=${code}#frag`
  ]) assert.throws(() => parseRemotePairingUrl(link), /配对链接无效/u, link);
});

test("client completes the encrypted handshake, matches responses, and delivers Host updates", { timeout: 10_000 }, async t => {
  const hostCode = generateConnectCode();
  const view = { sessionId: "s1", model: "test-model", state: { kind: "idle" } };
  const relay = await relayWithHost(t, hostCode, async (request, emit) => {
    if (request.method === "projects") return { items: [{ id: "p1", name: "Private project", path: "/private/path" }] };
    if (request.method === "open") { emit({ t: "update", view, event: "session.opened" }); return view; }
    if (request.method === "send") throw new Error("Host rejected the message");
    return { echo: request.method };
  });
  const connection = await connectRemoteHost({ relay: relay.relayUrl, code: hostCode }, { WebSocket: globalThis.WebSocket });
  const updates: unknown[] = [];
  connection.onUpdate(update => updates.push(update));
  const [projects, sessions] = await Promise.all([
    connection.request<{ items: unknown[] }>({ method: "projects" }),
    connection.request({ method: "sessions", projectId: "p1" })
  ]);
  assert.deepEqual(projects.items, [{ id: "p1", name: "Private project", path: "/private/path" }]);
  assert.deepEqual(sessions, { echo: "sessions" });
  assert.deepEqual(await connection.request({ method: "open", projectId: "p1", sessionId: "s1" }), view);
  await until(() => updates.length === 1, "update was not delivered");
  assert.deepEqual(updates, [{ view, event: "session.opened" }]);
  await assert.rejects(connection.request({ method: "send", sessionId: "s1", text: "private message" }), /Host rejected the message/u);
  assert.ok(!relay.wire.join("\n").includes("Private project"), "relay sees only ciphertext");
  assert.ok(!relay.wire.join("\n").includes("private message"));
  assert.ok(!relay.wire.join("\n").includes(hostCode));
  connection.close();
  assert.equal(await connection.closed, undefined);
  await assert.rejects(connection.request({ method: "projects" }), /连接已关闭/u);
  await until(() => relay.closedPeers() === 1, "host peer was not released");
});

test("client rejects a wrong connect code and reports remote disconnects to pending requests", { timeout: 10_000 }, async t => {
  const hostCode = generateConnectCode();
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const relay = await relayWithHost(t, hostCode, async () => { await held; return {}; });
  // 中继按路由 token 区分主机；用主机 token 路由、但持有错误 HMAC 密钥的客户端必须在握手阶段失败。
  const wrong = generateConnectCode();
  const { routingToken } = await import("../src/remote/crypto.js");
  const hostToken = await routingToken(hostCode);
  class RoutedToHost extends globalThis.WebSocket {
    constructor(url: string | URL) { super(String(url).replace(/\/c\/[^/]+\//u, `/c/${hostToken}/`)); }
  }
  await assert.rejects(connectRemoteHost({ relay: relay.relayUrl, code: wrong }, { WebSocket: RoutedToHost, handshakeTimeoutMs: 3000 }), /断开|握手认证失败/u);
  await assert.rejects(connectRemoteHost({ relay: relay.relayUrl, code: generateConnectCode() }, { handshakeTimeoutMs: 3000 }), /断开|无法连接/u);

  const connection = await connectRemoteHost({ relay: relay.relayUrl, code: hostCode });
  const pending = connection.request({ method: "projects" });
  await until(() => relay.phones.size === 1, "phone channel missing");
  for (const socket of relay.phones.values()) socket.close(4000, "relay dropped");
  await assert.rejects(pending, /断开/u);
  assert.equal(await connection.closed, "与主机的连接已断开。");
  release();
});

test("client identifies its device after the handshake and stops when the host refuses it", { timeout: 10_000 }, async t => {
  const hostCode = generateConnectCode();
  const allowed = "6f1b7a4e-3f43-4a52-9d2e-0b6b2c1d0a11";
  const identified: unknown[] = [];
  const relay = await relayWithHost(t, hostCode, async request => {
    if (request.method !== "identify") return {};
    identified.push(request.device);
    if (request.device.id !== allowed) throw new Error("此设备已在主机上移除；需要主机重新生成配对码后再配对。");
    return { host: { name: "Studio Mac" } };
  });
  const device = { id: allowed, name: "Laptop", app: "Biny Desktop 0.1.3" };
  const connection = await connectRemoteHost({ relay: relay.relayUrl, code: hostCode }, { device });
  assert.equal(connection.hostName, "Studio Mac");
  assert.deepEqual(identified, [device]);
  assert.deepEqual(await connection.request({ method: "projects" }), {}, "the identified connection keeps working");
  connection.close();
  const unnamed = await connectRemoteHost({ relay: relay.relayUrl, code: hostCode });
  assert.equal(unnamed.hostName, undefined, "identification is optional");
  unnamed.close();
  await assert.rejects(connectRemoteHost({ relay: relay.relayUrl, code: hostCode }, { device: { ...device, id: "0b6b2c1d-0a11-4a52-9d2e-6f1b7a4e3f43" } }), /已在主机上移除/u);
});
