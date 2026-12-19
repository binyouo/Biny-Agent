import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { WebSocketServer, type WebSocket } from "ws";
import type { RuntimeHostClient } from "../src/runtime/host/client.js";
import { remoteFeatures } from "../src/remote/api.js";
import { RemoteAccess, type RemoteAccessSaved } from "../src/remote/access.js";
import { RemotePairingReplacedError, routingToken, type RemoteCipher } from "../src/remote/crypto.js";
import { openFromRelay, phoneHandshake, sealForRelay } from "./helpers/remotePhone.js";

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!check()) { assert.ok(Date.now() < deadline, "Expected access state was not observed"); await new Promise(resolve => setTimeout(resolve, 5)); }
}

const workspace = { id: "project-one", name: "One", path: "/p/one", workspaceRoot: "/w" };
interface Counters { closed: number; subscriptions: number }

function fakeClient(counters: Counters): RuntimeHostClient {
  return {
    subscribeAllRuntimeEvents() { counters.subscriptions++; return () => { counters.subscriptions--; }; },
    async ensureSession() { return { sessionId: "session-1", snapshot: { info: { sessionId: "session-1", modelLabel: "model", workspaceRoot: "/w" }, state: { kind: "idle" } } }; },
    async close() { counters.closed++; }
  } as unknown as RuntimeHostClient;
}

type RelayFrame = { t: string; id?: string; s?: string; b?: string; key?: string; name?: string; tokenHash?: string };
interface Relay { url: string; agent(code: string): Promise<WebSocket>; frames: RelayFrame[] }

/** 中继替身：每个配对码（当前码与仍在应答的旧码）各有一条主机注册连接，按路由键区分。 */
async function relaySocket(t: { after(work: () => void | Promise<void>): void }, reject = false): Promise<Relay> {
  const relay = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await once(relay, "listening");
  const address = relay.address();
  assert.ok(typeof address !== "string" && address);
  const agents = new Map<string, WebSocket>();
  const frames: RelayFrame[] = [];
  relay.on("connection", socket => { socket.on("message", data => {
    const frame = JSON.parse(data.toString()) as RelayFrame; frames.push(frame);
    if (frame.t === "register") {
      agents.set(frame.tokenHash!, socket);
      if (reject) socket.close(4003, "Rejected"); else socket.send(JSON.stringify({ t: "registered", proto: 1 }));
    }
  }); });
  t.after(async () => { for (const socket of relay.clients) socket.terminate(); await new Promise<void>(resolve => relay.close(() => resolve())); });
  return { url: `http://127.0.0.1:${address.port}`, frames, async agent(code) {
    const tokenHash = createHash("sha256").update(await routingToken(code)).digest("hex");
    await until(() => agents.get(tokenHash)?.readyState === WebSocket.OPEN);
    return agents.get(tokenHash)!;
  } };
}

