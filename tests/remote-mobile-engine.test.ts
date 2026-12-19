import assert from "node:assert/strict";
import { test } from "node:test";
import { remotePairingUrl } from "../src/remote/address.js";
import { RemoteOutcomeUnknownError, RemotePairingReplacedError, type RemoteHostConnection } from "../src/remote/client.js";
import { generateConnectCode } from "../src/remote/crypto.js";
import { createRemoteEngine, type EngineEvent } from "../mobile/engine/engine.js";
import { relayWithHost, until } from "./helpers/remoteRelay.js";

test("the iOS protocol engine connects, relays requests and pushes, and reports disconnects as events", { timeout: 15_000 }, async t => {
  const hostCode = generateConnectCode();
  let emit: (value: unknown) => void = () => undefined;
  const relay = await relayWithHost(t, hostCode, async (request, notify) => {
    emit = notify;
    if (request.method === "identify") return { host: { name: "Studio Mac" }, features: ["steer"], attachmentThumbnails: true };
    if (request.method === "projects") return { items: [{ id: "p1", name: "Demo", path: "/work/demo" }] };
    throw new Error("Unknown project.");
  });
  const events: EngineEvent[] = [];
  const engine = createRemoteEngine(event => events.push(JSON.parse(JSON.stringify(event)) as EngineEvent));
  const reply = (id: string) => events.find(event => event.type === "reply" && event.id === id);
  const device = { id: "6f1b7a4e-3f43-4a52-9d2e-0b6b2c1d0a11", name: "Taylor's iPhone", app: "Biny iOS 0.1.0" };

  engine.handle({ id: "early", type: "request", request: { method: "projects" } });
  assert.deepEqual(reply("early"), { type: "reply", id: "early", ok: false, error: "尚未连接主机。" });
  engine.handle({ id: "bad", type: "connect", link: "biny://connect?v=1&e2e=1&u=http%3A%2F%2Fevil.example&k=x", device });
  assert.match((reply("bad") as { error: string }).error, /配对链接无效/u);

  const link = `biny://connect?k=${hostCode}&u=${encodeURIComponent(relay.relayUrl)}&e2e=1&v=1`;
  engine.handle({ id: "c1", type: "connect", link, device });
  await until(() => reply("c1") !== undefined, "connect reply");
  assert.deepEqual(reply("c1"), { type: "reply", id: "c1", ok: true });
  assert.deepEqual(events.find(event => event.type === "connected"), { type: "connected", hostName: "Studio Mac", relayHost: new URL(relay.relayUrl).host, link: remotePairingUrl(relay.relayUrl, hostCode), features: ["steer"], attachmentThumbnails: true },
    "the canonical link and what the host supports are handed to the app");

  engine.handle({ id: "r1", type: "request", request: { method: "projects" } });
  engine.handle({ id: "r2", type: "request", request: { method: "sessions", projectId: "missing" } });
  await until(() => reply("r1") !== undefined && reply("r2") !== undefined, "request replies");
  assert.deepEqual(reply("r1"), { type: "reply", id: "r1", ok: true, result: { items: [{ id: "p1", name: "Demo", path: "/work/demo" }] } });
  assert.deepEqual(reply("r2"), { type: "reply", id: "r2", ok: false, error: "Unknown project." });

  const presence = { vital: "awake", act: "work", mood: "content" };
  emit({ t: "personal.presence", presence });
  await until(() => events.some(event => event.type === "personal.presence"), "presence push");
  assert.deepEqual(events.find(event => event.type === "personal.presence"), { type: "personal.presence", presence });
  emit({ t: "personal.changed" });
  const notice = { projectId: "p1", sessionId: "main", runId: "notice-1" };
  emit({ t: "personal.notice", ...notice });
  await until(() => events.some(event => event.type === "personal.notice"), "personal notice");
  assert.ok(events.some(event => event.type === "personal.changed"));
  assert.deepEqual(events.find(event => event.type === "personal.notice"), { type: "personal.notice", ...notice });
  emit({ t: "update", view: { sessionId: "s1", model: "m", state: { kind: "idle" } }, event: "run.completed" });
  emit({ t: "turn", sessionId: "s1", turn: { id: "t1", user: "hi", assistant: "hello" } });
  await until(() => events.some(event => event.type === "turn"), "turn push");
  assert.deepEqual(events.find(event => event.type === "update"), { type: "update", view: { sessionId: "s1", model: "m", state: { kind: "idle" } }, event: "run.completed" });
  assert.deepEqual(events.find(event => event.type === "turn"), { type: "turn", sessionId: "s1", turn: { id: "t1", user: "hi", assistant: "hello" } });

  for (const socket of relay.phones.values()) socket.close(4000, "relay dropped");
  await until(() => events.some(event => event.type === "closed"), "closed event");
  assert.deepEqual(events.find(event => event.type === "closed"), { type: "closed", reason: "与主机的连接已断开。" });

  engine.handle({ id: "c2", type: "connect", link, device });
  await until(() => reply("c2") !== undefined, "reconnect");
  const closedBefore = events.filter(event => event.type === "closed").length;
  engine.handle({ id: "d1", type: "disconnect" });
  assert.deepEqual(reply("d1"), { type: "reply", id: "d1", ok: true });
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(events.filter(event => event.type === "closed").length, closedBefore, "a user disconnect is not reported as a dropped connection");
});

