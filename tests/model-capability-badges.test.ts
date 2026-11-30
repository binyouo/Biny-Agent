/** 模型能力徽标的 DOM 回归：固定顺序、悬停说明与委托监听不随行数增长；视觉由用户人工验收。 */
import assert from "node:assert/strict";
import { test } from "node:test";

async function fixture(t: import("node:test").TestContext) {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM("<div id='root'></div><dialog open><div id='dialog-root'></div></dialog>", { url: "https://localhost/", pretendToBeVisual: true });
  const React = await import("react");
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element, Node: dom.window.Node, navigator: dom.window.navigator, React, IS_REACT_ACT_ENVIRONMENT: true,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window) })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const pointerListeners: string[] = [];
  const addEventListener = dom.window.document.addEventListener.bind(dom.window.document);
  dom.window.document.addEventListener = ((type: string, ...rest: unknown[]) => {
    if (type.startsWith("pointer")) pointerListeners.push(type);
    return (addEventListener as (...args: unknown[]) => void)(type, ...rest);
  }) as typeof dom.window.document.addEventListener;
  const { createRoot } = await import("react-dom/client");
  const { ModelCapabilityBadges } = await import("../src/desktop/renderer/src/components/ModelCapabilityBadges.js");
  const roots = [createRoot(dom.window.document.getElementById("root")!), createRoot(dom.window.document.getElementById("dialog-root")!)];
  t.after(async () => {
    await React.act(async () => { roots.forEach((root) => root.unmount()); });
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    dom.window.close();
  });
  type Capabilities = React.ComponentProps<typeof ModelCapabilityBadges>["capabilities"];
  return {
    document: dom.window.document, pointerListeners,
    async render(rows: Capabilities[], root = 0) {
      await React.act(async () => {
        roots[root]!.render(React.createElement("div", null, rows.map((capabilities, index) =>
          React.createElement("div", { className: "row", key: index }, React.createElement(ModelCapabilityBadges, { capabilities })))));
      });
    },
    pointer(type: "pointerover" | "pointerout", target: Element, relatedTarget?: Element) {
      target.dispatchEvent(new dom.window.MouseEvent(type, { bubbles: true, relatedTarget: relatedTarget ?? null }));
    },
    async waitFor<T>(read: () => T | null | undefined, label: string): Promise<T> {
      const deadline = Date.now() + 2_000;
      for (;;) {
        const value = read();
        if (value) return value;
        assert.ok(Date.now() < deadline, `timed out waiting for ${label}`);
        await new Promise((resolve) => dom.window.setTimeout(resolve, 10));
      }
    }
  };
}

test("徽标按图片输入、工具调用、推理、上下文的固定顺序只列出具备的能力", async (t) => {
  const h = await fixture(t);
  await h.render([
    { vision: true, tools: true, reasoning: true, contextWindow: 1_000_000 },
    { vision: false, tools: true, reasoning: false, contextWindow: 200_000 },
    { vision: false, tools: false, reasoning: false }
  ]);
  const rows = [...h.document.querySelectorAll("#root .row")];
  const describe = (row: Element) => [...row.querySelectorAll("[data-capability-tip]")].map((node) => node.getAttribute("aria-label"));
  assert.deepEqual(describe(rows[0]!), ["图片输入", "工具调用", "推理", "上下文窗口 1M"]);
  assert.deepEqual(describe(rows[1]!), ["工具调用", "上下文窗口 200K"]);
  assert.equal(rows[2]!.innerHTML, "", "没有任何能力时不渲染空容器");
});

test("悬停徽标显示说明，移出后隐藏；对话框内的说明挂在对话框里", async (t) => {
  const h = await fixture(t);
  await h.render([{ vision: false, tools: true, reasoning: false, contextWindow: 128_000 }]);
  await h.render([{ vision: true, tools: false, reasoning: false }], 1);
  const tools = h.document.querySelector('#root [data-capability="tools"]')!;
  h.pointer("pointerover", tools);
  const tip = await h.waitFor(() => h.document.querySelector(".model-capability-tooltip"), "tools tooltip");
  assert.equal(tip.textContent, "工具调用 · 可以调用工具与 MCP");
  assert.equal(tip.parentElement, h.document.body);
  h.pointer("pointerout", tools, h.document.body);
  assert.equal(h.document.querySelector(".model-capability-tooltip"), null);

  const context = h.document.querySelector("#root .model-capability-context")!;
  h.pointer("pointerover", context);
  assert.equal((await h.waitFor(() => h.document.querySelector(".model-capability-tooltip"), "context tooltip")).textContent, "上下文窗口 · 128,000 token");

  const vision = h.document.querySelector('#dialog-root [data-capability="vision"]')!;
  h.pointer("pointerover", vision);
  const dialogTip = await h.waitFor(() => h.document.querySelector("dialog .model-capability-tooltip"), "dialog tooltip");
  assert.equal(dialogTip.textContent, "图片输入 · 可以直接读取图片");
  assert.equal(h.document.querySelectorAll(".model-capability-tooltip").length, 1, "同一时刻只有一个说明浮层");
});

test("上千行徽标只安装一份委托监听", async (t) => {
  const h = await fixture(t);
  await h.render(Array.from({ length: 1_000 }, () => ({ vision: true, tools: true, reasoning: true, contextWindow: 1_000_000 })));
  assert.equal(h.document.querySelectorAll(".model-capability-badge").length, 3_000);
  assert.deepEqual(h.pointerListeners.sort(), ["pointerdown", "pointerout", "pointerover"]);
});
