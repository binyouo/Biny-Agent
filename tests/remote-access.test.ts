import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { WebSocketServer, type WebSocket } from "ws";
import type { RuntimeHostClient } from "../src/runtime/host/client.js";
import { RemoteAccess, type RemoteAccessSaved } from "../src/remote/access.js";
import { beginRemoteHandshake, type RemoteCipher } from "../src/remote/crypto.js";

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

async function relaySocket(t: { after(work: () => void | Promise<void>): void }, reject = false): Promise<{ url: string; agent: () => WebSocket; frames: Array<{ t: string; id?: string; s?: string; key?: string; name?: string }> }> {
  const relay = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await once(relay, "listening");
  const address = relay.address();
  assert.ok(typeof address !== "string" && address);
  let agent: WebSocket;
  const frames: Array<{ t: string; id?: string; s?: string; key?: string; name?: string }> = [];
  relay.on("connection", socket => { agent = socket; socket.on("message", data => {
    const frame = JSON.parse(data.toString()); frames.push(frame);
    if (frame.t === "register") { if (reject) socket.close(4003, "Rejected"); else socket.send(JSON.stringify({ t: "registered", proto: 1 })); }
  }); });
  t.after(async () => { for (const socket of relay.clients) socket.terminate(); await new Promise<void>(resolve => relay.close(() => resolve())); });
  return { url: `http://127.0.0.1:${address.port}`, agent: () => agent, frames };
}

