/** 浏览器环境的清空、删除和登录态替换先经应用内确认；取消或 Esc 不执行，也不关闭环境菜单。 */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { DesktopBrowserEnvironment } from "../src/desktop/protocol.js";

const work: DesktopBrowserEnvironment = { id: "synthetic-work", name: "Work", color: "#75c9f2", proxy: { mode: "system" } };

async function fixture(t: TestContext) {
  const restore: Array<() => void> = [];
  const replace = (target: object, key: PropertyKey, value: unknown): void => {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    restore.push(() => {
      if (descriptor) Object.defineProperty(target, key, descriptor);
      else Reflect.deleteProperty(target, key);
    });
    Object.defineProperty(target, key, { configurable: true, writable: true, value });
  };
  const calls: string[] = [];
  const notices: string[] = [];
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: "https://biny.test" });
  const { window } = dom;
  for (const [key, value] of Object.entries({
    window, document: window.document, navigator: window.navigator, CSS: window.CSS, Node: window.Node, HTMLElement: window.HTMLElement,
    HTMLDialogElement: window.HTMLDialogElement, IS_REACT_ACT_ENVIRONMENT: true
  })) replace(globalThis, key, value);
  replace(window.HTMLDialogElement.prototype, "showModal", function (this: HTMLDialogElement): void { this.open = true; });
  replace(window.HTMLDialogElement.prototype, "close", function (this: HTMLDialogElement): void { this.open = false; });
  replace(window, "biny", {
    browserEnvironments: async () => [{ id: "default", name: "默认", color: "#aeb5c2", proxy: { mode: "system" } }, structuredClone(work)],
    clearBrowserEnvironment: async (id: string) => { calls.push(`clear:${id}`); },
    deleteBrowserEnvironment: async (id: string) => { calls.push(`delete:${id}`); },
    importBrowserEnvironmentCookies: async (from: string, to: string) => { calls.push(`import:${from}->${to}`); return { imported: 3, failed: 0 }; }
  });
  const React = await import("react");
  replace(globalThis, "React", React);
  const { createRoot } = await import("react-dom/client");
  const { BrowserEnvironmentMenu } = await import("../src/desktop/renderer/src/components/workspace/BrowserEnvironmentMenu.js");
  const root = createRoot(window.document.getElementById("root")!);
  t.after(async () => {
    await React.act(() => root.unmount());
    dom.window.close();
    for (const undo of restore.reverse()) undo();
  });
  await React.act(async () => root.render(React.createElement(BrowserEnvironmentMenu, {
    current: work, disabled: false, onOpen: () => undefined, onNotice: message => notices.push(message)
  })));
  const button = (label: string, scope: ParentNode = window.document): HTMLButtonElement => {
    const found = [...scope.querySelectorAll<HTMLButtonElement>("button")].find(node => node.getAttribute("aria-label") === label || node.textContent?.trim() === label);
    assert.ok(found, `Expected button ${label}`);
    return found;
  };
  const click = async (target: HTMLButtonElement): Promise<void> => { await React.act(async () => { target.click(); }); };
  const dialog = (): HTMLDialogElement | null => window.document.querySelector<HTMLDialogElement>('dialog[role="alertdialog"][open]');
  const menuOpen = (): boolean => window.document.querySelector('.inspector-browser-environment-menu') !== null;
  await click(button("浏览器环境"));
  return { React, window, calls, notices, button, click, dialog, menuOpen };
}

test("取消确认不执行操作，菜单保持打开", async (t) => {
  const h = await fixture(t);
  await h.click(h.button("删除 Work"));
  const confirm = h.dialog();
  assert.ok(confirm, "删除前先显示应用内确认框");
  assert.match(confirm.textContent ?? "", /删除“Work”？/u);
  await h.click(h.button("取消", confirm));
  assert.equal(h.dialog(), null);
  assert.deepEqual(h.calls, []);
  assert.ok(h.menuOpen(), "取消后仍停留在环境菜单");
});

test("Esc 只关闭确认框，不执行操作也不关闭菜单", async (t) => {
  const h = await fixture(t);
  await h.click(h.button("清空 Work"));
  const confirm = h.dialog();
  assert.ok(confirm);
  await h.React.act(async () => {
    confirm.dispatchEvent(new h.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
  assert.equal(h.dialog(), null);
  assert.deepEqual(h.calls, []);
  assert.ok(h.menuOpen());
});

for (const [label, action, call, notice] of [
  ["清空 Work", "清空", "clear:synthetic-work", "已清空“Work”的网页数据。"],
  ["删除 Work", "删除", "delete:synthetic-work", "已删除“Work”。"],
  ["复制默认 Cookie 到 Work", "替换", "import:default->synthetic-work", "已复制 3 个 Cookie 到“Work”。"]
] as const) {
  test(`确认「${action}」后才执行并提示结果`, async (t) => {
    const h = await fixture(t);
    await h.click(h.button(label));
    assert.deepEqual(h.calls, [], "确认前不执行");
    const confirm = h.dialog();
    assert.ok(confirm);
    await h.click(h.button(action, confirm));
    assert.equal(h.dialog(), null);
    assert.deepEqual(h.calls, [call]);
    assert.deepEqual(h.notices, [notice]);
    assert.ok(h.menuOpen());
  });
}
