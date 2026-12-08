import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { parseRemotePairingUrl, remotePairingUrl } from "../src/remote/address.js";
import { connectRemoteHost, RemoteOutcomeUnknownError } from "../src/remote/client.js";
import { generateConnectCode, respondRemoteHandshake, type RemoteCipher } from "../src/remote/crypto.js";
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

test("a timed-out request probes the channel and a host that stops answering closes the connection", { timeout: 10_000 }, async t => {
  const hostCode = generateConnectCode();
  let stalled = false;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  t.after(() => release());
  const relay = await relayWithHost(t, hostCode, async request => {
    if (stalled) { await held; return {}; }
    if (request.method === "projects") throw new Error("Host is busy");
    return {};
  });
  const connection = await connectRemoteHost({ relay: relay.relayUrl, code: hostCode }, { requestTimeoutMs: 200, probeTimeoutMs: 200 });
  assert.equal(await connection.probe(), true, "an error reply still proves the channel works");

  stalled = true;
  await assert.rejects(connection.request({ method: "sessions", projectId: "p1" }), (error: Error) => error instanceof RemoteOutcomeUnknownError && /电脑没有及时响应/u.test(error.message));
  assert.equal(await connection.closed, "主机没有响应，连接已失效。");
  assert.equal(await connection.probe(), false);
});

test("the host answers a probe while a slow request is still running and keeps other requests in arrival order", { timeout: 10_000 }, async t => {
  const hostCode = generateConnectCode();
  const handled: string[] = [];
  let release!: () => void;
  const slow = new Promise<void>(resolve => { release = resolve; });
  t.after(() => release());
  const relay = await relayWithHost(t, hostCode, async request => {
    handled.push(request.method);
    if (request.method === "open") await slow;
    return {};
  });
  const connection = await connectRemoteHost({ relay: relay.relayUrl, code: hostCode }, { probeTimeoutMs: 2000 });
  const opened = connection.request({ method: "open", projectId: "p1", sessionId: "s1" });
  const read = connection.request({ method: "timeline", sessionId: "s1" });
  assert.equal(await connection.probe(), true, "a cold-starting project must not make the channel look dead");
  assert.deepEqual(handled, ["open", "projects"], "the timeline read waits behind the open it depends on");
  release();
  await Promise.all([opened, read]);
  assert.deepEqual(handled, ["open", "projects", "timeline"]);
  connection.close();
});

test("a request without a reply probes early only on hosts that answer probes immediately", { timeout: 10_000 }, async t => {
  for (const immediateProbe of [true, false]) {
    const hostCode = generateConnectCode();
    let stalled = false;
    let probes = 0;
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    t.after(() => release());
    const relay = await relayWithHost(t, hostCode, async request => {
      if (request.method === "identify") return { host: { name: "Mac" }, immediateProbe };
      if (request.method === "projects") probes++;
      if (stalled) await held;
      return {};
    });
    const device = { id: crypto.randomUUID(), name: "iPhone" };
    const connection = await connectRemoteHost({ relay: relay.relayUrl, code: hostCode }, { device, slowProbeMs: 50, probeTimeoutMs: 150, requestTimeoutMs: immediateProbe ? 5000 : 600 });
    stalled = true;
    const outcome = await connection.request({ method: "send", sessionId: "s1", text: "hi" }, { id: "6f1b7a4e-3f43-4a52-9d2e-0b6b2c1d0a12" }).then(() => undefined, (error: Error) => error);
    assert.ok(outcome instanceof RemoteOutcomeUnknownError, "a request that got no reply has an unknown outcome");
    if (immediateProbe) {
      assert.equal(outcome.message, "主机没有响应，连接已失效。", "the dead channel is found long before the request timeout");
      assert.equal(await connection.closed, "主机没有响应，连接已失效。");
    } else {
      assert.equal(outcome.message, "电脑没有及时响应。");
      assert.equal(probes, 0, "older hosts queue probes behind slow requests, so none is sent early");
    }
    connection.close();
  }
});

/**
 * 可控的上行链路：手机发出的帧先留在链路里，测试决定何时送达主机，模拟慢网络上大请求迟迟传不完。
 * 主机侧只做握手与加解密，按 answer 回复；不经过真实中继，配合模拟时钟推进探测与超时。
 */
