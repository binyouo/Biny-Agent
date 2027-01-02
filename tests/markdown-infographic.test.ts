import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { JSDOM } from "jsdom";

const nodeVersion = Object.getOwnPropertyDescriptor(process.versions, "node")!;
try {
  Object.defineProperty(process.versions, "node", { ...nodeVersion, value: undefined });
  await import("@antv/infographic");
} finally {
  Object.defineProperty(process.versions, "node", nodeVersion);
}

const validSource = "infographic list-row-simple-horizontal-arrow\ndata\n  items\n    - label 第一步\n    - label 第二步";
const theme = { dark: false, background: "#ffffff", primary: "#0055aa", palette: ["#0055aa", "#00aa55"], font: "sans-serif" };

function setupDom() {
  const dom = new JSDOM("<!doctype html><html data-theme='light'><head></head><body><div id='root'></div></body></html>", { url: "https://localhost/", pretendToBeVisual: true });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, Node: dom.window.Node, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, SVGElement: dom.window.SVGElement, MutationObserver: dom.window.MutationObserver, DOMParser: dom.window.DOMParser, XMLSerializer: dom.window.XMLSerializer, IS_REACT_ACT_ENVIRONMENT: true });
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: dom.window.navigator });
  Object.defineProperty(dom.window.HTMLElement.prototype, "innerText", { configurable: true, get() { return this.textContent; }, set(value: string) { this.textContent = value; } });
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) as unknown as MediaQueryList;
  Object.defineProperty(dom.window.document, "fonts", { configurable: true, value: { forEach() {} } });
  Object.defineProperty(dom.window.SVGElement.prototype, "getBBox", { configurable: true, value: () => ({ x: 0, y: 0, width: 100, height: 100 }) });
  Object.defineProperty(dom.window.SVGElement.prototype, "getBoundingClientRect", { configurable: true, value: () => ({ x: 0, y: 0, top: 0, left: 0, right: 100, bottom: 100, width: 100, height: 100, toJSON() {} }) });
  Object.assign(globalThis, { requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window), cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window) });
  return dom;
}

async function until(predicate: () => boolean): Promise<void> {
  const deadline = performance.now() + 5_000;
  while (!predicate()) {
    assert.ok(performance.now() < deadline, "可观察结果应在五秒内出现");
    await React.act(async () => new Promise<void>(resolve => setImmediate(resolve)));
  }
}

test("真实信息图库绘制文本、继承主题并移除用户主题，原始容器与字体资源被回收", async () => {
  const dom = setupDom();
  try {
    const { renderInfographic } = await import("../src/desktop/pages/infographicRendering.js");
    const source = validSource.replace("infographic ", "").replace("data\n", "data\n  theme\n    colorBg red\n");
    const output = await renderInfographic(source, 480, theme, new AbortController().signal);
    const svg = new dom.window.DOMParser().parseFromString(output.svg, "image/svg+xml").documentElement;
    assert.equal(svg.localName, "svg");
    assert.match(svg.textContent ?? "", /第一步/);
    assert.match(svg.textContent ?? "", /第二步/);
    assert.equal(svg.getAttribute("width"), "480px");
    assert.match(svg.getAttribute("viewBox") ?? "", /^-20 -20 /);
    assert.match(output.svg, /#0055aa/i);
    assert.equal(output.code, source);
    assert.equal(output.resourceErrors, 0);
    assert.equal(document.querySelectorAll("body > div").length, 1, "离屏容器已移除");
    assert.equal(document.querySelectorAll("head link").length, 0, "沿用现有字体，不注入远程 CSS");
    await assert.rejects(renderInfographic("infographic unknown-template\ndata\n  items\n    - label incomplete", 600, theme, new AbortController().signal));
    assert.equal(document.querySelectorAll("body > div").length, 1);
  } finally { dom.window.close(); }
});

test("外部图标先读取为净化静态 SVG，脚本、事件、CSS URL 与主动地址不能进入宿主", async () => {
  const dom = setupDom();
  const originalFetch = globalThis.fetch;
  const requests: Array<{ url: string; credentials: RequestCredentials | undefined; redirect: RequestRedirect | undefined }> = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url: String(url), credentials: options?.credentials, redirect: options?.redirect });
    return new Response('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="alert(1)"><script>alert(1)</script><style>.x{fill:url(\'https://evil.example/a\')}</style><a href="javascript:alert(1)"><circle r="4" fill="blue"/></a></svg>', { headers: { "content-type": "image/svg+xml" } });
  };
  try {
    const { renderInfographic, sanitizeInfographicSvg } = await import("../src/desktop/pages/infographicRendering.js");
    const source = "infographic list-row-horizontal-icon-arrow\ndata\n  items\n    - label icon\n      icon ref:url:svg:https://example.com/icon.svg";
    for (const icon of ["ref:url:svg:https://example.com/icon.svg", "ref:search:svg:server", "server"]) {
      const offline = await renderInfographic(source.replace("ref:url:svg:https://example.com/icon.svg", icon), 600, theme, new AbortController().signal);
      assert.deepEqual([offline.remoteResources, offline.resourceErrors, requests.length], [1, 0, 0], "没有用户同意时不联网，只说明还有图标没加载");
    }
    const output = await renderInfographic(source, 600, theme, new AbortController().signal, true);
    assert.equal(output.remoteResources, 0);
    assert.deepEqual(requests, [{ url: "https://example.com/icon.svg", credentials: "omit", redirect: "error" }]);
    assert.match(output.svg, /<circle/);
    assert.doesNotMatch(output.svg, /<script|onload=|javascript:|https:\/\/evil|@import/i);
    const raster = await sanitizeInfographicSvg('<svg xmlns="http://www.w3.org/2000/svg"><image width="12" height="12" href="data:image/png;base64,AAAA" onerror="alert(1)"/><image href="https://evil.example/p.png"/><style>@import "https://evil.example/x.css";</style></svg>');
    assert.match(raster, /data:image\/png;base64,AAAA/);
    assert.doesNotMatch(raster, /onerror|evil\.example|@import/);
    const text = await sanitizeInfographicSvg('<svg xmlns="http://www.w3.org/2000/svg"><foreignObject width="100" height="20"><span xmlns="http://www.w3.org/1999/xhtml" style="font-size:14px;color:red;display:flex;position:fixed;background-image:u\\72l(&quot;https://evil.example/p.png&quot;)" onclick="alert(1)">中文标签<iframe src="https://evil.example/"></iframe><script>alert(1)</script><img src="https://evil.example/p.png" onerror="alert(1)"/></span></foreignObject></svg>');
    assert.match(text, /中文标签/);
    assert.match(text, /foreignObject/);
    assert.match(text, /font-size:\s*14px/);
    assert.doesNotMatch(text, /iframe|<script|onclick|onerror|evil\.example|url\(|position|background-image/);
    const failed = await renderInfographic(source.replace("ref:url:svg:https://example.com/icon.svg", "javascript:alert(1)"), 600, theme, new AbortController().signal, true);
    assert.equal(failed.resourceErrors, 1, "资源拒绝有可见的失败结果");
    assert.equal(requests.length, 1, "主动地址不会转为网络探测");
    const prefixed = await renderInfographic(source.replace("https://example.com/icon.svg", "javascript:alert(1)"), 600, theme, new AbortController().signal, true);
    assert.equal(prefixed.resourceErrors, 1);
    assert.equal(requests.length, 1, "远程资源前缀不能将主动地址转为图标检索");
    const plain = await renderInfographic(source.replace("https://example.com", "http://192.168.1.1"), 600, theme, new AbortController().signal, true);
    assert.deepEqual([plain.resourceErrors, requests.length], [1, 1], "只允许 https，不去访问本地网络里的设备");
  } finally { globalThis.fetch = originalFetch; dom.window.close(); }
});