async function nextFrame(frames: RelayFrame[], match: (frame: RelayFrame) => boolean, from = 0): Promise<RelayFrame> {
  const deadline = Date.now() + 5000;
  for (;;) {
    const frame = frames.slice(from).find(match);
    if (frame) return frame;
    assert.ok(Date.now() < deadline, "Handshake was not answered");
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

async function phone(relay: Relay, id: string, code: string): Promise<{ cipher: RemoteCipher; send(value: Record<string, unknown>): Promise<void>; request(method: string, fields?: Record<string, unknown>): Promise<{ result?: unknown; error?: string }> }> {
  const agent = await relay.agent(code);
  const { frames } = relay;
  agent.send(JSON.stringify({ t: "wopen", id, path: "/__biny_e2e__" }));
  const start = frames.length;
  const cipher = await phoneHandshake(code, text => agent.send(JSON.stringify({ t: "wmsg", id, s: text })),
    async () => (await nextFrame(frames, frame => frame.t === "wmsg" && frame.id === id && typeof frame.s === "string", start)).s!);
  let consumed = frames.length;
  const inbox = new Map<string, { result?: unknown; error?: string }>();
  const send = async (value: Record<string, unknown>): Promise<void> => { agent.send(JSON.stringify({ t: "wmsg", id, b: await sealForRelay(cipher, value) })); };
  return { cipher, send, async request(method, fields = {}) {
    const requestId = randomUUID();
    await send({ id: requestId, method, ...fields });
    const requestDeadline = Date.now() + 5000;
    for (;;) {
      for (; consumed < frames.length; consumed++) {
        const frame = frames[consumed]!;
        if (frame.t !== "wmsg" || frame.id !== id || typeof frame.b !== "string") continue;
        const value = await openFromRelay(cipher, frame.b) as { t?: string; id?: string; result?: unknown; error?: string };
        if (value.t === "response" && value.id) inbox.set(value.id, value);
      }
      const value = inbox.get(requestId);
      if (value) return value;
      assert.ok(Date.now() < requestDeadline, `No response for ${method}`);
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  } };
}

test("desktop access publishes only registered pairing, attaches the phone-selected project on demand, and revokes old codes", async t => {
  const relay = await relaySocket(t);
  const { url, frames } = relay;
  const counters = { closed: 0, subscriptions: 0 };
  const attached: string[] = [];
  const access = new RemoteAccess({
    list: async () => [workspace],
    attach: async projectId => {
      if (projectId !== workspace.id) throw new Error(`Unknown project: ${projectId}`);
      attached.push(projectId);
      return { workspaceRoot: workspace.workspaceRoot, client: fakeClient(counters) };
    }
  }, () => undefined);
  t.after(async () => { await access.stop(); });
  await access.setRelay(url);
  await access.setToken("private-relay-key");
  assert.deepEqual([access.status().relay, access.status().officialRelay, access.status().hasToken], [url, false, true]);
  const start = access.start();
  assert.equal(start.state, "connecting");
  assert.equal(start.pairingUrl, undefined);
  assert.throws(() => access.start(), /先关闭/u);
  await until(() => access.status().state === "connected");
  const link = access.status().pairingUrl!;
  assert.ok(!JSON.stringify(access.status()).includes("private-relay-key"));
  assert.equal(frames.find(frame => frame.t === "register")?.key, "private-relay-key");
  assert.deepEqual(attached, []);
  const code = new URL(link).searchParams.get("k")!;
  (await relay.agent(code)).send(JSON.stringify({ t: "wopen", id: "unauthenticated", path: "/__biny_e2e__" }));
  await nextFrame(frames, frame => frame.t === "wopened" && frame.id === "unauthenticated");
  assert.equal(access.status().connections, 0, "a channel counts only after the encrypted handshake");
  const first = await phone(relay, "first", code);
  await until(() => access.status().connections === 1);
  assert.equal(counters.subscriptions, 0);
  const request = first.request;
  assert.ok((await request("identify", { device: { id: randomUUID(), name: "Test phone" } })).result);
  const projects = await request("projects");
  assert.deepEqual((projects.result as { items: Array<{ id: string }> }).items.map(item => item.id), ["project-one"]);
  assert.equal(counters.subscriptions, 0);
  const rejected = await request("sessions", { projectId: "missing" });
  assert.match(rejected.error!, /Unknown project/u);
  const failed = await request("open", { projectId: "missing", sessionId: "other" });
  assert.match(failed.error!, /Unknown project/u);
  assert.equal(access.status().state, "connected");
  const created = await request("create", { projectId: "project-one" });
  assert.ok(created.result);
  assert.deepEqual(attached, ["project-one"]);
  assert.equal(counters.subscriptions, 1);
  await access.regenerate();
  assert.equal(access.status().pairingUrl, undefined);
  assert.equal(counters.closed, 1);
  assert.equal(counters.subscriptions, 0);
  await until(() => access.status().state === "connected");
  assert.notEqual(access.status().pairingUrl, link);
  // 旧码仍在原中继上应答：持旧链接的设备得到经旧码证明的「配对码已更换」，而不是一直连不上。
  await assert.rejects(phone(relay, "stale", code), RemotePairingReplacedError);
  await until(() => frames.some(frame => frame.t === "wclose" && frame.id === "stale"));
  assert.equal(access.status().connections, 0);
  assert.equal(counters.subscriptions, 0);
  const second = await phone(relay, "second", new URL(access.status().pairingUrl!).searchParams.get("k")!);
  assert.ok((await second.request("identify", { device: { id: randomUUID(), name: "Second phone" } })).result);
  const secondCreated = await second.request("create", { projectId: "project-one" });
  assert.ok(secondCreated.result);
  assert.deepEqual(attached, ["project-one", "project-one"]);
  await access.stop();
  assert.equal(counters.closed, 2);
  assert.equal(counters.subscriptions, 0);
  assert.equal(access.status().state, "disabled");
  assert.equal(access.status().pairingUrl, undefined);
});

test("stopping during Host attachment waits for release without exposing a late pairing", async t => {
  const relay = await relaySocket(t);
  const { url } = relay;
  let resolveAttach!: (value: { workspaceRoot: string; client: RuntimeHostClient }) => void;
  const attachment = new Promise<{ workspaceRoot: string; client: RuntimeHostClient }>(done => { resolveAttach = done; });
  let closed = false, attachStarted = false;
  const counters = { closed: 0, subscriptions: 0 };
  const lateClient = fakeClient(counters);
  const realClose = lateClient.close.bind(lateClient);
  lateClient.close = async () => { closed = true; await realClose(); };
  const access = new RemoteAccess({ list: async () => [workspace], attach: () => { attachStarted = true; return attachment; } }, () => undefined);
  t.after(async () => { await access.stop(); });
  await access.setRelay(url);
  access.start();
  await until(() => access.status().state === "connected");
  const code = new URL(access.status().pairingUrl!).searchParams.get("k")!;
  const mobile = await phone(relay, "phone", code);
  await until(() => access.status().connections === 1);
  // 同一通道的请求按到达顺序处理，登记先于 create 完成。
  await mobile.send({ id: randomUUID(), method: "identify", device: { id: randomUUID(), name: "Test phone" } });
  await mobile.send({ id: randomUUID(), method: "create", projectId: "project-one" });
  await until(() => attachStarted);
  const stopped = access.stop();
  assert.equal(access.status().pairingUrl, undefined);
  resolveAttach({ workspaceRoot: "/w", client: lateClient });
  await stopped;
  assert.equal(closed, true);
  assert.equal(access.status().state, "disabled");
  assert.equal(access.status().pairingUrl, undefined);
});

test("relay rejection is visible without leaking credentials or a usable QR", async t => {
  const { url } = await relaySocket(t, true);
  const access = new RemoteAccess({ list: async () => [workspace], attach: async () => { throw new Error("unused"); } }, () => undefined);
  t.after(async () => { await access.stop(); });
  await access.setRelay(url);
  await access.setToken("private-relay-key");
  access.start();
  await until(() => access.status().state === "error");
  assert.equal(access.status().pairingUrl, undefined);
  assert.equal(access.status().tokenRejected, true, "a rejected token is reported so the user can replace it");
  assert.match(access.status().error!, /拒绝了这个令牌/u);
  assert.ok(!access.status().error?.includes("private-relay-key"));
  await access.stop();
  assert.equal(access.status().state, "disabled");
});

const provider = { list: async () => [workspace], attach: async () => { throw new Error("unused"); } };

test("pairing survives restarts with the same code until the user regenerates it", async t => {
  const { url, frames } = await relaySocket(t);
  const saves: RemoteAccessSaved[] = [];
  const save = async (state: RemoteAccessSaved) => { saves.push(state); };
  const first = new RemoteAccess(provider, () => undefined, { save, defaultHostName: "Studio Mac" });
  await first.setRelay(url);
  await first.setToken("private-relay-key");
  first.start();
  await until(() => first.status().state === "connected");
  const code = new URL(first.status().pairingUrl!).searchParams.get("k")!;
  assert.equal(frames.find(frame => frame.t === "register")?.name, "Studio Mac");
  assert.equal(first.status().persistent, true);
  await first.shutdown();
  assert.deepEqual({ ...saves.at(-1), devices: undefined, revokedDevices: undefined }, { relay: url, token: "private-relay-key", enabled: true, pairing: { relay: url, code }, devices: undefined, revokedDevices: undefined }, "quitting keeps access enabled for the next launch");

  const second = new RemoteAccess(provider, () => undefined, { saved: saves.at(-1), save });
  t.after(async () => { await second.stop(); });
  assert.equal(second.status().relay, url, "the saved relay prefills the form before resuming");
  second.resume();
  await until(() => second.status().state === "connected");
  assert.equal(new URL(second.status().pairingUrl!).searchParams.get("k"), code);
  await second.stop();
  assert.equal(saves.at(-1)?.enabled, false, "closing access disables automatic resume");
  assert.equal(second.status().relay, url);
  second.start();
  await until(() => second.status().state === "connected");
  assert.equal(new URL(second.status().pairingUrl!).searchParams.get("k"), code, "re-enabling keeps the paired link valid");
  assert.equal(frames.filter(frame => frame.t === "register").at(-1)?.key, "private-relay-key", "the saved registration key is reused");
  await second.regenerate();
  await until(() => second.status().state === "connected");
  const fresh = new URL(second.status().pairingUrl!).searchParams.get("k")!;
  assert.notEqual(fresh, code);
  assert.equal(saves.at(-1)?.pairing?.code, fresh);

  const third = new RemoteAccess(provider, () => undefined, { saved: { devices: [], revokedDevices: [], relay: "http://example.com", enabled: true, pairing: { relay: "http://example.com", code } } });
  third.resume();
  assert.equal(third.status().state, "error");
  assert.match(third.status().error!, /无法恢复远程访问/u);
  assert.ok(!third.status().error!.includes(code));
});

test("identified devices are listed with presence, and removing one rotates the pairing code", async t => {
  const relay = await relaySocket(t);
  const { url } = relay;
  let clock = Date.parse("2026-11-26T08:00:00.000Z");
  const saves: RemoteAccessSaved[] = [];
  const access = new RemoteAccess(provider, () => undefined, { save: async state => { saves.push(state); }, defaultHostName: "Studio Mac", now: () => new Date(clock) });
  t.after(async () => { await access.stop(); });
  await access.setRelay(url);
  access.start();
  await until(() => access.status().state === "connected");
  const code = () => new URL(access.status().pairingUrl!).searchParams.get("k")!;
  const phoneId = randomUUID(), laptopId = randomUUID();
  const iphone = await phone(relay, "iphone", code());
  assert.deepEqual((await iphone.request("identify", { device: { id: phoneId, name: "Taylor's iPhone", app: "Biny iOS 1.0" } })).result, { host: { name: "Studio Mac" }, features: [...remoteFeatures], immediateProbe: true });
  assert.match((await iphone.request("identify", { device: { id: phoneId, name: "again" } })).error!, /already identified/u);
  assert.deepEqual(access.status().devices, [{ id: phoneId, name: "Taylor's iPhone", app: "Biny iOS 1.0", lastSeen: "2026-11-26T08:00:00.000Z", remoteControl: undefined, online: true }]);
  assert.deepEqual(saves.at(-1)?.devices.map(device => device.id), [phoneId]);

  access.setRemoteControl(phoneId, "always");
  await until(() => saves.at(-1)?.devices.find(device => device.id === phoneId)?.remoteControl === "always");
  const reconnected = await phone(relay, "iphone-reconnected", code());
  await reconnected.request("identify", { device: { id: phoneId, name: "Taylor's iPhone", app: "Biny iOS 1.0" } });
  assert.equal(access.status().devices.find(device => device.id === phoneId)?.remoteControl, "always");
  access.setRemoteControl(phoneId, "ask");
  await until(() => saves.at(-1)?.devices.find(device => device.id === phoneId)?.remoteControl === undefined);
  assert.equal(access.status().devices.find(device => device.id === phoneId)?.remoteControl, undefined);
  assert.throws(() => access.setRemoteControl(randomUUID(), "always"), /已配对列表/u);

  access.setHostName("  Desk  ");
  assert.equal(access.status().hostName, "Desk");
  assert.equal(access.status().customHostName, "Desk");
  const laptop = await phone(relay, "laptop", code());
  assert.deepEqual((await laptop.request("identify", { device: { id: laptopId, name: "Work laptop" } })).result, { host: { name: "Desk" }, features: [...remoteFeatures], immediateProbe: true });
  access.setHostName("");
  assert.equal(access.status().hostName, "Studio Mac");
  assert.equal(access.status().customHostName, undefined);
  assert.throws(() => access.setHostName("x".repeat(65)), /64/u);

  clock += 5 * 60_000;
  (await relay.agent(code())).send(JSON.stringify({ t: "wclose", id: "laptop" }));
  await until(() => access.status().devices.find(device => device.id === laptopId)?.online === false);
  assert.equal(access.status().devices.find(device => device.id === laptopId)?.lastSeen, "2026-11-26T08:05:00.000Z");

  // 设备 ID 由客户端自报，移除必须换掉它持有的配对码：旧码连同换个新 ID 都无法再进入。
  const oldCode = code();
  await access.removeDevice(phoneId);
  await until(() => access.status().state === "connected");
  assert.notEqual(code(), oldCode);
  assert.deepEqual(access.status().devices.map(device => device.id), [laptopId], "其他设备的记录保留，用新链接重新配对");
  assert.equal(saves.at(-1)?.pairing?.code, code());
  await assert.rejects(phone(relay, "iphone-old-code", oldCode), RemotePairingReplacedError, "被移除的设备换个 ID 也不能用旧码进入，只会被告知需要重新配对");
  assert.deepEqual(saves.at(-1)?.retired?.map(item => item.code), [oldCode], "换掉的码保留下来继续应答");
  const relinked = await phone(relay, "laptop-new-code", code());
  assert.match((await relinked.request("projects")).error!, /Identify this device/u, "未登记的通道不能读取项目");
  assert.ok((await relinked.request("identify", { device: { id: laptopId, name: "Work laptop" } })).result);
  assert.ok((await relinked.request("projects")).result);

  await access.regenerate();
  await until(() => access.status().state === "connected");
  assert.deepEqual(access.status().devices, []);
  const repaired = await phone(relay, "iphone-new-code", code());
  assert.ok((await repaired.request("identify", { device: { id: phoneId, name: "Taylor's iPhone" } })).result, "regenerating clears removals");
});

test("the built-in Biny relay is the default, switching relays changes the code, and changing the token keeps it", async t => {
  const { url, frames } = await relaySocket(t);
  const other = await relaySocket(t);
  const saves: RemoteAccessSaved[] = [];
  const access = new RemoteAccess(provider, () => undefined, { save: async state => { saves.push(state); } });
  t.after(async () => { await access.stop(); });
  const { binyRelayOrigin } = await import("../src/remote/address.js");
  assert.deepEqual([access.status().relay, access.status().officialRelay, access.status().hasToken, access.status().state], [binyRelayOrigin, true, false, "disabled"]);
  await assert.rejects(access.setRelay("http://relay.example.com"), /HTTPS/u);
  await access.setRelay(`${binyRelayOrigin}/`);
  assert.equal(access.status().officialRelay, true, "the Biny relay address itself means the built-in relay");
  assert.equal(saves.at(-1)?.relay, undefined);

  await access.setRelay(url);
  access.start();
  await until(() => access.status().state === "connected");
  const code = new URL(access.status().pairingUrl!).searchParams.get("k")!;
  await access.setToken("  new-token  ");
  await until(() => access.status().state === "connected");
  assert.equal(new URL(access.status().pairingUrl!).searchParams.get("k"), code, "a new token re-registers with the same pairing code");
  assert.equal(frames.filter(frame => frame.t === "register").at(-1)?.key, "new-token");
  assert.ok(!JSON.stringify(access.status()).includes("new-token"), "the token never appears in status");

  await access.setRelay(other.url);
  await until(() => access.status().state === "connected");
  assert.equal(access.status().relay, other.url);
  assert.notEqual(new URL(access.status().pairingUrl!).searchParams.get("k"), code, "a different relay cannot route the old link, so the code changes");
  await access.setToken(undefined);
  assert.equal(access.status().hasToken, false);
  await access.setRelay(undefined);
  assert.equal(access.status().officialRelay, true);
});
