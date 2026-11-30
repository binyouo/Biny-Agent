import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { remotePairingUrl } from "../src/remote/address.js";
import type { RemoteDeviceInfo } from "../src/remote/api.js";
import { generateConnectCode } from "../src/remote/crypto.js";
import { DesktopRemoteClientService } from "../src/desktop/electron/main/DesktopRemoteClientService.js";
import { DesktopRemoteStore } from "../src/desktop/electron/main/DesktopRemoteStore.js";
import type { SafeStorageCipher } from "../src/desktop/electron/main/DesktopSafeStorageCredentialStore.js";

/** 可逆替身：密文带前缀并按字节翻转，确保明文不会原样落盘。 */
function cipher(available = true): () => Promise<SafeStorageCipher> {
  return async () => ({
    isAvailable: () => available,
    encrypt: plain => Buffer.concat([Buffer.from("test:"), Buffer.from(plain).map(byte => byte ^ 0x5a)]),
    decrypt: payload => {
      if (!payload.subarray(0, 5).equals(Buffer.from("test:"))) throw new Error("bad payload");
      return Buffer.from(payload.subarray(5).map(byte => byte ^ 0x5a)).toString();
    }
  });
}

async function directory(t: TestContext): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-remote-store-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  return root;
}

test("remote settings are stored encrypted and restored on the next launch", async t => {
  const root = await directory(t);
  const code = generateConnectCode();
  const store = new DesktopRemoteStore(root, cipher());
  await store.load();
  assert.equal(store.persistent, true);
  assert.deepEqual(store.host(), { devices: [], revokedDevices: [] });
  await store.saveHost({ hostName: "Studio", relay: "https://relay.example.com", token: "relay-secret", enabled: true, pairing: { relay: "https://relay.example.com", code }, devices: [{ id: "d1", name: "Phone", lastSeen: "2026-11-26T00:00:00.000Z" }], revokedDevices: ["d0"] });
  const raw = await readFile(path.join(root, "remote-access.enc"), "utf8");
  for (const secret of [code, "relay-secret", "Studio"]) assert.ok(!raw.includes(secret), secret);
  const restored = new DesktopRemoteStore(root, cipher());
  await restored.load();
  assert.equal(restored.host().pairing?.code, code);
  assert.equal(restored.host().hostName, "Studio");
  assert.deepEqual(restored.client(), { hosts: [], openOnLaunch: "none" });
});

test("pairings saved before the built-in relay keep their code, token and paired devices", async t => {
  const root = await directory(t);
  const code = generateConnectCode();
  const { binyRelayOrigin } = await import("../src/remote/address.js");
  const encrypt = (await cipher()()).encrypt;
  const legacy = (relay: string) => ({ version: 1, host: { hostName: "Studio", pairing: { relay, registrationKey: "relay-secret", code, enabled: true },
    devices: [{ id: "d1", name: "Phone", lastSeen: "2026-11-26T00:00:00.000Z" }], revokedDevices: [] }, client: { hosts: [], openOnLaunch: "none" } });
  await writeFile(path.join(root, "remote-access.enc"), encrypt(JSON.stringify(legacy(binyRelayOrigin))).toString("base64"));
  const store = new DesktopRemoteStore(root, cipher());
  await store.load();
  assert.equal(store.loadError, undefined);
  assert.equal(store.persistent, true);
  assert.deepEqual(store.host(), { hostName: "Studio", relay: undefined, token: "relay-secret", enabled: true, pairing: { relay: binyRelayOrigin, code },
    devices: [{ id: "d1", name: "Phone", lastSeen: "2026-11-26T00:00:00.000Z" }], revokedDevices: [] }, "a Biny relay address becomes the built-in relay");
  await writeFile(path.join(root, "remote-access.enc"), encrypt(JSON.stringify(legacy("https://relay.example.com"))).toString("base64"));
  const custom = new DesktopRemoteStore(root, cipher());
  await custom.load();
  assert.equal(custom.host().relay, "https://relay.example.com", "a self-hosted relay stays selected");
  assert.equal(custom.host().pairing?.code, code);
});

