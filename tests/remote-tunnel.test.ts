import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { test, type TestContext } from "node:test";
import { WebSocketServer, type WebSocket } from "ws";
import { runRemoteTunnel } from "../src/remote/tunnel.js";
import { remotePairingUrl, remoteRelayUrl } from "../src/remote/address.js";
import { generateConnectCode, initiateRemoteHandshake, RemotePairingReplacedError, routingToken } from "../src/remote/crypto.js";
import { openFromRelay, phoneHandshake, sealForRelay } from "./helpers/remotePhone.js";

type Frame = Record<string, any>;
async function fixture(t: TestContext, rejectRegistration = false, retired = false) {
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const frames: Frame[] = [];
  let changed = (): void => undefined;
  const next = async (type: string, id?: string): Promise<Frame> => {
    const deadline = Date.now() + 2000;
    while (true) {
      const index = frames.findIndex(frame => frame.t === type && (id === undefined || frame.id === id));
      if (index >= 0) return frames.splice(index, 1)[0]!;
      assert.ok(Date.now() < deadline, `Timed out waiting for ${type}`);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${type}`)), Math.max(1, deadline - Date.now()));
        changed = () => { clearTimeout(timer); resolve(); };
      });
    }
  };
  let connections = 0;
  let socket!: WebSocket;
  server.on("connection", (client, request) => {
    connections++;
    socket = client;
    client.on("message", data => {
      const frame = JSON.parse(data.toString()) as Frame;
      frames.push(frame);
      changed();
      if (frame.t === "register") {
        assert.equal(new URL(request.url!, "http://localhost").searchParams.get("th"), frame.tokenHash);
        if (rejectRegistration) client.close(4003, "Rejected");
        else client.send(JSON.stringify({ t: "registered", proto: 1 }));
      }
    });
  });
  const controller = new AbortController();
  const code = generateConnectCode();
  let opened = 0;
  let closed = 0;
  const requests: unknown[] = [];
  let notify: ((value: unknown) => void) | undefined;
  const running = runRemoteTunnel({ relay: `http://127.0.0.1:${address.port}`, code, registrationKey: "test-registration-key",
    createPeer: retired ? undefined : emit => { opened++; notify = emit; return { async handle(request) { requests.push(request); return { answer: "private answer" }; }, close() { closed++; } }; }
  }, controller.signal);
  void running.catch(() => undefined);
  t.after(async () => {
    controller.abort();
    await running.catch(() => undefined);
    for (const client of server.clients) client.terminate();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  });
  const registration = await next("register");
  assert.equal(registration.proto, 1);
  assert.equal(registration.key, "test-registration-key");
  assert.equal(registration.tokenHash, createHash("sha256").update(await routingToken(code)).digest("hex"));
  assert.ok(!JSON.stringify(registration).includes(code));
  return { code, next, send: (value: unknown) => socket.send(JSON.stringify(value)), running, controller, requests,
    counts: () => ({ opened, closed, connections }), notify: (value: unknown) => notify!(value) };
}

test("remote tunnel refuses plaintext and unauthenticated channels before creating a Host adapter", { timeout: 5000 }, async t => {
  const relay = await fixture(t);
  relay.send({ t: "hreq", id: "plain", method: "POST", path: "/send", b: "e30=" });
  assert.equal((await relay.next("hres", "plain")).status, 403);
  await relay.next("hend", "plain");
  relay.send({ t: "wopen", id: "invalid", path: "/api" });
  await relay.next("werr", "invalid");
  relay.send({ t: "wopen", id: "wrong-code", path: "/__biny_e2e__" });
  await relay.next("wopened", "wrong-code");
  // 拿错配对码的一方算不出主机的确认值，握手在它这一侧失败；它的 auth-failed 让主机关闭通道。
  const wrong = await initiateRemoteHandshake(generateConnectCode());
  relay.send({ t: "wmsg", id: "wrong-code", s: wrong.hi });
  const failure = await wrong.finish((await relay.next("wmsg", "wrong-code")).s).then(() => undefined, (error: { reply?: string }) => error);
  assert.ok(failure?.reply, "the initiator reports the failed confirmation");
  relay.send({ t: "wmsg", id: "wrong-code", s: failure.reply });
  await relay.next("wclose", "wrong-code");
  // 不懂配对码的中继也不能跳过确认：伪造的 ok 同样关闭通道。
  relay.send({ t: "wopen", id: "forged-ok", path: "/__biny_e2e__" });
  await relay.next("wopened", "forged-ok");
  relay.send({ t: "wmsg", id: "forged-ok", s: (await initiateRemoteHandshake(relay.code)).hi });
  await relay.next("wmsg", "forged-ok");
  relay.send({ t: "wmsg", id: "forged-ok", s: JSON.stringify({ t: "ok", ci: "A".repeat(43) }) });
  await relay.next("wclose", "forged-ok");
  assert.deepEqual(relay.counts(), { opened: 0, closed: 0, connections: 1 });
  assert.deepEqual(relay.requests, []);
});

