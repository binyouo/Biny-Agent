/**
 * 流式正文末尾未闭合的行内标记：生成中按闭合后的格式显示，不先闪出原始符号；
 * 流结束后按原文解析，模型确实没闭合的标记照原样保留。
 */
import assert from "node:assert/strict";
import { after, before, test } from "node:test";

type Render = (content: string, streaming?: boolean) => HTMLElement;
let render: Render;
let unmount: () => void;

before(async () => {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM("<!doctype html><html><body><div id=\"root\"></div></body></html>", { pretendToBeVisual: true, url: "https://localhost/" });
  const globals = globalThis as unknown as Record<string, unknown>;
  for (const key of ["window", "document", "Event", "CustomEvent", "KeyboardEvent", "MouseEvent", "Node", "Element", "HTMLElement", "SVGElement", "DocumentFragment", "MutationObserver", "getComputedStyle"]) {
    const value = (dom.window as unknown as Record<string, unknown>)[key];
    if (value !== undefined) globals[key] = value;
  }
  Object.defineProperty(globals, "navigator", { configurable: true, value: dom.window.navigator });
  const { createElement } = await import("react");
  const { flushSync } = await import("react-dom");
  const { createRoot } = await import("react-dom/client");
  const { MarkdownContent } = await import("../src/desktop/renderer/src/components/MarkdownContent.js");
  const container = document.getElementById("root")!;
  const root = createRoot(container);
  render = (content, streaming = true) => {
    flushSync(() => root.render(createElement(MarkdownContent, { content, streaming, projectId: "project", onOpenExternal: () => undefined, onPreviewFile: () => undefined })));
    return container.querySelector<HTMLElement>(".markdown-body")!;
  };
  unmount = () => { flushSync(() => root.unmount()); dom.window.close(); };
});

after(() => unmount());

for (const { name, content, selector, text, visible } of [
  { name: "粗体", content: "这是**重点", selector: "strong", text: "重点", visible: "这是重点" },
  { name: "行内代码", content: "运行 `pnpm i", selector: "code", text: "pnpm i", visible: "运行 pnpm i" },
  { name: "删除线", content: "改成 ~~旧值", selector: "del", text: "旧值", visible: "改成 旧值" },
  { name: "列表项内粗体", content: "1. 第一\n2. **关键", selector: "li:last-child strong", text: "关键", visible: "第一关键" }
]) {
  test(`生成中补全末尾未闭合的${name}`, () => {
    const body = render(content);
    assert.equal(body.querySelector(selector)?.textContent, text);
    assert.equal(body.textContent?.replace(/\s+/gu, ""), visible.replace(/\s+/gu, ""));
  });
}

test("生成中的半截链接只显示文字，不生成指向占位地址的链接", () => {
  const body = render("看 [文档](https://exa");
  assert.equal(body.querySelector("a")?.outerHTML, undefined);
  assert.equal(body.textContent, "看 文档");
});

test("生成中的半截图片不显示原始语法，也不请求不完整的地址", () => {
  const body = render("示意图如下：\n\n![架构](https://example.com/ar");
  assert.equal(body.querySelector("img")?.outerHTML, undefined);
  assert.doesNotMatch(body.textContent ?? "", /!\[|\]\(/u);
});

test("只补全最后一块；前面已结束的段落保留原文", () => {
  const body = render("第一段 **没有闭合\n\n第二段 **进行中");
  const [first, second] = body.querySelectorAll("p");
  assert.equal(first?.textContent, "第一段 **没有闭合");
  assert.equal(second?.querySelector("strong")?.textContent, "进行中");
});

test("未闭合的代码围栏内容不被改写", () => {
  const body = render("```ts\nconst a = `x **b");
  assert.equal(body.querySelector("code")?.textContent?.trimEnd(), "const a = `x **b");
});

test("真实闭合符号到达时沿用同一个格式节点，流结束后按原文显示未闭合标记", () => {
  const strong = render("开始 **重").querySelector("strong");
  assert.ok(strong);
  assert.ok(render("开始 **重点**").querySelector("strong") === strong, "闭合前后不重建格式节点");

  const finished = render("模型停在 **这里", false);
  assert.equal(finished.querySelector("strong")?.outerHTML, undefined);
  assert.equal(finished.textContent, "模型停在 **这里");
});
