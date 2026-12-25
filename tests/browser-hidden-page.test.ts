import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { registerHooks } from "node:module";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { BrowserEnvironmentStore } from "../src/desktop/browserEnvironments.js";
import { preparesPage } from "./helpers/browserPreparation.js";

/** 只记录会影响网页是否照常运行的命令和输入。 */
class Page extends EventEmitter {
  static last: Page;
  static navigating = false;
  readonly id = 1;
  readonly log: string[] = [];
  url = "about:blank";
  destroyed = false;
  constructor() { super(); Page.last = this; }
  debugger = Object.assign(new EventEmitter(), { isAttached: () => true, attach() {}, sendCommand: async (method: string, params: Record<string, unknown>) => {
    if (method === "Emulation.setFocusEmulationEnabled") this.log.push(params.enabled ? "运行" : "隐藏");
    else if (preparesPage(method, params)) {
      this.log.push("等画面");
      if (Page.navigating) throw new Error("Inspected target navigated or closed");
    }
    else if (method.startsWith("Input.")) this.log.push(String(params.type));
    return { result: { value: { url: this.url, title: "网页", x: 10, y: 20, width: 800, height: 600 } } };
  } });
  navigationHistory = { canGoBack: () => false, canGoForward: () => false, getAllEntries: () => [] };
  async loadURL(url: string): Promise<void> { this.url = url; this.log.push("打开"); this.emit("did-navigate", {}, url); }
  getURL(): string { return this.url; }
  getTitle(): string { return "网页"; }
  isLoading(): boolean { return false; }
  isDestroyed(): boolean { return this.destroyed; }
  setWindowOpenHandler(): void {}
  stop(): void {}
  close(): void { this.destroyed = true; this.emit("destroyed"); }
}
class View { webContents = new Page(); setVisible(): void {} setBounds(): void {} }

test("Agent 操作没有显示出来的网页时让它照常运行，停下后恢复隐藏", async (context) => {
  Object.assign(globalThis, { __hiddenPage: { WebContentsView: View, BrowserWindow: class {}, clipboard: {}, session: { fromPartition: () => ({ cookies: { on() {}, get: async () => [] } }) } } });
  const hooks = registerHooks({ load(url, scope, next) {
    return /\/electron\/index\.js$/u.test(url) ? { format: "module", source: "export const {WebContentsView,BrowserWindow,clipboard,session}=globalThis.__hiddenPage;", shortCircuit: true } : next(url, scope);
  } });
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-hidden-page-"));
  context.after(async () => { await rm(root, { recursive: true, force: true }); });
  const { DesktopBrowserService } = await import("../src/desktop/electron/main/DesktopBrowserService.js");
  hooks.deregister();
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const browser = new DesktopBrowserService(async () => path.join(root, "cookies.json"), undefined, undefined, new BrowserEnvironmentStore(), () => {});
  const agent = async (method: string, args: object = {}): Promise<unknown> => await (browser as unknown as {
    executeAutomation(method: string, args: object): Promise<unknown>;
  }).executeAutomation(method, { projectId: "p", sessionId: "s", ...args });
  const idle = async (seconds: number): Promise<void> => { context.mock.timers.tick(seconds * 1_000); await new Promise((resolve) => { setImmediate(resolve); }); };
  const seen = (): string[] => Page.last.log.splice(0);

  await agent("navigate", { url: "https://example.test/" });
  assert.deepEqual(seen(), ["打开", "运行"], "加载期间就按可见处理");
  await agent("click", { selector: "#a" });
  assert.deepEqual(seen(), ["运行", "等画面", "mousePressed", "mouseReleased"], "画出一帧后才点击");
  await idle(20);
  await agent("cua", { action: { action: "scroll", x: 5, y: 5, deltaX: 0, deltaY: 40 } });
  assert.deepEqual(seen(), ["运行", "等画面", "mouseWheel"]);
  await idle(29);
  assert.deepEqual(seen(), [], "从最后一次操作算起");
  await idle(1);
  assert.deepEqual(seen(), ["隐藏"]);

  // 用户在面板里看着时，Agent 停下也不隐藏；两边都不用了才隐藏。
  const tabId = browser.browserSnapshot("p").activeId!;
  const viewer = { release() {}, confirm: async () => false, dialogOpened() {} };
  await agent("click", { selector: "#a" });
  browser.watchEmbeddedTab("p", tabId, viewer);
  await idle(30);
  assert.equal(seen().at(-1), "运行");
  await agent("click", { selector: "#a" });
  seen();
  browser.leaveEmbeddedTab(tabId);
  await idle(0);
  assert.deepEqual(seen(), ["运行"], "Agent 还在操作");
  await idle(30);
  assert.deepEqual(seen(), ["隐藏"]);

  Page.navigating = true;
  await agent("click", { selector: "#a" });
  assert.deepEqual(seen(), ["运行", "等画面", "mousePressed", "mouseReleased"], "网页跳转打断等待时照常操作");
  Page.navigating = false;
  await idle(30);
  seen();

  await agent("history");
  await agent("close");
  assert.deepEqual(seen(), [], "不碰网页内容的操作不用准备");
  await idle(60);
});
