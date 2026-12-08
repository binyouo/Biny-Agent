import assert from "node:assert/strict";
import { test } from "node:test";

interface Harness {
  calls: string[];
  text(): string;
  click(label: string): Promise<void>;
  has(label: string): boolean;
  stored(): string | null;
  done(): number;
  dispose(): Promise<void>;
}

async function renderIntro(options: { platform?: string; screen?: string; accessibility?: boolean; helper?: { accessibility: string; screenRecording: string } } = {}): Promise<Harness & { pending(): boolean; mount(): Promise<void> }> {
  const { JSDOM } = await import("jsdom");
  const React = await import("react");
  const dom = new JSDOM("<div id='root'></div>", { url: "http://localhost/" });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator, HTMLElement: dom.window.HTMLElement, React, IS_REACT_ACT_ENVIRONMENT: true })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  dom.window.document.documentElement.dataset.platform = options.platform ?? "darwin";
  const calls: string[] = [];
  const state = { screen: options.screen ?? "not-determined", accessibility: options.accessibility ?? false };
  Object.assign(dom.window, {
    biny: {
      activityPermissions: async () => ({ platform: "darwin", screenRecording: state.screen, accessibility: state.accessibility, openSettingsCapable: true }),
      requestActivityPermission: async (pane: string) => { calls.push(`request:${pane}`); },
      openSystemSettings: async (pane: string) => { calls.push(`open:${pane}`); }
    },
    binyComputer: {
      diagnostics: async () => { calls.push("helper:diagnostics"); return { permissions: options.helper ?? { accessibility: "denied", screenRecording: "denied" } }; },
      requestAccessibility: async () => { calls.push("helper:request"); return { permissions: options.helper ?? { accessibility: "denied", screenRecording: "denied" } }; }
    }
  });
  const { createRoot } = await import("react-dom/client");
  const { PermissionsIntro } = await import("../src/desktop/renderer/src/components/overlays/PermissionsIntro.js");
  const { permissionsIntroPending } = await import("../src/desktop/renderer/src/components/overlays/permissionsIntroState.js");
  const root = createRoot(document.getElementById("root")!);
  let finished = 0;
  const find = (label: string) => [...document.querySelectorAll("button")].find(item => item.textContent === label);
  return {
    calls,
    pending: () => permissionsIntroPending(),
    mount: async () => { await React.act(async () => root.render(React.createElement(PermissionsIntro, { onDone: () => { finished++; } }))); },
    text: () => document.body.textContent ?? "",
    has: label => find(label) !== undefined,
    click: async label => {
      const rows = [...document.querySelectorAll("li")];
      const target = rows.find(row => row.querySelector("strong")?.textContent === label)?.querySelector("button") ?? find(label);
      assert.ok(target, label);
      await React.act(async () => { target.click(); });
    },
    stored: () => dom.window.localStorage.getItem("biny.permissionsIntroDone"),
    done: () => finished,
    async dispose() {
      await React.act(() => root.unmount()); dom.window.close();
      for (const [key, value] of saved) { if (value) Object.defineProperty(globalThis, key, value); else Reflect.deleteProperty(globalThis, key); }
    }
  };
}

test("the permissions page shows on a Mac until continued, and only on a Mac", async () => {
  const mac = await renderIntro();
  try {
    assert.equal(mac.pending(), true);
    await mac.mount();
    await mac.click("继续");
    assert.equal(mac.done(), 1);
    assert.equal(mac.stored(), "true");
    assert.equal(mac.pending(), false, "continued once, not shown again");
  } finally { await mac.dispose(); }

  const other = await renderIntro({ platform: "other" });
  try { assert.equal(other.pending(), false); } finally { await other.dispose(); }
});

test("opening the page asks the system for nothing and does not start the Computer Use component", async () => {
  const ui = await renderIntro({ screen: "granted", accessibility: false });
  try {
    await ui.mount();
    assert.deepEqual(ui.calls, []);
    assert.match(ui.text(), /屏幕录制.*已授权/u);
    assert.ok(ui.has("授权"), "accessibility is offered");
    assert.ok(ui.has("检查并授权"), "the component's state is unknown until asked");
  } finally { await ui.dispose(); }
});

test("granting asks the system first and then opens the matching settings pane; the component asks for itself", async () => {
  const ui = await renderIntro({ helper: { accessibility: "granted", screenRecording: "denied" } });
  try {
    await ui.mount();
    await ui.click("辅助功能");
    assert.deepEqual(ui.calls, ["request:accessibility", "open:accessibility"]);
    await ui.click("屏幕录制");
    assert.deepEqual(ui.calls.slice(2), ["request:screen-recording", "open:screen-recording"]);

    await ui.click("辅助功能（Biny Computer Use）");
    assert.equal(ui.calls[4], "helper:request");
    assert.match(ui.text(), /辅助功能（Biny Computer Use）.*已授权/u);
    assert.match(ui.text(), /Computer Use 组件还没有屏幕录制权限/u);
    await ui.click("打开屏幕录制设置");
    assert.equal(ui.calls.at(-1), "open:screen-recording");
  } finally { await ui.dispose(); }
});
