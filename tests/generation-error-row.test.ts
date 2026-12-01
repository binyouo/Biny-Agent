/** 生成错误行：默认收起成一行，箭头或点击文字展开；展开后点文字不收起，便于选中复制。 */
import assert from "node:assert/strict";
import { test } from "node:test";

test("生成错误行可展开收起，展开时点击文字不收起，关闭仍走回调", async (t) => {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM("<!doctype html><div id=\"root\"></div>", { pretendToBeVisual: true });
  const globals = globalThis as unknown as Record<string, unknown>;
  for (const key of ["window", "document", "Node", "Element", "HTMLElement", "MouseEvent"]) globals[key] = (dom.window as unknown as Record<string, unknown>)[key];
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  t.after(() => dom.window.close());

  const React = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { GenerationErrorBanner } = await import("../src/desktop/renderer/src/components/chat/GenerationErrorBanner.js");
  const container = dom.window.document.getElementById("root")!;
  const root = createRoot(container);
  let dismissed = 0;
  await React.act(() => root.render(React.createElement(GenerationErrorBanner, {
    error: "Request failed with status 429\nRate limit reached for requests", model: "test-model", onDismiss: () => { dismissed++; }
  })));
  const row = container.querySelector(".biny-generation-error")!;
  const text = container.querySelector<HTMLElement>(".biny-generation-error-text")!;
  const toggle = container.querySelector<HTMLButtonElement>(".biny-generation-error-toggle")!;
  const click = (element: HTMLElement): Promise<void> => React.act(() => { element.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });

  assert.equal(row.getAttribute("role"), "alert");
  assert.equal(text.textContent, "生成错误 Request failed with status 429\nRate limit reached for requests\n模型 test-model");
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(toggle.getAttribute("aria-controls"), text.id);
  assert.equal(row.classList.contains("is-open"), false);

  await click(toggle);
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.equal(row.classList.contains("is-open"), true);
  await click(text);
  assert.equal(row.classList.contains("is-open"), true, "展开后点文字用于选中，不收起");
  await click(toggle);
  assert.equal(row.classList.contains("is-open"), false);
  await click(text);
  assert.equal(row.classList.contains("is-open"), true, "收起时点文字展开");

  await click(container.querySelector<HTMLButtonElement>('[aria-label="关闭错误提示"]')!);
  assert.equal(dismissed, 1);
  await React.act(() => root.unmount());
});
