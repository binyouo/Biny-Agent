import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { remotePairingUrl } from "../src/remote/address.js";
import type { RemoteRequest } from "../src/remote/api.js";
import { generateConnectCode } from "../src/remote/crypto.js";
import { relayWithHost } from "./helpers/remoteRelay.js";
import type { TimelineTool, TimelineTurn } from "../src/desktop/renderer/src/sessionTimeline.js";

const command = "rm -rf dist";
const pendingTool: TimelineTool = {
  id: "tool-1", runId: "11111111-1111-4111-8111-111111111111", tool: "Bash", args: { command }, status: "waiting", updates: [],
  command: { command, stdout: "", stderr: "" },
  permission: { requestId: "perm-1", resolved: false, request: {
    toolCallId: "tool-1", tool: "Bash", title: "Command execution request", command, details: `${command}\nRemoves generated files.`,
    reason: `Run ${command}`, actionType: "shell", riskLevel: "critical", requireFullYes: true
  } }
};
const earlier: TimelineTurn = { id: "t1", userMessageId: "m1", user: "Earlier question", assistant: "Earlier answer", reasoning: "", skills: [], status: "completed", tools: [], steps: [] };
const running: TimelineTurn = { id: pendingTool.runId!, userMessageId: "m2", user: "Run the release checks", assistant: "", reasoning: "", skills: [], status: "waiting_permission",
  tools: [pendingTool], steps: [{ kind: "tool", id: pendingTool.id, tool: pendingTool }] };

