import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { registerHooks } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { BrowserEnvironmentStore } from "../src/desktop/browserEnvironments.js";
import { requestBrowser, type BrowserAutomationEndpoint } from "../src/tools/browser.js";
import { preparesPage } from "./helpers/browserPreparation.js";

/** 内置浏览器里的一个假网页。onPress 决定点击后网页发生什么。 */
class Contents extends EventEmitter {
  static all: Contents[] = [];
  static hold = new Map<string, Promise<void>>();
  readonly id = Contents.all.push(this);
  url = "";
  changes = 0;
  field?: string;
  destroyed = false;
  openHandler?: (details: { url: string }) => unknown;
  onPress: () => void = () => undefined;
  navigationHistory = { canGoBack: () => false, canGoForward: () => false };
  debugger = Object.assign(new EventEmitter(), {
    isAttached: () => true, attach() {},
    sendCommand: async (method: string, params: Record<string, unknown>) => {
      if (preparesPage(method, params)) return { result: {} };
      if (method === "Input.dispatchMouseEvent") { if (params.type === "mouseReleased") this.onPress(); return {}; }
      const expression = String(params.expression);
      if (expression.includes("biny.pageMark")) {
        return { result: { value: { document: this.url, url: this.url, changes: this.changes, quietMs: 1000, requests: 0, scroll: "0,0", ...(this.field === undefined ? {} : { field: this.field }) } } };
      }
      if (expression === "document.readyState") return { result: { value: "complete" } };
      const page = { url: this.url, title: `Title of ${this.url}` };
      const operation = expression.includes("})(") ? expression.slice(expression.lastIndexOf("})(") + 3).split(",")[0] : "";
      return { result: { value: operation === "\"click\"" ? { x: 1, y: 1 } : operation === "\"read\"" ? { ...page, text: `Text of ${this.url}`, interactive: [] } : operation ? true : page } };
    }
  });
  async loadURL(url: string): Promise<void> {
    this.url = url;
    this.emit("did-navigate", {}, url);
    await Contents.hold.get(url);
    this.emit("did-stop-loading");
  }
  getURL(): string { return this.url; }
  getTitle(): string { return `Title of ${this.url}`; }
  isLoading(): boolean { return false; }
  isDestroyed(): boolean { return this.destroyed; }
  setWindowOpenHandler(handler: typeof this.openHandler): void { this.openHandler = handler; }
  stop(): void {}
  close(): void { this.destroyed = true; this.emit("destroyed"); }
}
class View {
  webContents = new Contents();
  setVisible(): void {}
  setBounds(): void {}
}