test("a connect replaced by a newer one is always answered and marked, and probes report the channel state", async () => {
  const events: EngineEvent[] = [];
  const attempts: Array<{ resolve(connection: RemoteHostConnection): void; reject(error: Error): void }> = [];
  const engine = createRemoteEngine(event => events.push(event), () => new Promise((resolve, reject) => { attempts.push({ resolve, reject }); }));
  const reply = (id: string) => events.find(event => event.type === "reply" && event.id === id);
  const link = remotePairingUrl("https://relay.example", generateConnectCode());
  let closedCount = 0;
  let alive = true;
  const connection = (): RemoteHostConnection => ({
    closed: new Promise(() => undefined),
    close: () => { closedCount++; },
    probe: async () => alive,
    route: "relay",
    idle: () => true,
    request: async () => ({}),
    onUpdate: () => () => undefined,
    onTurn: () => () => undefined,
    onReactions: () => () => undefined,
    onScreen: () => () => undefined,
    onPersonalChanged: () => () => undefined, onPersonalPresence: () => () => undefined, onRunning: () => () => undefined
  });

  engine.handle({ id: "p0", type: "probe" });
  assert.deepEqual(reply("p0"), { type: "reply", id: "p0", ok: true, result: false }, "no connection is not alive");

  engine.handle({ id: "a", type: "connect", link });
  engine.handle({ id: "b", type: "connect", link });
  engine.handle({ id: "c", type: "connect", link });
  attempts[0]!.reject(new Error("handshake failed"));
  attempts[1]!.resolve(connection());
  attempts[2]!.resolve(connection());
  await until(() => reply("a") !== undefined && reply("b") !== undefined && reply("c") !== undefined, "every connect is answered");
  const superseded = { ok: false, error: "连接已被新的请求取代。", superseded: true };
  assert.deepEqual(reply("a"), { type: "reply", id: "a", ...superseded }, "a replaced attempt that failed is not reported as a failure");
  assert.deepEqual(reply("b"), { type: "reply", id: "b", ...superseded });
  assert.equal(closedCount, 1, "the replaced connection that did open is closed");
  assert.deepEqual(reply("c"), { type: "reply", id: "c", ok: true });
  assert.equal(events.filter(event => event.type === "connected").length, 1);

  engine.handle({ id: "p1", type: "probe" });
  alive = false;
  engine.handle({ id: "p2", type: "probe" });
  await until(() => reply("p1") !== undefined && reply("p2") !== undefined, "probe replies");
  assert.deepEqual([reply("p1"), reply("p2")], [{ type: "reply", id: "p1", ok: true, result: true }, { type: "reply", id: "p2", ok: true, result: false }]);
});