test("remote client pairs from the window hash, drives a Host session, and never resends after reconnecting", { timeout: 20_000 }, async t => {
  const hostCode = generateConnectCode();
  const hooks = registerHooks({ load(url, context, next) { return url.endsWith(".css") ? { format: "module", shortCircuit: true, source: "export {};" } : next(url, context); } });
  const { JSDOM } = await import("jsdom");
  const React = await import("react");
  const dom = new JSDOM("<div id='root'></div>", { url: "http://localhost/remote.html", pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator, history: dom.window.history, Node: dom.window.Node, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement,
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window), cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window), ResizeObserver: class { observe() {} unobserve() {} disconnect() {} }, React, IS_REACT_ACT_ENVIRONMENT: true })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  dom.window.HTMLElement.prototype.scrollIntoView = () => undefined;
  const { createRoot } = await import("react-dom/client");
  const { RemoteClientApp } = await import("../src/desktop/renderer/src/remoteClient/RemoteClientApp.js");
  const { desktopWindowPlatform } = await import("../src/desktop/renderer/src/remoteClient/platform.js");
  const requests: RemoteRequest[] = [];
  let emit: (value: unknown) => void = () => undefined;
  const idle = { sessionId: "s1", model: "test-model", state: { kind: "idle" } };
  const relay = await relayWithHost(t, hostCode, async (request, notify) => {
    requests.push(request);
    emit = notify;
    switch (request.method) {
      case "identify": return { host: { name: "Studio Mac" } };
      case "projects": return { items: [{ id: "p1", name: "Demo project", path: "/work/demo" }] };
      case "sessions": return { items: [{ id: "s1", title: "Earlier work" }] };
      case "open": return idle;
      case "timeline": return request.before
        ? { turns: [{ ...earlier, id: "t0", userMessageId: "m0", assistant: "First answer" }], hasEarlier: false, total: 2 }
        : { turns: [earlier], hasEarlier: true, total: 2 };
      default: return { accepted: true };
    }
  });

  const link = remotePairingUrl(relay.relayUrl, hostCode);
  const deviceId = "6f1b7a4e-3f43-4a52-9d2e-0b6b2c1d0a11";
  dom.reconfigure({ url: `http://localhost/remote.html#${new URLSearchParams({ link, deviceId, deviceName: "Laptop", deviceApp: "Biny Desktop 0.1.3" })}` });
  const root = createRoot(document.getElementById("root")!);
  const text = () => document.body.textContent ?? "";
  const settle = async (condition: () => boolean, message: string): Promise<void> => {
    const deadline = Date.now() + 5000;
    while (!condition()) {
      assert.ok(Date.now() < deadline, `${message}\n${text()}`);
      await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
    }
  };
  const button = (label: string) => { const found = [...document.querySelectorAll("button")].find(item => item.textContent?.includes(label)); assert.ok(found, label); return found; };
  const type = async (element: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!.call(element, value);
    await React.act(async () => { element.dispatchEvent(new dom.window.Event("input", { bubbles: true })); });
  };
  try {
    await React.act(async () => root.render(React.createElement(RemoteClientApp, { platform: desktopWindowPlatform() })));
    assert.equal(dom.window.location.hash, "", "the pairing secret is removed from the window URL");
    await settle(() => text().includes("Demo project"), "project list");
    assert.match(text(), /Studio Mac · 127\.0\.0\.1:\d+ · 端到端加密/u);
    assert.deepEqual(requests.find(request => request.method === "identify"), { id: requests[0]!.id, method: "identify", device: { id: deviceId, name: "Laptop", app: "Biny Desktop 0.1.3" } });
    assert.equal(requests[0]!.method, "identify", "the device identifies before any other request");
    await React.act(async () => button("Demo project").click());
    await settle(() => text().includes("Earlier work"), "session list");
    await React.act(async () => button("Earlier work").click());
    await settle(() => text().includes("Earlier answer"), "chat history");
    await React.act(async () => button("加载更早消息").click());
    await settle(() => text().includes("First answer"), "preceding history");
    assert.ok(text().indexOf("First answer") < text().indexOf("Earlier answer"));
    assert.ok(requests.some(request => request.method === "timeline" && request.before === "m1" && request.turns === 20));
    assert.doesNotMatch(text(), /加载更早消息/u);
    assert.deepEqual(requests.filter(request => request.method === "open").map(request => (request as { sessionId: string }).sessionId), ["s1"]);

    await type(document.querySelector<HTMLTextAreaElement>(".rc-composer textarea")!, "Run the release checks");
    await React.act(async () => button("发送").click());
    await settle(() => requests.some(request => request.method === "send"), "send request");
    assert.deepEqual(requests.filter(request => request.method === "send").map(request => (request as { text: string }).text), ["Run the release checks"]);

    const runId = pendingTool.runId!;
    await React.act(async () => {
      emit({ t: "update", view: { ...idle, state: { kind: "runs", activeRun: { runId } } }, event: "permission.requested" });
      emit({ t: "turn", sessionId: "s1", turn: running });
    });
    await settle(() => text().includes("Run the release checks") && Boolean(document.querySelector("input[placeholder='yes']")), "permission card");
    assert.match(text(), /rm -rf dist/u);
    assert.match(text(), /Earlier answer/u, "earlier turns stay in the timeline");
    const composer = document.querySelector<HTMLTextAreaElement>(".rc-composer textarea")!;
    assert.equal(composer.disabled, false, "user can draft the next message while a turn is running");
    await type(composer, "Draft while running");
    await React.act(async () => { composer.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
    assert.equal(requests.filter(request => request.method === "send").length, 1, "Enter while running must not send a second message");
    assert.equal(button("允许一次").disabled, true, "high-risk approval requires typing yes");
    assert.ok(button("本会话允许"), "the session-scoped approval from the desktop card is available");
    await type(document.querySelector<HTMLInputElement>("input[placeholder='yes']")!, "yes");
    await React.act(async () => button("允许一次").click());
    await settle(() => requests.some(request => request.method === "permission"), "permission answer");
    const answered = requests.find(request => request.method === "permission")!;
    assert.deepEqual(answered, { id: answered.id, method: "permission", sessionId: "s1", requestId: "perm-1", approved: true, confirmation: "yes", action: "allow_once", scope: "once" });

    await React.act(async () => { emit({ t: "turn", sessionId: "s1", turn: { ...running, status: "running", tools: [{ ...pendingTool, status: "running", permission: { ...pendingTool.permission!, resolved: true, approved: true, action: "allow_once" } }],
      steps: [{ kind: "tool", id: pendingTool.id, tool: { ...pendingTool, status: "running", permission: { ...pendingTool.permission!, resolved: true, approved: true, action: "allow_once" } } }] } }); });
    await settle(() => text().includes("已允许一次"), "resolved permission");
    await React.act(async () => { emit({ t: "update", view: { ...idle, state: { kind: "runs", activeRun: { runId } } }, event: "permission.resolved" }); });
    await settle(() => text().includes("停止"), "stop button");
    await React.act(async () => button("停止").click());
    await settle(() => requests.some(request => request.method === "cancel"), "cancel request");
    assert.equal((requests.find(request => request.method === "cancel") as { runId: string }).runId, runId);

    const sendsBefore = requests.filter(request => request.method === "send").length;
    for (const socket of relay.phones.values()) socket.close(4000, "relay dropped");
    await settle(() => text().includes("未完成的操作不会自动重发"), "disconnect banner");
    const opensBefore = requests.filter(request => request.method === "open").length;
    await React.act(async () => button("重新连接").click());
    await settle(() => requests.filter(request => request.method === "open").length === opensBefore + 1 && !text().includes("未完成的操作"), "session reopened after reconnect");
    await settle(() => text().includes("Earlier answer") && requests.filter(request => request.method === "timeline").length >= 3, "timeline after reconnect");
    assert.equal(requests.filter(request => request.method === "send").length, sendsBefore, "reconnecting does not resend messages");

    await React.act(async () => button("断开").click());
    assert.ok(button("确认断开"), "disconnect requires confirmation before clearing pairing");
    await React.act(async () => button("确认断开").click());
    assert.match(text(), /连接到 Biny/u);
    await type(document.querySelector<HTMLInputElement>("input")!, "biny://connect?v=1&e2e=1&u=http%3A%2F%2Fevil.example&k=x");
    await React.act(async () => button("连接").click());
    assert.match(text(), /配对链接无效/u);
  } finally {
    await React.act(() => root.unmount()); dom.window.close(); hooks.deregister();
    for (const [key, value] of saved) { if (value) Object.defineProperty(globalThis, key, value); else Reflect.deleteProperty(globalThis, key); }
  }
});