/** 手机上的一支通道：wopen + 握手，再把加密请求转成带响应的调用。 */
async function phone(agent: WebSocket, frames: Array<{ t: string; id?: string; s?: string }>, id: string, code: string): Promise<{ request(method: string, fields?: Record<string, unknown>): Promise<{ result?: unknown; error?: string }> }> {
  const handshake = await beginRemoteHandshake(code);
  agent.send(JSON.stringify({ t: "wopen", id, path: "/__biny_e2e__" }));
  agent.send(JSON.stringify({ t: "wmsg", id, s: JSON.stringify(handshake.hello) }));
  const deadline = Date.now() + 5000;
  let welcome: { s?: string } | undefined;
  while (!(welcome = frames.find(frame => frame.t === "wmsg" && frame.id === id))) { assert.ok(Date.now() < deadline, "Handshake was not answered"); await new Promise(resolve => setTimeout(resolve, 5)); }
  const cipher: RemoteCipher = await handshake.finish(JSON.parse(welcome.s!));
  let consumed = 0;
  const inbox = new Map<string, { result?: unknown; error?: string }>();
  return { async request(method, fields = {}) {
    const requestId = randomUUID();
    agent.send(JSON.stringify({ t: "wmsg", id, s: await cipher.encrypt({ id: requestId, method, ...fields }) }));
    const requestDeadline = Date.now() + 5000;
    for (;;) {
      for (; consumed < frames.length; consumed++) {
        const frame = frames[consumed]!;
        if (frame.t !== "wmsg" || frame.id !== id) continue;
        const value = await cipher.decrypt(frame.s!).catch(() => undefined) as { t?: string; id?: string; result?: unknown; error?: string } | undefined;
        if (value?.t === "response" && value.id) inbox.set(value.id, value);
      }
      const value = inbox.get(requestId);
      if (value) return value;
      assert.ok(Date.now() < requestDeadline, `No response for ${method}`);
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  } };
}

test("desktop access publishes only registered pairing, attaches the phone-selected project on demand, and revokes old codes", async t => {
  const { url, agent, frames } = await relaySocket(t);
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
  const oldHandshake = await beginRemoteHandshake(code);
  agent().send(JSON.stringify({ t: "wopen", id: "first", path: "/__biny_e2e__" }));
  assert.equal(access.status().connections, 0);
  agent().send(JSON.stringify({ t: "wmsg", id: "first", s: JSON.stringify(oldHandshake.hello) }));
  await until(() => access.status().connections === 1);
  await until(() => frames.some(frame => frame.t === "wmsg" && frame.id === "first"));
  const welcome = frames.find(frame => frame.t === "wmsg" && frame.id === "first")!;
  const cipher = await oldHandshake.finish(JSON.parse(welcome.s!));
  assert.equal(counters.subscriptions, 0);
  let consumed = 0;
  const inbox = new Map<string, { result?: unknown; error?: string }>();
  const request = async (method: string, fields: Record<string, unknown> = {}): Promise<{ result?: unknown; error?: string }> => {
    const requestId = randomUUID();
    agent().send(JSON.stringify({ t: "wmsg", id: "first", s: await cipher.encrypt({ id: requestId, method, ...fields }) }));
    const deadline = Date.now() + 5000;
    for (;;) {
      for (; consumed < frames.length; consumed++) {
        const frame = frames[consumed]!;
        if (frame.t !== "wmsg" || frame.id !== "first") continue;
        const value = await cipher.decrypt(frame.s!).catch(() => undefined) as { t?: string; id?: string; result?: unknown; error?: string } | undefined;
        if (value?.t === "response" && value.id) inbox.set(value.id, value);
      }
      const value = inbox.get(requestId);
      if (value) return value;
      assert.ok(Date.now() < deadline, `No response for ${method}`);
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  };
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
  agent().send(JSON.stringify({ t: "wopen", id: "stale", path: "/__biny_e2e__" }));
  agent().send(JSON.stringify({ t: "wmsg", id: "stale", s: JSON.stringify(oldHandshake.hello) }));
  await until(() => frames.some(frame => frame.t === "wclose" && frame.id === "stale"));
  assert.equal(access.status().connections, 0);
  assert.equal(counters.subscriptions, 0);
  const second = await phone(agent(), frames, "second", new URL(access.status().pairingUrl!).searchParams.get("k")!);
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
  const { url, agent, frames } = await relaySocket(t);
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
  const handshake = await beginRemoteHandshake(code);
  agent().send(JSON.stringify({ t: "wopen", id: "phone", path: "/__biny_e2e__" }));
  agent().send(JSON.stringify({ t: "wmsg", id: "phone", s: JSON.stringify(handshake.hello) }));
  await until(() => access.status().connections === 1);
  await until(() => frames.some(frame => frame.t === "wmsg" && frame.id === "phone"));
  const welcome = frames.find(frame => frame.t === "wmsg" && frame.id === "phone")!;
  const cipher = await handshake.finish(JSON.parse(welcome.s!));
  agent().send(JSON.stringify({ t: "wmsg", id: "phone", s: await cipher.encrypt({ id: randomUUID(), method: "create", projectId: "project-one" }) }));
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

test("identified devices are listed with presence, and a removed device cannot identify again until regeneration", async t => {
  const { url, agent, frames } = await relaySocket(t);
  let clock = Date.parse("2026-11-26T08:00:00.000Z");
  const saves: RemoteAccessSaved[] = [];
  const access = new RemoteAccess(provider, () => undefined, { save: async state => { saves.push(state); }, defaultHostName: "Studio Mac", now: () => new Date(clock) });
  t.after(async () => { await access.stop(); });
  await access.setRelay(url);
  access.start();
  await until(() => access.status().state === "connected");
  const code = () => new URL(access.status().pairingUrl!).searchParams.get("k")!;
  const phoneId = randomUUID(), laptopId = randomUUID();
  const iphone = await phone(agent(), frames, "iphone", code());
  assert.deepEqual((await iphone.request("identify", { device: { id: phoneId, name: "Taylor's iPhone", app: "Biny iOS 1.0" } })).result, { host: { name: "Studio Mac" } });
  assert.match((await iphone.request("identify", { device: { id: phoneId, name: "again" } })).error!, /already identified/u);
  assert.deepEqual(access.status().devices, [{ id: phoneId, name: "Taylor's iPhone", app: "Biny iOS 1.0", lastSeen: "2026-11-26T08:00:00.000Z", remoteControl: undefined, online: true }]);
  assert.deepEqual(saves.at(-1)?.devices.map(device => device.id), [phoneId]);

  // 「始终允许这台手机远程控制」跟着设备记录保存，重新连接后仍然有效，可以改回每次询问。
  access.setRemoteControl(phoneId, "always");
  await until(() => saves.at(-1)?.devices.find(device => device.id === phoneId)?.remoteControl === "always");
  const reconnected = await phone(agent(), frames, "iphone-reconnected", code());
  await reconnected.request("identify", { device: { id: phoneId, name: "Taylor's iPhone", app: "Biny iOS 1.0" } });
  assert.equal(access.status().devices.find(device => device.id === phoneId)?.remoteControl, "always");
  access.setRemoteControl(phoneId, "ask");
  await until(() => saves.at(-1)?.devices.find(device => device.id === phoneId)?.remoteControl === undefined);
  assert.equal(access.status().devices.find(device => device.id === phoneId)?.remoteControl, undefined);
  assert.throws(() => access.setRemoteControl(randomUUID(), "always"), /已配对列表/u);

  access.setHostName("  Desk  ");
  assert.equal(access.status().hostName, "Desk");
  assert.equal(access.status().customHostName, "Desk");
  const laptop = await phone(agent(), frames, "laptop", code());
  assert.deepEqual((await laptop.request("identify", { device: { id: laptopId, name: "Work laptop" } })).result, { host: { name: "Desk" } });
  access.setHostName("");
  assert.equal(access.status().hostName, "Studio Mac");
  assert.equal(access.status().customHostName, undefined);
  assert.throws(() => access.setHostName("x".repeat(65)), /64/u);

  clock += 5 * 60_000;
  agent().send(JSON.stringify({ t: "wclose", id: "laptop" }));
  await until(() => access.status().devices.find(device => device.id === laptopId)?.online === false);
  assert.equal(access.status().devices.find(device => device.id === laptopId)?.lastSeen, "2026-11-26T08:05:00.000Z");

  access.removeDevice(phoneId);
  await until(() => frames.some(frame => frame.t === "wclose" && frame.id === "iphone"));
  assert.deepEqual(access.status().devices.map(device => device.id), [laptopId]);
  const returning = await phone(agent(), frames, "iphone-again", code());
  assert.match((await returning.request("identify", { device: { id: phoneId, name: "Taylor's iPhone" } })).error!, /已在主机上移除/u);
  assert.match((await returning.request("projects")).error!, /removed/u, "a rejected device cannot keep using the channel");
  assert.deepEqual(saves.at(-1)?.revokedDevices, [phoneId]);

  await access.regenerate();
  await until(() => access.status().state === "connected");
  assert.deepEqual(access.status().devices, []);
  const repaired = await phone(agent(), frames, "iphone-new-code", code());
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