test("unavailable encryption or an unreadable file never overwrites saved pairing", async t => {
  const root = await directory(t);
  const unavailable = new DesktopRemoteStore(root, cipher(false));
  await unavailable.load();
  assert.equal(unavailable.persistent, false);
  assert.match(unavailable.loadError!, /加密存储不可用/u);
  await unavailable.saveHost({ hostName: "memory only", devices: [], revokedDevices: [] });
  assert.equal(unavailable.host().hostName, "memory only", "the current run still uses the change");
  await assert.rejects(readFile(path.join(root, "remote-access.enc")), { code: "ENOENT" });

  await writeFile(path.join(root, "remote-access.enc"), "not-decryptable");
  const corrupt = new DesktopRemoteStore(root, cipher());
  await corrupt.load();
  assert.equal(corrupt.persistent, false);
  assert.match(corrupt.loadError!, /无法解密/u);
  await corrupt.saveHost({ hostName: "new", devices: [], revokedDevices: [] });
  assert.equal(await readFile(path.join(root, "remote-access.enc"), "utf8"), "not-decryptable");
});

test("remembered hosts keep links in the main process and reopen the last host on launch", async t => {
  const root = await directory(t);
  const store = new DesktopRemoteStore(root, cipher());
  await store.load();
  const opened: Array<{ link: string; device: RemoteDeviceInfo }> = [];
  const service = new DesktopRemoteClientService(store, () => ({ name: "Laptop", app: "Biny Desktop 0.1.3" }), (link, device) => opened.push({ link, device }), () => new Date("2026-11-26T09:00:00.000Z"));
  const code = generateConnectCode();
  const link = remotePairingUrl("https://relay.example.com", code);
  const reordered = `biny://connect?k=${code}&u=https%3A%2F%2Frelay.example.com&e2e=1&v=1`;

  await assert.rejects(service.open({ link: "https://example.com", remember: true }), /配对链接无效/u);
  assert.equal(opened.length, 0);
  let status = await service.open({ link: reordered, remember: false });
  assert.deepEqual(status.hosts, [], "opening without remembering stores nothing");
  status = await service.open({ link: reordered, remember: true });
  assert.equal(status.hosts.length, 1);
  assert.deepEqual(status.hosts[0], { id: status.hosts[0]!.id, label: "relay.example.com", addedAt: "2026-11-26T09:00:00.000Z", lastUsedAt: "2026-11-26T09:00:00.000Z" });
  assert.equal(status.lastHostId, status.hosts[0]!.id);
  assert.ok(!JSON.stringify(status).includes(code), "the renderer never receives the remembered link");
  status = await service.open({ link, remember: true });
  assert.equal(status.hosts.length, 1, "the same host is remembered once");
  assert.deepEqual(opened.map(entry => entry.link), [link, link, link], "windows receive the canonical link");
  assert.equal(new Set(opened.map(entry => entry.device.id)).size, 1, "this computer keeps one device identity");
  assert.deepEqual({ ...opened[0]!.device, id: undefined }, { id: undefined, name: "Laptop", app: "Biny Desktop 0.1.3" });

  const hostId = status.hosts[0]!.id;
  await service.setOpenOnLaunch("last");
  const restartedStore = new DesktopRemoteStore(root, cipher());
  await restartedStore.load();
  const reopened: string[] = [];
  const restarted = new DesktopRemoteClientService(restartedStore, () => ({ name: "Laptop" }), (target, device) => { reopened.push(target); assert.equal(device.id, opened[0]!.device.id); });
  await restarted.openOnLaunch();
  assert.deepEqual(reopened, [link]);
  restarted.openLink(link);
  assert.equal(restarted.status().hosts.length, 1, "system deep links do not remember hosts");

  await restarted.forget(hostId);
  assert.deepEqual(restarted.status().hosts, []);
  assert.equal(restarted.status().lastHostId, undefined);
  await restarted.openOnLaunch();
  assert.equal(reopened.length, 2, "a forgotten host is not reopened");
  await assert.rejects(restarted.open({ hostId }), /不在记住的列表/u);
});