function heldUplink(code: string, answer: (request: { id: string; method: string; [key: string]: unknown }) => unknown) {
  type Listener = (event: { data?: unknown }) => void;
  let socket: FakeSocket | undefined;
  let host: RemoteCipher | undefined;
  let confirm: ((ok: string) => Promise<RemoteCipher>) | undefined;
  let holding = false;
  let sentCount = 0;
  const held: Array<string | Uint8Array> = [];
  const handled: string[] = [];
  const waiters: Array<{ count: number; resolve(): void }> = [];
  let chain = Promise.resolve();
  const deliver = (frame: string | Uint8Array): void => {
    chain = chain.then(async () => {
      if (typeof frame === "string") {
        if (!confirm) {
          const accepted = await respondRemoteHandshake(code, frame);
          confirm = accepted.finish;
          socket!.receive(accepted.reply);
        } else host = await confirm(frame);
        return;
      }
      const request = await host!.open(frame) as { id: string; method: string };
      handled.push(request.method);
      socket!.receive(await host!.seal(host!.encode({ t: "response", id: request.id, result: await answer(request) })));
    });
  };
  const created = (value: FakeSocket): void => { socket = value; };
  class FakeSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    readyState = 0;
    private listeners = new Map<string, Listener[]>();
    constructor() {
      created(this);
      queueMicrotask(() => { this.readyState = 1; this.emit("open", {}); });
    }
    addEventListener(type: string, listener: Listener, options?: { once?: boolean }): void {
      const wrapped: Listener = options?.once ? event => { this.listeners.set(type, (this.listeners.get(type) ?? []).filter(item => item !== wrapped)); listener(event); } : listener;
      this.listeners.set(type, [...this.listeners.get(type) ?? [], wrapped]);
    }
    send(data: string | Uint8Array): void {
      if (holding) held.push(data); else deliver(data);
      sentCount++;
      for (const waiter of waiters.filter(item => sentCount >= item.count)) { waiters.splice(waiters.indexOf(waiter), 1); waiter.resolve(); }
    }
    close(): void {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.emit("close", {});
    }
    receive(data: string | Uint8Array): void { if (this.readyState === 1) this.emit("message", { data }); }
    private emit(type: string, event: { data?: unknown }): void { for (const listener of [...this.listeners.get(type) ?? []]) listener(event); }
  }
  return {
    WebSocket: FakeSocket as unknown as typeof WebSocket,
    handled,
    hold() { holding = true; },
    /** 等到手机累计发出 count 帧（含 hi 与 ok 两个握手帧）。 */
    sent: (count: number) => new Promise<void>(resolve => { if (sentCount >= count) resolve(); else waiters.push({ count, resolve }); }),
    async release() {
      holding = false;
      for (const frame of held.splice(0)) deliver(frame);
      await chain;
    }
  };
}