test("按名称找图标使用当前的图标服务，再读取它返回的图片", async () => {
  const dom = setupDom();
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  globalThis.fetch = async (input) => {
    const url = String(input);
    requests.push(url);
    return url.startsWith("https://www.weavefox.cn/") ? Response.json({ success: true, data: ["https://icons.example/server.svg"] })
      : new Response('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle r="4"/></svg>', { headers: { "content-type": "image/svg+xml" } });
  };
  try {
    const { renderInfographic } = await import("../src/desktop/pages/infographicRendering.js");
    const output = await renderInfographic("infographic list-row-horizontal-icon-arrow\ndata\n  items\n    - label 服务器\n      icon ref:search:svg:server", 600, theme, new AbortController().signal, true);
    assert.deepEqual(requests, ["https://www.weavefox.cn/api/v1/infographic/icon?text=server&topK=1", "https://icons.example/server.svg"]);
    assert.deepEqual([output.remoteResources, output.resourceErrors], [0, 0]);
    assert.match(output.svg, /<circle/);
  } finally { globalThis.fetch = originalFetch; dom.window.close(); }
});

test("信息图在资源读取取消后拒绝旧结果，不留下原始渲染节点", async () => {
  const dom = setupDom();
  const originalFetch = globalThis.fetch;
  let entered = false;
  globalThis.fetch = async (_url, options) => new Promise<Response>((_resolve, reject) => {
    entered = true;
    options?.signal?.addEventListener("abort", () => reject(options.signal?.reason), { once: true });
  });
  try {
    const { renderInfographic } = await import("../src/desktop/pages/infographicRendering.js");
    const controller = new AbortController();
    const pending = renderInfographic("infographic list-row-horizontal-icon-arrow\ndata\n  items\n    - label old\n      icon ref:url:https://example.com/icon.svg", 600, theme, controller.signal, true);
    const rejected = assert.rejects(pending, error => error instanceof Error && error.name === "AbortError");
    await until(() => entered);
    controller.abort();
    await rejected;
    assert.equal(document.querySelectorAll("body > div").length, 1);
  } finally { globalThis.fetch = originalFetch; dom.window.close(); }
});

test("库开始离屏绘制时取消也释放实际 DOM 观察器", async () => {
  const dom = setupDom();
  const controller = new AbortController();
  const active = new Set<MutationObserver>();
  class TrackedObserver extends dom.window.MutationObserver {
    override observe(target: Node, options?: MutationObserverInit): void {
      active.add(this);
      super.observe(target, options);
      if (target === document && !controller.signal.aborted) controller.abort();
    }
    override disconnect(): void { active.delete(this); super.disconnect(); }
  }
  Object.assign(globalThis, { MutationObserver: TrackedObserver });
  try {
    const { renderInfographic } = await import("../src/desktop/pages/infographicRendering.js");
    await assert.rejects(renderInfographic(validSource, 600, theme, controller.signal), error => error instanceof Error && error.name === "AbortError");
    assert.equal(active.size, 0, "取消不遗留第三方离屏节点的 document 观察器");
    assert.equal(document.querySelectorAll("body > div").length, 1);
  } finally {
    for (const observer of active) observer.disconnect();
    Object.assign(globalThis, { MutationObserver: dom.window.MutationObserver });
    dom.window.close();
  }
});
