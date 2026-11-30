import assert from "node:assert/strict";
import { test } from "node:test";

async function setupDom(): Promise<void> {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM("<!doctype html><html><body><div id=\"root\"></div></body></html>", {
    pretendToBeVisual: true,
    url: "https://localhost/"
  });
  const globals = globalThis as unknown as Record<string, unknown>;
  for (const key of ["window", "document", "Event", "CustomEvent", "KeyboardEvent", "MouseEvent", "Node", "Element", "HTMLElement", "SVGElement", "DocumentFragment", "MutationObserver", "getComputedStyle"]) {
    const value = (dom.window as unknown as Record<string, unknown>)[key];
    if (value !== undefined) globals[key] = value;
  }
  Object.defineProperty(globals, "navigator", { configurable: true, value: dom.window.navigator });
}

test("内容流式增长时表格与链接的 DOM 节点保持同一实例，不整棵重建", async () => {
  await setupDom();
  const { createElement } = await import("react");
  const { flushSync } = await import("react-dom");
  const { createRoot } = await import("react-dom/client");
  const { MarkdownContent } = await import("../src/desktop/renderer/src/components/MarkdownContent.js");

  const container = document.getElementById("root")!;
  const root = createRoot(container);
  const props = {
    streaming: true,
    projectId: "project",
    onOpenExternal: () => undefined,
    onPreviewFile: () => undefined
  };
  const render = (content: string): void => {
    flushSync(() => root.render(createElement(MarkdownContent, { ...props, content })));
  };

  const base = "结果如下：\n\n| 文件 | 状态 |\n| --- | --- |\n";
  render(`${base}| a.ts | 完成 |`);
  const wrapper = document.querySelector(".markdown-table");
  const table = wrapper?.querySelector("table");
  const firstCell = wrapper?.querySelector("td");
  assert.ok(wrapper && table && firstCell);
  (wrapper as HTMLElement).scrollLeft = 72;

  render(`${base}| a.ts | 完成 |\n| b.ts | 完成 |`);
  const withParagraph = `${base}| a.ts | 完成 |\n| b.ts | 完成 |\n\n[链接](https://example.com)`;
  render(withParagraph);
  const anchor = document.querySelector("a");
  assert.ok(anchor);
  render(`${withParagraph}\n\n完毕。`);

  assert.equal(document.querySelector(".markdown-table"), wrapper);
  assert.equal(wrapper.querySelector("table"), table);
  assert.equal(wrapper.querySelector("td"), firstCell);
  assert.equal(document.querySelector("a"), anchor);
  assert.equal(firstCell.textContent, "a.ts");
  assert.equal(anchor.getAttribute("href"), "https://example.com");
  assert.match(wrapper.textContent ?? "", /b\.ts/u);
  flushSync(() => root.render(createElement(MarkdownContent, { ...props, streaming: false, content: `${withParagraph}\n\n完毕。` })));
  assert.equal(document.querySelector(".markdown-table"), wrapper, "流结束不重建已完成的表格");
  assert.equal((wrapper as HTMLElement).scrollLeft, 72, "保留用户在表格中的横向位置");
  flushSync(() => root.unmount());
});