async function heldConnection(t: TestContext) {
  const hostCode = generateConnectCode();
  const uplink = heldUplink(hostCode, request => {
    if (request.method === "identify") return { host: { name: "Mac" }, immediateProbe: true };
    if (request.method === "projects") return { items: [] };
    if (request.method === "upload.chunk") return { received: 393_216 };
    return {};
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const connection = await connectRemoteHost({ relay: "https://relay.test", code: hostCode },
    { WebSocket: uplink.WebSocket, device: { id: crypto.randomUUID(), name: "iPhone" } });
  t.after(() => connection.close());
  let closed: string | undefined = "open";
  void connection.closed.then(reason => { closed = reason; });
  const state = async (): Promise<string | undefined> => { await new Promise(resolve => setImmediate(resolve)); return closed; };
  return { connection, uplink, state };
}

// upload.chunk 的 data 上限：384 KiB 原始字节的 base64。
const chunkRequest = { method: "upload.chunk", sessionId: "s1", uploadId: "6f1b7a4e-3f43-4a52-9d2e-0b6b2c1d0a13", index: 0, data: "A".repeat(524_288) } as const;

test("a large upload chunk still crossing a slow uplink is not mistaken for a dead channel", async t => {
  const { connection, uplink, state } = await heldConnection(t);
  uplink.hold();
  const chunk = connection.request(chunkRequest);
  await uplink.sent(4);
  t.mock.timers.tick(10_000);
  await uplink.sent(5);
  // 约 512 KiB 的帧按 20 KiB/s 上传要 25 秒，探测回复排在它后面；此时既没有回复，也不能断开重连。
  t.mock.timers.tick(15_000);
  assert.equal(await state(), "open", "the probe queued behind the chunk must wait for the chunk to finish crossing the link");
  await uplink.release();
  assert.deepEqual(await chunk, { received: 393_216 });
  assert.deepEqual(uplink.handled, ["identify", "upload.chunk", "projects"], "the slow request probed the channel and both arrived in order");
  assert.equal(await state(), "open");
});

test("a dead channel is still found quickly for small requests and within a bounded time during an upload", async t => {
  await t.test("small request", async t => {
    const { connection, uplink, state } = await heldConnection(t);
    uplink.hold();
    const read = connection.request({ method: "timeline", sessionId: "s1" }).then(() => undefined, (error: Error) => error);
    await uplink.sent(4);
    t.mock.timers.tick(10_000);
    await uplink.sent(5);
    t.mock.timers.tick(9_900);
    assert.equal(await state(), "open");
    t.mock.timers.tick(300);
    assert.equal(await state(), "主机没有响应，连接已失效。", "slow probe after 10 s plus a 10 s probe deadline");
    assert.ok(await read instanceof RemoteOutcomeUnknownError);
  });
  await t.test("upload chunk", async t => {
    const { connection, uplink, state } = await heldConnection(t);
    uplink.hold();
    const chunk = connection.request(chunkRequest).then(() => undefined, (error: Error) => error);
    await uplink.sent(4);
    t.mock.timers.tick(10_000);
    await uplink.sent(5);
    t.mock.timers.tick(30_000);
    assert.equal(await state(), "open", "the chunk may still be crossing the link at 40 s");
    // 约 512 KiB 按最低 16 KiB/s 计约 32 秒，加上慢请求探测与探测本身的 20 秒，70 秒时必须已判定失效。
    t.mock.timers.tick(30_000);
    assert.equal(await state(), "主机没有响应，连接已失效。");
    assert.ok(await chunk instanceof RemoteOutcomeUnknownError);
  });
});

test("the connection probes itself on a heartbeat and closes when the host stops answering", { timeout: 10_000 }, async t => {
  const hostCode = generateConnectCode();
  let stalled = false;
  let probes = 0;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  t.after(() => release());
  const relay = await relayWithHost(t, hostCode, async request => {
    if (request.method === "projects") probes++;
    if (stalled) await held;
    return {};
  });
  const connection = await connectRemoteHost({ relay: relay.relayUrl, code: hostCode }, { heartbeatMs: 40, heartbeatTimeoutMs: 120 });
  await until(() => probes >= 2, "idle connection was not probed on the heartbeat");
  stalled = true;
  assert.equal(await connection.closed, "主机没有响应，连接已失效。");
});

test("screen frames cross the channel as raw bytes and reach listeners as standard base64", { timeout: 10_000 }, async t => {
  const hostCode = generateConnectCode();
  let emit: (value: unknown) => void = () => undefined;
  const relay = await relayWithHost(t, hostCode, async (_request, notify) => { emit = notify; return {}; });
  const connection = await connectRemoteHost({ relay: relay.relayUrl, code: hostCode });
  t.after(() => connection.close());
  const pushes: unknown[] = [];
  connection.onScreen(push => pushes.push(push));
  await connection.request({ method: "projects" });
  // 标准 base64 含 "/" 与 "=" 填充；base64url 会写成 "_9j7_w"，iOS 的 Data(base64Encoded:) 读不了。
  const jpeg = Buffer.from([0xff, 0xd8, 0xfb, 0xff]);
  emit({ t: "screen", seq: 1, target: "agent", image: { mimeType: "image/jpeg" }, width: 2, height: 1, label: "Finder", b: jpeg });
  await until(() => pushes.length === 1, "screen push was not delivered");
  assert.deepEqual(pushes[0], { t: "screen", seq: 1, target: "agent", image: { mimeType: "image/jpeg", dataBase64: "/9j7/w==" }, width: 2, height: 1, label: "Finder" });
  emit({ t: "screen.notice", message: "电脑这边有人正在使用，手机操作已暂停。" });
  await until(() => pushes.length === 2, "screen notice was not delivered");
  assert.deepEqual(pushes[1], { t: "screen.notice", message: "电脑这边有人正在使用，手机操作已暂停。" });
});
