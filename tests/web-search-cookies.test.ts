import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { after, beforeEach, test } from "node:test";

// Electron 模块只加载一次，两个测试共用同一份模拟的 Cookie 存储。
type FakeCookie = { name: string } & Record<string, unknown>;
let text = "";
const partitions = new Map<string, FakeCookie[]>();
Object.assign(globalThis, { __webCookieElectron: {
  BrowserWindow: class {}, WebContentsView: class {}, clipboard: { readText: () => text, writeText: (value: string) => { text = value; } },
  session: { fromPartition: (id: string) => {
    const cookies = partitions.get(id) ?? []; partitions.set(id, cookies);
    return { setProxy: async () => {}, closeAllConnections: async () => {}, cookies: { on() {}, get: async () => [...cookies],
      set: async (value: FakeCookie) => { if (value.name === "rejected") throw new Error("Failed to set cookie"); cookies.push(value); },
      remove: async (_url: string, name: string) => { const index = cookies.findIndex((item) => item.name === name); if (index >= 0) cookies.splice(index, 1); } } };
  } }
} });
const hooks = registerHooks({ load(url, context, next) { return /\/electron\/index\.js$/.test(url) ? { format: "module", source: "export const {BrowserWindow,WebContentsView,clipboard,session,dialog}=globalThis.__webCookieElectron;", shortCircuit: true } : next(url, context); } });
const { DesktopBrowserService } = await import("../src/desktop/electron/main/DesktopBrowserService.js");
const { BrowserEnvironmentStore } = await import("../src/desktop/browserEnvironments.js");
beforeEach(() => partitions.clear());
after(() => hooks.deregister());

test("导入、导出和清除仅影响小红书 Cookie，拒绝其他域名", async () => {
  text = JSON.stringify([{ domain: ".xiaohongshu.com", name: "session", value: "test-cookie", path: "/", secure: true }]);
  const browser = new DesktopBrowserService(async () => "/unused");
  const imported = await browser.importXiaohongshuCookies();
  assert.equal(imported.total, 1);
  await browser.exportXiaohongshuCookies();
  assert.equal(JSON.parse(text)[0].name, "session");
  text = JSON.stringify([{ domain: ".example.com", name: "other", value: "secret", path: "/" }]);
  await assert.rejects(browser.importXiaohongshuCookies(), /小红书/);
  assert.equal((await browser.xiaohongshuCookieStatus()).total, 1);
  assert.equal((await browser.clearXiaohongshuCookies()).total, 0);
  assert.equal(partitions.has("persist:biny-browser"), false);
});

test("复制浏览器环境的登录状态时，单条 Cookie 被拒绝不会中断其余的", async () => {
  const cookie = (name: string): FakeCookie => ({ name, domain: "example.com", path: "/", secure: true });
  const browser = new DesktopBrowserService(async () => "/unused", undefined, undefined, new BrowserEnvironmentStore());
  const work = await browser.createBrowserEnvironment({ name: "Work", proxy: { mode: "direct" } });
  assert.deepEqual(await browser.importBrowserEnvironmentCookies("default", work.id), { imported: 0, failed: 0 });
  const stored = (target: boolean): FakeCookie[] => [...partitions.entries()].find(([id]) => id.includes(work.id) === target)![1];
  stored(false).push(cookie("a"), cookie("rejected"), cookie("b"));
  stored(true).push(cookie("old"));
  assert.deepEqual(await browser.importBrowserEnvironmentCookies("default", work.id), { imported: 2, failed: 1 });
  assert.deepEqual(stored(true).map(({ name }) => name), ["a", "b"]);
});