test("requests can carry their own id and a request left without a reply is reported as an unknown outcome", async () => {
  const events: EngineEvent[] = [];
  const ids: Array<string | undefined> = [];
  const connection: RemoteHostConnection = {
    closed: new Promise(() => undefined),
    close: () => undefined,
    probe: async () => true,
    route: "relay",
    idle: () => true,
    request: async (input, call) => {
      ids.push(call?.id);
      if (input.method === "send") throw new RemoteOutcomeUnknownError("电脑没有及时响应。");
      throw new Error("Unknown project.");
    },
    onUpdate: () => () => undefined,
    onTurn: () => () => undefined,
    onReactions: () => () => undefined,
    onScreen: () => () => undefined,
    onPersonalChanged: () => () => undefined, onPersonalPresence: () => () => undefined, onRunning: () => () => undefined
  };
  const engine = createRemoteEngine(event => events.push(JSON.parse(JSON.stringify(event)) as EngineEvent), async () => connection);
  const reply = (id: string) => events.find(event => event.type === "reply" && event.id === id);
  engine.handle({ id: "c", type: "connect", link: remotePairingUrl("https://relay.example", generateConnectCode()) });
  await until(() => reply("c") !== undefined, "connect reply");
  engine.handle({ id: "s", type: "request", request: { method: "send", sessionId: "s1", text: "hi" }, requestId: "6f1b7a4e-3f43-4a52-9d2e-0b6b2c1d0a13" });
  engine.handle({ id: "r", type: "request", request: { method: "sessions", projectId: "p1" } });
  await until(() => reply("s") !== undefined && reply("r") !== undefined, "request replies");
  assert.deepEqual(ids, ["6f1b7a4e-3f43-4a52-9d2e-0b6b2c1d0a13", undefined]);
  assert.deepEqual(reply("s"), { type: "reply", id: "s", ok: false, error: "电脑没有及时响应。", unknown: true });
  assert.deepEqual(reply("r"), { type: "reply", id: "r", ok: false, error: "Unknown project." }, "a host error is a known failure");
});

test("a connect refused because the computer changed its pairing code is marked so the app stops retrying, and the app's timeout is applied", async () => {
  const events: EngineEvent[] = [];
  const timeouts: unknown[] = [];
  const engine = createRemoteEngine(event => events.push(JSON.parse(JSON.stringify(event)) as EngineEvent), async (_pairing, options) => {
    timeouts.push(options?.handshakeTimeoutMs);
    throw new RemotePairingReplacedError();
  });
  engine.handle({ id: "c", type: "connect", link: remotePairingUrl("https://relay.example", generateConnectCode()), timeoutMs: 20_000 });
  await until(() => events.length > 0, "connect reply");
  assert.deepEqual(events, [{ type: "reply", id: "c", ok: false, error: "这台电脑的配对码已经更换，请在电脑上重新扫码配对。", replaced: true }]);
  assert.deepEqual(timeouts, [20_000]);
});

