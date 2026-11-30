import assert from "node:assert/strict";
import { test } from "node:test";
import { remotePairingUrl } from "../src/remote/address.js";
import { generateConnectCode } from "../src/remote/crypto.js";
import { createRemoteEngine, type EngineEvent } from "../mobile/engine/engine.js";
import { relayWithHost, until } from "./helpers/remoteRelay.js";

test("the iOS protocol engine connects, relays requests and pushes, and reports disconnects as events", { timeout: 15_000 }, async t => {
  const hostCode = generateConnectCode();
  let emit: (value: unknown) => void = () => undefined;
  const relay = await relayWithHost(t, hostCode, async (request, notify) => {
    emit = notify;
    if (request.method === "identify") return { host: { name: "Studio Mac" } };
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
  assert.deepEqual(events.find(event => event.type === "connected"), { type: "connected", hostName: "Studio Mac", relayHost: new URL(relay.relayUrl).host, link: remotePairingUrl(relay.relayUrl, hostCode) }, "the canonical link is handed back for the Keychain");

  engine.handle({ id: "r1", type: "request", request: { method: "projects" } });
  engine.handle({ id: "r2", type: "request", request: { method: "sessions", projectId: "missing" } });
  await until(() => reply("r1") !== undefined && reply("r2") !== undefined, "request replies");
  assert.deepEqual(reply("r1"), { type: "reply", id: "r1", ok: true, result: { items: [{ id: "p1", name: "Demo", path: "/work/demo" }] } });
  assert.deepEqual(reply("r2"), { type: "reply", id: "r2", ok: false, error: "Unknown project." });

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
