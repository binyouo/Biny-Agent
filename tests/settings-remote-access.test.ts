import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import type { RemoteAccessStatus } from "../src/remote/access.js";
import type { DesktopRemoteClientOpenInput, DesktopRemoteClientStatus } from "../src/desktop/protocol.js";
import { settingsPageNeedsSnapshot } from "../src/desktop/renderer/src/components/settings/settingsData.js";
import { lastSeenLabel } from "../src/desktop/renderer/src/components/settings/remoteAccessFormat.js";

async function renderSettings(initial: RemoteAccessStatus, client: DesktopRemoteClientStatus) {
  const hooks = registerHooks({ load(url, context, next) { return url.endsWith("/remote-access.css") ? { format: "module", shortCircuit: true, source: "export {};" } : next(url, context); } });
  const { JSDOM } = await import("jsdom");
  const React = await import("react");
  const dom = new JSDOM("<div id='root'></div>", { url: "http://localhost/" });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator, HTMLElement: dom.window.HTMLElement, React, IS_REACT_ACT_ENVIRONMENT: true })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const state = { status: initial, client, confirm: false };
  const calls: Array<[string, unknown?]> = [];
  const listeners = new Set<() => void>();
  let copied = "";
  dom.window.confirm = () => state.confirm;
  Object.defineProperty(dom.window.navigator, "clipboard", { value: { writeText: async (value: string) => { copied = value; } } });
  Object.assign(dom.window, { biny: {
    remoteAccessStatus: async () => ({ ...state.status }),
    onRemoteAccessChanged: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    remoteAccessStart: async () => { calls.push(["start"]); state.status = { ...state.status, state: "connecting" }; return state.status; },
    remoteAccessSetRelay: async (relay: string | null) => { calls.push(["relay", relay]); state.status = { ...state.status, relay: relay ?? "https://relay.biny.online", officialRelay: relay === null }; return state.status; },
    remoteAccessSetToken: async (token: string | null) => { calls.push(["token", token]); state.status = { ...state.status, hasToken: token !== null, tokenRejected: false }; return state.status; },
    remoteAccessStop: async () => { calls.push(["stop"]); state.status = { ...state.status, state: "disabled", pairingUrl: undefined, connections: 0 }; return state.status; },
    remoteAccessRegenerate: async () => { calls.push(["regenerate"]); state.status = { ...state.status, state: "connecting", pairingUrl: undefined, devices: [] }; return state.status; },
    remoteAccessSetHostName: async (name: string) => { calls.push(["hostName", name]); state.status = { ...state.status, customHostName: name || undefined, hostName: name || "Studio Mac" }; return state.status; },
    remoteAccessSetRemoteControl: async (id: string, policy: "ask" | "always") => { calls.push(["setRemoteControl", id, policy]); state.status = { ...state.status, devices: state.status.devices.map(device => device.id === id ? { ...device, remoteControl: policy === "always" ? "always" : undefined } : device) }; return state.status; },
    remoteAccessRemoveDevice: async (id: string) => { calls.push(["removeDevice", id]); state.status = { ...state.status, devices: state.status.devices.filter(device => device.id !== id) }; return state.status; },
    remoteClientStatus: async () => state.client,
    remoteClientOpen: async (input: DesktopRemoteClientOpenInput) => {
      calls.push(["clientOpen", input]);
      if ("link" in input && input.remember) state.client = { ...state.client, hosts: [{ id: "8a0f3c55-27f7-4a6b-9b4b-3f6f1d2b9c10", label: "relay.example.test", addedAt: "2026-11-26T09:00:00.000Z" }], lastHostId: "8a0f3c55-27f7-4a6b-9b4b-3f6f1d2b9c10" };
      return state.client;
    },
    remoteClientForget: async (id: string) => { calls.push(["clientForget", id]); state.client = { ...state.client, hosts: [], lastHostId: undefined }; return state.client; },
    remoteClientSetOpenOnLaunch: async (mode: "none" | "last") => { calls.push(["openOnLaunch", mode]); state.client = { ...state.client, openOnLaunch: mode }; return state.client; }
  } });
  const { createRoot } = await import("react-dom/client");
  const { SettingsRemoteAccess } = await import("../src/desktop/renderer/src/components/settings/SettingsRemoteAccess.js");
  const root = createRoot(document.getElementById("root")!);
  const text = () => document.body.textContent ?? "";
  const button = (label: string) => { const found = [...document.querySelectorAll("button")].find(item => item.textContent === label || item.getAttribute("aria-label") === label); assert.ok(found, label); return found; };
  const input = (label: string) => { const found = document.querySelector<HTMLInputElement | HTMLSelectElement>(`[aria-label='${label}']`); assert.ok(found, label); return found; };
  const type = async (label: string, value: string) => {
    const element = input(label);
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!.call(element, value);
    await React.act(async () => { element.dispatchEvent(new dom.window.Event(element instanceof dom.window.HTMLSelectElement ? "change" : "input", { bubbles: true })); });
  };
  const byId = (id: string) => { const found = document.getElementById(id) as HTMLInputElement | null; assert.ok(found, id); return found; };
  const typeInto = async (element: HTMLInputElement, value: string) => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!.call(element, value);
    await React.act(async () => { element.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
  };
  const toggle = async (label: string) => { await React.act(async () => (input(label) as HTMLInputElement).click()); };
  const pick = async (option: string) => {
    const radio = [...document.querySelectorAll<HTMLInputElement>("input[type='radio']")].find(item => item.closest("label")?.textContent === option);
    assert.ok(radio, option);
    await React.act(async () => radio.click());
  };
  const render = async (active: boolean) => { await React.act(async () => root.render(React.createElement(SettingsRemoteAccess, { active }))); };
  const notify = async () => { await React.act(async () => { for (const listener of listeners) listener(); }); };
  return { React, dom, state, calls, listeners, text, button, input, type, byId, typeInto, toggle, pick, render, notify, copied: () => copied,
    async dispose() {
      await React.act(() => root.unmount()); dom.window.close(); hooks.deregister();
      for (const [key, value] of saved) { if (value) Object.defineProperty(globalThis, key, value); else Reflect.deleteProperty(globalThis, key); }
    } };
}