test("over the relay the engine fetches the computer's LAN addresses and moves to a direct link only once the relay link is idle", async () => {
  const events: EngineEvent[] = [];
  const dials: Array<string | undefined> = [];
  let relayClosed = 0;
  let relayIdle = false;
  const fake = (route: "relay" | "direct", extra: Partial<RemoteHostConnection> = {}): RemoteHostConnection => ({
    closed: new Promise(() => undefined), close: () => { if (route === "relay") relayClosed++; }, probe: async () => true, route, idle: () => route === "direct" || relayIdle,
    request: async <T>(input: { method: string }) => (input.method === "lan" ? { port: 23019, hosts: ["studio.local", "192.168.1.20"] } : {}) as T,
    onUpdate: () => () => undefined, onTurn: () => () => undefined, onReactions: () => () => undefined, onScreen: () => () => undefined, onPersonalChanged: () => () => undefined, onPersonalPresence: () => () => undefined, onRunning: () => () => undefined, lan: true, ...extra
  });
  const engine = createRemoteEngine(event => events.push(JSON.parse(JSON.stringify(event)) as EngineEvent), async (_pairing, options) => {
    dials.push(options?.direct?.host);
    if (!options?.direct) return fake("relay");
    if (options.direct.host !== "192.168.1.20") throw new Error("unreachable");
    return fake("direct");
  }, { idleQuietMs: 20, idleWaitMs: 5_000, retryDirectMs: 60_000, networkSettleMs: 1 });
  const reply = (id: string) => events.find(event => event.type === "reply" && event.id === id);

  engine.handle({ id: "c", type: "connect", link: remotePairingUrl("https://relay.example", generateConnectCode()), network: { key: "wifi-a", local: true } });
  await until(() => events.some(event => event.type === "lan"), "lan candidates");
  assert.deepEqual(events.find(event => event.type === "lan"), { type: "lan", candidates: { port: 23019, hosts: ["studio.local", "192.168.1.20"] } }, "the app is given the addresses to keep for the next connect");
  assert.ok(reply("c"));
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(relayClosed, 0, "a busy relay link is not swapped");
  relayIdle = true;
  await until(() => events.filter(event => event.type === "connected").length === 2, "direct link installed");
  assert.deepEqual(events.filter(event => event.type === "connected").map(event => (event as { route?: string }).route), [undefined, "direct"]);
  assert.equal(relayClosed, 1, "the relay link is closed after the swap");
  assert.equal(events.some(event => event.type === "closed"), false, "a route swap is not reported as a dropped connection");
  assert.deepEqual(dials.filter(Boolean).sort(), ["192.168.1.20", "studio.local"]);
});

test("direct dialing waits for a network that may share the computer's LAN and skips a network where it just failed", async () => {
  const dials: Array<string | undefined> = [];
  const link = remotePairingUrl("https://relay.example", generateConnectCode());
  const lan = { port: 23019, hosts: ["192.168.1.20"] };
  const relay: RemoteHostConnection = {
    closed: new Promise(() => undefined), close: () => undefined, probe: async () => true, route: "relay", idle: () => true, request: async <T>() => ({}) as T,
    onUpdate: () => () => undefined, onTurn: () => () => undefined, onReactions: () => () => undefined, onScreen: () => () => undefined, onPersonalChanged: () => () => undefined, onPersonalPresence: () => () => undefined, onRunning: () => () => undefined
  };
  const events: EngineEvent[] = [];
  const engine = createRemoteEngine(event => events.push(event), async (_pairing, options) => {
    dials.push(options?.direct?.host);
    if (options?.direct) throw new Error("unreachable");
    return relay;
  }, { networkSettleMs: 1, failureMemoryMs: 60_000 });
  const replies = () => events.filter(event => event.type === "reply").length;

  engine.handle({ id: "c1", type: "connect", link, lan, network: { key: "cell", local: false } });
  await until(() => replies() === 1, "cellular connect");
  assert.deepEqual(dials, [undefined], "on cellular only the relay is dialed");

  engine.handle({ id: "c2", type: "connect", link, lan, network: { key: "wifi-a", local: true } });
  await until(() => replies() === 2, "wifi connect");
  const direct = () => dials.filter(host => host === "192.168.1.20").length;
  await until(() => direct() >= 1, "direct is raced against the relay on a local network");
  await new Promise(resolve => setTimeout(resolve, 20));
  const afterFailure = direct();

  engine.handle({ id: "c3", type: "connect", link, lan, network: { key: "wifi-a", local: true } });
  await until(() => replies() === 3, "reconnect on the same network");
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(direct(), afterFailure, "the network where direct just failed goes straight to the relay");

  engine.handle({ id: "n", type: "network", network: { key: "wifi-b", local: true } });
  await until(() => direct() === afterFailure + 1, "a new local network retries direct");

  engine.handle({ id: "c4", type: "connect", link, lan, network: { key: "wifi-c", local: true }, direct: false });
  await until(() => replies() === 5, "relay-only connect");
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(direct(), afterFailure + 1, "relay only in settings never dials the LAN");
});
