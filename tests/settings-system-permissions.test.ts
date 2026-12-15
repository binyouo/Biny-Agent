import assert from "node:assert/strict";
import { test } from "node:test";

async function renderSettings() {
  const { JSDOM } = await import("jsdom");
  const React = await import("react");
  const dom = new JSDOM("<div id='root'></div>", { url: "http://localhost/" });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator, HTMLElement: dom.window.HTMLElement, React, IS_REACT_ACT_ENVIRONMENT: true })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const calls: string[] = [];
  const state = { screenRecording: "denied", accessibility: false, runtimeReady: true };
  Object.assign(dom.window, {
    biny: {
      activityPermissions: async () => { calls.push("read"); return { ...state }; },
      requestActivityPermission: async (pane: string) => { calls.push(`request:${pane}`); },
      openSystemSettings: async (pane: string) => { calls.push(`open:${pane}`); }
    },
    binyComputer: {
      diagnostics: async () => {
        calls.push("helper:diagnostics");
        return { runtimeReady: state.runtimeReady, permissions: { accessibility: "denied", screenRecording: "denied" } };
      },
      requestAccessibility: async () => {
        calls.push("helper:request");
        return { runtimeReady: true, permissions: { accessibility: "granted", screenRecording: "denied" } };
      }
    }
  });
  const { createRoot } = await import("react-dom/client");
  const { SettingsSystemPermissions } = await import("../src/desktop/renderer/src/components/settings/SettingsSystemPermissions.js");
  const root = createRoot(document.getElementById("root")!);
  await React.act(async () => root.render(React.createElement(SettingsSystemPermissions)));
  const find = (label: string) => [...document.querySelectorAll("button")].find(item => (item.getAttribute("aria-label") ?? item.textContent) === label);
  return {
    calls, state, find,
    async click(label: string) {
      const target = find(label);
      assert.ok(target, label);
      await React.act(async () => { target.click(); });
    },
    async dispose() {
      await React.act(() => root.unmount()); dom.window.close();
      for (const [key, value] of saved) { if (value) Object.defineProperty(globalThis, key, value); else Reflect.deleteProperty(globalThis, key); }
    }
  };
}

test("general settings never checks on mount or focus and only requests the selected permission", async () => {
  const ui = await renderSettings();
  try {
    window.dispatchEvent(new window.Event("focus"));
    assert.deepEqual(ui.calls, []);
    await ui.click("检查权限");
    window.dispatchEvent(new window.Event("focus"));
    assert.deepEqual(ui.calls, ["read", "helper:diagnostics"]);
    await ui.click("辅助功能 · 授权");
    await ui.click("屏幕录制 · 授权");
    assert.deepEqual(ui.calls.slice(2), ["request:accessibility", "open:accessibility", "read", "request:screen-recording", "open:screen-recording", "read"]);
    await ui.click("Biny Computer Use · 辅助功能 · 授权");
    assert.equal(ui.find("Biny Computer Use · 辅助功能 · 授权"), undefined);
    assert.ok(ui.find("辅助功能 · 授权"));
    await ui.click("Biny Computer Use · 屏幕录制 · 打开设置");
    assert.deepEqual(ui.calls.slice(-2), ["helper:request", "open:screen-recording"]);
  } finally { await ui.dispose(); }
});

test("manual refresh reflects revocation and never substitutes app grants for failed helper diagnostics", async () => {
  const ui = await renderSettings();
  try {
    ui.state.screenRecording = "granted";
    await ui.click("检查权限");
    assert.equal(ui.find("屏幕录制 · 授权"), undefined);
    assert.ok(ui.find("Biny Computer Use · 屏幕录制 · 打开设置"));
    ui.state.screenRecording = "denied";
    ui.state.runtimeReady = false;
    await ui.click("刷新权限");
    assert.ok(ui.find("屏幕录制 · 授权"));
    assert.equal(ui.find("Biny Computer Use · 屏幕录制 · 打开设置"), undefined);
    assert.match(document.querySelector('[role="alert"]')?.textContent ?? "", /无法读取/u);
    assert.deepEqual(ui.calls, ["read", "helper:diagnostics", "read", "helper:diagnostics"]);
  } finally { await ui.dispose(); }
});