const base: RemoteAccessStatus = { state: "connecting", relay: "https://relay.biny.online", officialRelay: true, hasToken: true, tokenRejected: false, connections: 0, hostName: "Studio Mac", devices: [], persistent: true };
const noClient: DesktopRemoteClientStatus = { hosts: [], openOnLaunch: "none", persistent: true };

test("remote settings show connection state, the pairing block, paired devices, and save the device name on Enter", async () => {
  const ui = await renderSettings(base, noClient);
  try {
    assert.equal(settingsPageNeedsSnapshot("远程访问"), false);
    await ui.render(true);
    assert.equal(document.querySelector("img"), null);
    assert.match(ui.text(), /允许手机连接正在连接中继…/u, "the switch row shows the live state");
    assert.match(ui.text(), /配对手机.*正在连接中继…/u, "the pairing block stays in place with a placeholder until the relay registers");
    assert.match(ui.text(), /端到端加密始终开启/u);
    assert.equal((ui.input("允许手机连接") as HTMLInputElement).checked, true);
    assert.equal(document.querySelectorAll("button").length > 0 && [...document.querySelectorAll("button")].some(item => item.textContent === "保存"), false, "the device name has no separate save button");

    const name = ui.byId("remote-host-name");
    assert.equal(name.placeholder, "Studio Mac");
    name.focus();
    await ui.typeInto(name, "Desk");
    await ui.React.act(async () => { name.dispatchEvent(new ui.dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    assert.deepEqual(ui.calls.at(-1), ["hostName", "Desk"]);
    assert.match(ui.text(), /设备名称已保存/u);

    const link = "biny://connect?v=1&e2e=1&u=https%3A%2F%2Frelay.example.test&k=test-code";
    const phoneId = "1f0b5c86-2d0e-4b3b-9e86-3a1c7a8e4b21";
    ui.state.status = { ...ui.state.status, state: "connected", pairingUrl: link, connections: 1, devices: [
      { id: phoneId, name: "Taylor's iPhone", app: "Biny iOS 1.0", lastSeen: new Date(Date.now() - 2 * 86_400_000).toISOString(), online: false },
      { id: "laptop", name: "Work laptop", lastSeen: new Date().toISOString(), online: true }
    ] };
    await ui.notify();
    assert.match(document.querySelector("img")?.getAttribute("src") ?? "", /^data:image\/svg\+xml/u);
    assert.match(ui.text(), /已连接 · 1 台设备在线/u);
    assert.match(ui.text(), /Taylor's iPhoneBiny iOS 1\.0最近连接 2 天前/u);
    assert.match(ui.text(), /Work laptop在线/u);
    assert.equal(document.querySelector(".remote-access-link-row code")?.textContent, link, "the pairing link is shown next to the copy action");
    assert.match(ui.text(), /用手机相机扫码即可打开 Biny/u);
    await ui.React.act(async () => ui.button("复制").click());
    assert.equal(ui.copied(), link);
    assert.ok(ui.button("已复制"), "the copy button confirms in place");

    // 每台手机单独设置远程控制整台电脑时是否每次在电脑上确认，默认每次询问。
    assert.equal(ui.input("Work laptop 的远程控制").value, "ask");
    await ui.type("Work laptop 的远程控制", "always");
    assert.deepEqual(ui.calls.at(-1), ["setRemoteControl", "laptop", "always"]);
    assert.equal(ui.input("Work laptop 的远程控制").value, "always");

    await ui.React.act(async () => ui.button("移除 Taylor's iPhone").click());
    assert.ok(!ui.calls.some(([name]) => name === "removeDevice"), "declining keeps the device");
    ui.state.confirm = true;
    await ui.React.act(async () => ui.button("移除 Taylor's iPhone").click());
    assert.deepEqual(ui.calls.at(-1), ["removeDevice", phoneId]);
    assert.doesNotMatch(ui.text(), /Taylor's iPhone/u);

    ui.state.confirm = false;
    await ui.React.act(async () => ui.button("重新生成").click());
    assert.ok(!ui.calls.some(([name]) => name === "regenerate"));
    ui.state.confirm = true;
    await ui.React.act(async () => ui.button("重新生成").click());
    assert.deepEqual(ui.calls.at(-1), ["regenerate"]);
    assert.equal(document.querySelector("img"), null, "old pairing is removed while a new registration is pending");
    assert.equal(document.querySelector(".remote-access-link-row"), null, "the old link cannot be copied while the new code registers");

    await ui.toggle("允许手机连接");
    assert.deepEqual(ui.calls.at(-1), ["stop"]);
    assert.match(ui.text(), /已停用，手机无法连接这台电脑/u);
    await ui.toggle("允许手机连接");
    assert.deepEqual(ui.calls.at(-1), ["start"], "enabling uses the saved relay and token");

    await ui.render(false);
    assert.equal(ui.listeners.size, 0, "closed settings stop subscribing");
    await ui.render(true);
    assert.equal(ui.listeners.size, 1);
  } finally { await ui.dispose(); }
});

test("remote settings explain when pairing cannot persist", async () => {
  const ui = await renderSettings({ ...base, state: "disabled", persistent: false }, { ...noClient, persistent: false });
  try {
    await ui.render(true);
    assert.match(ui.text(), /系统加密存储不可用：设置不会跨重启保存/u);
    assert.equal((ui.input("打开时记住这台电脑") as HTMLInputElement).disabled, true, "hosts cannot be remembered without encryption");
  } finally { await ui.dispose(); }
});

test("connecting to another computer opens a paste-only handoff and manages remembered hosts", async () => {
  const ui = await renderSettings({ ...base, state: "disabled" }, noClient);
  try {
    await ui.render(true);
    await ui.React.act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    assert.match(ui.text(), /连接另一台电脑上的项目/u);
    assert.doesNotMatch(ui.text(), /扫描二维码/u, "the Mac does not scan; it only accepts pasted links");
    assert.equal(ui.button("打开").disabled, true);
    const link = "biny://connect?v=1&e2e=1&u=https%3A%2F%2Frelay.example.test&k=test-code";
    await ui.type("配对链接", link);
    await ui.toggle("打开时记住这台电脑");
    await ui.React.act(async () => ui.button("打开").click());
    assert.deepEqual(ui.calls.at(-1), ["clientOpen", { link, remember: true }]);
    assert.equal((ui.input("配对链接") as HTMLInputElement).value, "", "the pasted link is cleared after opening");
    assert.match(ui.text(), /relay\.example\.test上次使用/u);
    const hostRow = document.querySelector(".remote-access-device")!;
    await ui.React.act(async () => [...hostRow.querySelectorAll("button")].find(item => item.textContent === "打开")!.click());
    assert.deepEqual(ui.calls.at(-1), ["clientOpen", { hostId: "8a0f3c55-27f7-4a6b-9b4b-3f6f1d2b9c10" }]);
    await ui.type("启动时打开", "last");
    assert.deepEqual(ui.calls.at(-1), ["openOnLaunch", "last"]);
    // 移除记住的电脑会清除本地加密保存的配对链接，需二次确认避免误删。
    await ui.React.act(async () => ui.button("移除 relay.example.test").click());
    assert.ok(!ui.calls.some(([name]) => name === "clientForget"), "declining confirmation keeps the remembered host");
    ui.state.confirm = true;
    await ui.React.act(async () => ui.button("移除 relay.example.test").click());
    assert.deepEqual(ui.calls.at(-1), ["clientForget", "8a0f3c55-27f7-4a6b-9b4b-3f6f1d2b9c10"]);
    assert.doesNotMatch(ui.text(), /上次使用/u);
  } finally { await ui.dispose(); }
});

test("last seen labels step from minutes to dates", () => {
  const now = Date.parse("2026-11-26T12:00:00.000Z");
  for (const [iso, label] of [
    ["2026-11-26T11:59:30.000Z", "刚刚"],
    ["2026-11-26T11:15:00.000Z", "45 分钟前"],
    ["2026-11-26T07:00:00.000Z", "5 小时前"],
    ["2026-11-23T12:00:00.000Z", "3 天前"],
    ["not a date", "未知"]
  ]) assert.equal(lastSeenLabel(iso, now), label, iso);
  assert.equal(lastSeenLabel("2026-11-01T12:00:00.000Z", now), new Date("2026-11-01T12:00:00.000Z").toLocaleDateString());
});

test("the relay row switches between the Biny relay and a self-hosted relay, and the token row saves, flags and clears the token", async () => {
  const ui = await renderSettings({ ...base, state: "disabled", hasToken: false }, noClient);
  try {
    await ui.render(true);
    assert.match(ui.text(), /内置的 Biny 中继（relay\.biny\.online），无需部署/u);
    assert.match(ui.text(), /电脑注册到中继时需要；手机扫码不需要令牌/u);
    assert.equal(document.getElementById("remote-relay-url"), null);

    await ui.pick("自建中继");
    assert.equal(ui.calls.length, 0, "choosing self-hosted waits for an address");
    const relay = ui.byId("remote-relay-url");
    await ui.typeInto(relay, "https://relay.example.test");
    await ui.React.act(async () => ui.button("使用").click());
    assert.deepEqual(ui.calls.at(-1), ["relay", "https://relay.example.test"]);
    assert.match(ui.text(), /自建中继：relay\.example\.test/u);
    await ui.pick("Biny 中继");
    assert.deepEqual(ui.calls.at(-1), ["relay", null]);
    assert.equal(document.getElementById("remote-relay-url"), null);

    const token = ui.byId("remote-relay-token");
    assert.equal(token.type, "password");
    assert.equal([...document.querySelectorAll("button")].some(item => item.textContent === "保存"), false, "the save action appears only after typing");
    await ui.typeInto(token, "  relay-secret  ");
    await ui.React.act(async () => ui.button("保存").click());
    assert.deepEqual(ui.calls.at(-1), ["token", "relay-secret"]);
    assert.match(ui.text(), /已保存，只加密存放在这台电脑上/u);
    assert.equal(ui.byId("remote-relay-token").value, "", "the token is never shown again");
    assert.equal(ui.byId("remote-relay-token").placeholder, "已保存，输入新令牌可替换");

    ui.state.status = { ...ui.state.status, state: "error", tokenRejected: true, error: "中继拒绝了这个令牌，请粘贴有效的中继令牌。" };
    await ui.notify();
    assert.match(ui.text(), /中继拒绝了这个令牌，请换一个有效的令牌/u);
    await ui.React.act(async () => ui.button("清除").click());
    assert.notDeepEqual(ui.calls.at(-1), ["token", null], "declining the confirmation keeps the token");
    ui.state.confirm = true;
    await ui.React.act(async () => ui.button("清除").click());
    assert.deepEqual(ui.calls.at(-1), ["token", null]);
  } finally { await ui.dispose(); }
});