test("sessions in the built-in browser", async (t) => {
  Object.assign(globalThis, { __sessionTabsElectron: {
    BrowserWindow: class extends EventEmitter {}, WebContentsView: View, clipboard: {},
    session: { fromPartition: () => ({ cookies: { on() {}, get: async () => [] }, setProxy: async () => {}, closeAllConnections: async () => {} }) }
  } });
  const hooks = registerHooks({ load(url, context, next) {
    return /\/electron\/index\.js$/u.test(url)
      ? { format: "module", source: "export const {BrowserWindow,WebContentsView,clipboard,session}=globalThis.__sessionTabsElectron;", shortCircuit: true }
      : next(url, context);
  } });
  t.after(() => { hooks.deregister(); Reflect.deleteProperty(globalThis, "__sessionTabsElectron"); });
  const { DesktopBrowserService } = await import("../src/desktop/electron/main/DesktopBrowserService.js");
  type Browser = InstanceType<typeof DesktopBrowserService>;
  const at = (name: string): string => `https://example.invalid/${name}`;
  const scenario = async (name: string, run: (browser: Browser, ask: (sessionId: string, method: string, args: object) => Promise<Record<string, unknown>>) => Promise<void>): Promise<void> => {
    await t.test(name, async () => {
      const root = await mkdtemp(path.join(os.tmpdir(), "biny-session-tabs-"));
      Contents.all = []; Contents.hold.clear();
      const browser = new DesktopBrowserService(async () => path.join(root, "cookies.json"), undefined, undefined, new BrowserEnvironmentStore());
      browser.attachDesktopWindow(Object.assign(new EventEmitter(), {
        isDestroyed: () => false, getContentBounds: () => ({ width: 1200, height: 800 }),
        contentView: { addChildView() {}, removeChildView() {} }, webContents: { send() {}, getZoomFactor: () => 1 }
      }) as unknown as Electron.BrowserWindow);
      try {
        const endpoint: BrowserAutomationEndpoint = await browser.startAutomationServer(path.join(root, "browser.sock"));
        await run(browser, async (sessionId, method, args) => await requestBrowser(endpoint, method, { projectId: "project", sessionId, ...args }) as Record<string, unknown>);
      } finally { await browser.dispose(); await rm(root, { recursive: true, force: true }); }
    });
  };

  await scenario("a slow page of one session does not hold up another, while one session's operations keep their order", async (_browser, ask) => {
    let release!: () => void;
    Contents.hold.set(at("slow"), new Promise<void>((resolve) => { release = resolve; }));
    const done: string[] = [];
    const slow = ask("one", "navigate", { url: at("slow") }).then(() => done.push("slow"));
    const next = ask("one", "read_dom", {}).then((page) => { done.push("next"); return page; });
    await ask("two", "navigate", { url: at("quick") }).then(() => done.push("quick"));
    assert.deepEqual(done, ["quick"]);
    release();
    await slow;
    assert.equal((await next).url, at("slow"));
    assert.deepEqual(done, ["quick", "slow", "next"]);
  });

  await scenario("the page the user is viewing stays in front until a finished page is shown", async (browser, ask) => {
    const mine = browser.browserAction("project", { type: "new", url: at("mine") }).activeId!;
    browser.showEmbeddedBrowser("project", mine, { x: 0, y: 0, width: 600, height: 400 });
    await ask("one", "navigate", { url: at("work") });
    assert.equal(browser.browserSnapshot("project").activeId, mine);
    assert.equal(browser.browserSnapshot("project").tabs.length, 2);
    await ask("one", "navigate", { url: at("result"), show: true });
    const { activeId, tabs } = browser.browserSnapshot("project");
    assert.equal(tabs.length, 2, "the session keeps its own tab");
    assert.equal(tabs.find((tab) => tab.id === activeId)?.url, at("result"));
    assert.equal(tabs.find((tab) => tab.id === mine)?.url, at("mine"));
  });

  await scenario("an action returns the page after it and says when nothing changed", async (_browser, ask) => {
    await ask("one", "navigate", { url: at("work") });
    const page = Contents.all.at(-1)!;
    const idle = await ask("one", "click", { selector: "#go", observe: true });
    assert.equal(idle.effect, "none");
    assert.equal(idle.text, `Text of ${at("work")}`);
    assert.equal(typeof idle.snapshotId, "string");
    page.onPress = () => { page.changes++; page.field = "typed"; };
    const changed = await ask("one", "click", { selector: "#go", observe: true });
    assert.equal("effect" in changed, false);
    assert.equal(changed.focusedValue, "typed");
    assert.equal("text" in await ask("one", "click", { selector: "#go" }), false, "callers that do not ask get the short answer");
  });

  await scenario("a link that wants a new tab opens in the session's own tab", async (browser, ask) => {
    await ask("one", "navigate", { url: at("list") });
    const page = Contents.all.at(-1)!;
    page.onPress = () => { page.openHandler!({ url: at("detail") }); };
    const result = await ask("one", "click", { selector: "a", observe: true });
    assert.equal(result.openedInSameTab, at("detail"));
    assert.equal(result.url, at("detail"));
    assert.equal(browser.browserSnapshot("project").tabs.length, 1);
  });
});
