import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { fileURLToPath } from "node:url";
import { buildSync } from "esbuild";

// 真实浏览器里的操作由 scripts/browser-extension-smoke.ts 检查；这里检查连接、更新和不碰浏览器自己的页面。
const source = buildSync({
  entryPoints: [fileURLToPath(new URL("../src/browser-extension/background.js", import.meta.url))],
  bundle: true, write: false, format: "iife", platform: "browser"
}).outputFiles[0]!.text;
const settle = async (): Promise<void> => { for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve)); };

function extension(options: { config?: { port: number; token: string }; stored?: Record<string, unknown>; brand?: string; evaluate?: () => Promise<unknown> } = {}) {
  const calls: string[] = [];
  const stored: Record<string, unknown> = { ...options.stored };
  const timers = new Map<number, () => void>();
  const state = { config: options.config };
  let timerId = 0;
  class Socket {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly instances: Socket[] = [];
    readyState = 0;
    readonly sent: Array<Record<string, unknown>> = [];
    onopen?: () => void;
    onclose?: () => void;
    onmessage?: (event: { data: string }) => void;
    constructor(readonly url: string) { Socket.instances.push(this); }
    send(value: string): void { this.sent.push(JSON.parse(value) as Record<string, unknown>); }
    open(): void { this.readyState = 1; this.onopen?.(); }
    close(): void { this.readyState = 3; this.onclose?.(); }
    async receive(value: object): Promise<void> { this.onmessage?.({ data: JSON.stringify(value) }); await settle(); }
  }
  const area = (values: Record<string, unknown>) => ({ get: async () => ({ ...values }), set: async (value: object) => { Object.assign(values, value); } });
  const event = { addListener() {}, removeListener() {} };
  const tabs = [
    { id: 1, windowId: 1, url: "https://example.com/", title: "Mine", active: true, groupId: -1 },
    { id: 2, windowId: 1, url: "chrome://settings/", title: "Settings", active: false, groupId: -1 },
    ...(options.evaluate ? [{ id: 3, windowId: 1, url: "https://example.com/agent", title: "Agent", active: false, groupId: 7 }] : [])
  ];
  const chrome = {
    action: { setBadgeText: async () => undefined, setBadgeBackgroundColor: async () => undefined },
    storage: { local: area(stored), session: area({}) },
    tabs: {
      query: async () => tabs, onRemoved: event, onCreated: event, onUpdated: event,
      get: async (id: number) => { const tab = tabs.find((item) => item.id === id); if (!tab) throw new Error("No tab"); return tab; }
    },
    tabGroups: { query: async () => [], get: async (id: number) => { if (id !== 7) throw new Error("No group"); return { id, title: "Biny" }; } },
    windows: { getLastFocused: async () => ({ id: 1, focused: true }) },
    debugger: { attach: async () => { calls.push("attach"); }, detach: async () => undefined, sendCommand: async (_target: unknown, method: string) => method === "Runtime.evaluate" && options.evaluate ? await options.evaluate() : {}, onEvent: event, onDetach: event },
    alarms: { create() {}, onAlarm: event },
    runtime: {
      getManifest: () => ({ version: "2.0.0", version_name: "2.0.0 (00000000)" }), getURL: (file: string) => `chrome-extension://x/${file}`,
      reload: () => { calls.push("reload"); }, onStartup: event, onInstalled: event, onMessage: event
    }
  };
  runInNewContext(source, {
    chrome, WebSocket: Socket, URL, console, crypto: { randomUUID: () => "11111111-1111-4111-8111-111111111111" },
    navigator: { userAgentData: { brands: [{ brand: "Not=A?Brand" }, { brand: "Chromium" }, { brand: options.brand ?? "Google Chrome" }] } },
    fetch: async () => { if (!state.config) throw new Error("no file"); return { json: async () => state.config }; },
    setInterval: () => 0,
    setTimeout: (callback: () => void) => { timers.set(++timerId, callback); return timerId; },
    clearTimeout: (id: number) => { timers.delete(id); }
  });
  return { sockets: Socket.instances, calls, stored, state, runTimers: async () => { const all = [...timers.values()]; timers.clear(); for (const run of all) run(); await settle(); } };
}