test("remote tunnel dispatches only authenticated requests, encrypts replies/events, and closes replayed channels", { timeout: 5000 }, async t => {
  const relay = await fixture(t);
  relay.send({ t: "wopen", id: "phone", path: "/__biny_e2e__" });
  await relay.next("wopened", "phone");
  const cipher = await phoneHandshake(relay.code, text => relay.send({ t: "wmsg", id: "phone", s: text }), async () => (await relay.next("wmsg", "phone")).s);
  const id = randomUUID();
  const packet = await sealForRelay(cipher, { id, method: "projects" });
  relay.send({ t: "wmsg", id: "phone", b: packet });
  const response = await relay.next("wmsg", "phone");
  assert.equal(response.s, undefined, "after the handshake the host sends only encrypted binary packets");
  assert.ok(!Buffer.from(response.b, "base64").toString("latin1").includes("private answer"));
  assert.deepEqual(await openFromRelay(cipher, response.b), { t: "response", id, result: { answer: "private answer" } });
  relay.notify({ t: "update", content: "private update" });
  assert.deepEqual(await openFromRelay(cipher, (await relay.next("wmsg", "phone")).b), { t: "update", content: "private update" });
  relay.send({ t: "wmsg", id: "phone", b: packet });
  await relay.next("wclose", "phone");
  assert.equal(relay.requests.length, 1);
  assert.deepEqual(relay.counts(), { opened: 1, closed: 1, connections: 1 });
  relay.controller.abort();
  await relay.running;
  relay.notify({ t: "update", content: "late" });
  assert.equal(relay.counts().closed, 1);
});

test("an oversized packet closes only the channel that sent it, not the relay connection the other devices share", { timeout: 10_000 }, async t => {
  const relay = await fixture(t);
  const connect = async (id: string) => {
    relay.send({ t: "wopen", id, path: "/__biny_e2e__" });
    await relay.next("wopened", id);
    return await phoneHandshake(relay.code, text => relay.send({ t: "wmsg", id, s: text }), async () => (await relay.next("wmsg", id)).s);
  };
  const other = await connect("other");
  // 刚超过单条消息上限，以及超过原先 2 MiB 的中继帧上限。
  for (const [id, bytes] of [["over", 1024 * 1024 + 64 * 1024], ["huge", 6 * 1024 * 1024]] as const) {
    await connect(id);
    relay.send({ t: "wmsg", id, b: Buffer.alloc(bytes).toString("base64") });
    assert.equal((await relay.next("wclose", id)).code, 1009);
  }
  const id = randomUUID();
  relay.send({ t: "wmsg", id: "other", b: await sealForRelay(other, { id, method: "projects" }) });
  assert.deepEqual(await openFromRelay(other, (await relay.next("wmsg", "other")).b), { t: "response", id, result: { answer: "private answer" } });
  assert.deepEqual(relay.counts(), { opened: 3, closed: 2, connections: 1 });
});

test("a retired pairing code answers every handshake with proof that the code was replaced, and never reaches the Host", { timeout: 5000 }, async t => {
  const relay = await fixture(t, false, true);
  relay.send({ t: "wopen", id: "old-phone", path: "/__biny_e2e__" });
  await relay.next("wopened", "old-phone");
  const handshake = await initiateRemoteHandshake(relay.code);
  relay.send({ t: "wmsg", id: "old-phone", s: handshake.hi });
  const reply = await relay.next("wmsg", "old-phone");
  await relay.next("wclose", "old-phone");
  await assert.rejects(handshake.finish(reply.s), RemotePairingReplacedError);
  // 证明绑定发起方自己的随机数：转给另一次握手的同一条回复不被采信。
  const other = await initiateRemoteHandshake(relay.code);
  await assert.rejects(other.finish(reply.s), (error: Error) => !(error instanceof RemotePairingReplacedError) && /rejected handshake/u.test(error.message));
  assert.deepEqual(relay.counts(), { opened: 0, closed: 0, connections: 1 });
});

test("registration rejection stops without redialing", { timeout: 5000 }, async t => {
  const relay = await fixture(t, true);
  await assert.rejects(relay.running, /registration was rejected/u);
  assert.equal(relay.counts().connections, 1);
});

test("relay and native pairing URLs preserve the encrypted protocol boundary", () => {
  for (const url of ["http://example.com", "https://user:pass@example.com", "https://example.com/path", "https://example.com?token=secret"]) assert.throws(() => remoteRelayUrl(url));
  assert.equal(remoteRelayUrl("http://127.0.0.1:8787").origin, "http://127.0.0.1:8787");
  const url = new URL(remotePairingUrl("https://relay.example.com", "test-code"));
  assert.equal(url.protocol, "biny:");
  assert.equal(url.hostname, "connect");
  assert.deepEqual(Object.fromEntries(url.searchParams), { v: "1", e2e: "1", u: "https://relay.example.com", k: "test-code" });
  assert.throws(() => remotePairingUrl("http://example.com", "test-code"));
});