test("the extension connects with what Biny wrote beside it, and finds a changed address by itself", async () => {
  const first = { port: 4321, token: "a".repeat(64) };
  const it = extension({ config: first });
  await settle();
  assert.equal(it.sockets[0]!.url, `ws://127.0.0.1:4321/relay?token=${first.token}`);
  it.sockets[0]!.open();
  assert.deepEqual(it.sockets[0]!.sent[0], { type: "hello", version: 3, browserName: "Google Chrome", extensionVersion: "2.0.0 (00000000)", instance: "11111111-1111-4111-8111-111111111111" });
  assert.equal(it.stored.instance, "11111111-1111-4111-8111-111111111111");
  it.state.config = { port: 5555, token: "b".repeat(64) };
  it.sockets[0]!.close();
  await it.runTimers();
  assert.equal(it.sockets.at(-1)!.url, `ws://127.0.0.1:5555/relay?token=${"b".repeat(64)}`);
});

test("a pasted address is used when the folder has none; with neither it waits without connecting", async () => {
  const pairingUrl = `ws://127.0.0.1:1234/relay?token=${"c".repeat(64)}`;
  const pasted = extension({ stored: { pairingUrl } });
  const none = extension();
  await settle();
  assert.equal(pasted.sockets[0]!.url, pairingUrl);
  assert.equal(none.sockets.length, 0);
  none.state.config = { port: 4321, token: "a".repeat(64) };
  await none.runTimers();
  assert.equal(none.sockets.length, 1);
});

test("an outdated extension reloads itself once for each version Biny has on disk", async () => {
  const it = extension({ config: { port: 4321, token: "a".repeat(64) } });
  await settle();
  const socket = it.sockets[0]!;
  socket.open();
  const reloads = async (extensionVersion?: string): Promise<number> => {
    await socket.receive({ type: "ready", extensionVersion });
    return it.calls.filter((call) => call === "reload").length;
  };
  assert.equal(await reloads(), 0, "Biny does not know the installed version");
  assert.equal(await reloads("2.0.0 (00000000)"), 0, "already up to date");
  assert.equal(await reloads("2.0.0 (11111111)"), 1);
  assert.equal(await reloads("2.0.0 (11111111)"), 1, "an extension loaded from another folder must not reload forever");
  assert.equal(await reloads("2.0.0 (22222222)"), 2);
});

test("only web pages are listed, and the browser's own pages are refused without attaching to them", async () => {
  const it = extension({ config: { port: 4321, token: "a".repeat(64) } });
  await settle();
  const socket = it.sockets[0]!;
  socket.open();
  const ask = async (method: string, params: object): Promise<Record<string, unknown>> => {
    const id = `${socket.sent.length}`;
    await socket.receive({ id, method, params });
    return socket.sent.find((item) => item.id === id)!;
  };
  const listed = await ask("tabs.list", { session: "chat" }) as { result: Array<{ id: number; owner: string }> };
  assert.deepEqual(listed.result.map(({ id, owner }) => ({ id, owner })), [{ id: 1, owner: "user" }]);
  const refused = await ask("agent.call", { session: "chat", tool: "snapshot", args: { tab: 2 } }) as { result: { ok: boolean; code: string } };
  assert.equal(refused.result.ok, false);
  assert.equal(refused.result.code, "PAGE_BLOCKED");
  const missing = await ask("agent.call", { session: "chat", tool: "click", args: { ref: "e1" } }) as { result: { ok: boolean; code: string } };
  assert.equal(missing.result.code, "NO_TAB");
  assert.deepEqual(it.calls, []);
});

test("a script whose page went away has an unknown outcome; one that threw has a known one", async () => {
  const evaluated = async (evaluate: () => Promise<unknown>): Promise<string> => {
    const it = extension({ config: { port: 4321, token: "a".repeat(64) }, evaluate });
    await settle();
    const socket = it.sockets[0]!;
    socket.open();
    await socket.receive({ id: "eval", method: "agent.call", params: { session: "chat", tool: "evaluate", args: { tab: 3, script: "send()" } } });
    return (socket.sent.find((item) => item.id === "eval") as { result: { code: string } }).result.code;
  };
  assert.equal(await evaluated(async () => { throw new Error("Inspected target navigated or closed"); }), "OUTCOME_UNKNOWN");
  assert.equal(await evaluated(async () => ({ result: {}, exceptionDetails: { text: "Uncaught" } })), "SCRIPT_ERROR");
});
