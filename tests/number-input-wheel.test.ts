/** 聚焦的数字框随滚轮按 step 增减并限制在 min/max 内；未聚焦或禁用时不拦截滚轮。 */
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

async function fixture(t: TestContext, attributes: { min?: string; max?: string; step?: string; value: string; disabled?: boolean }) {
  const restore: Array<() => void> = [];
  const replace = (key: string, value: unknown): void => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
    restore.push(() => { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else Reflect.deleteProperty(globalThis, key); });
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM('<!doctype html><button id="outside">x</button><div id="root"></div>', { url: "https://biny.test" });
  const { window } = dom;
  for (const [key, value] of Object.entries({ window, document: window.document, navigator: window.navigator, HTMLElement: window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })) replace(key, value);
  const React = await import("react");
  replace("React", React);
  const { createRoot } = await import("react-dom/client");
  const { installNumberInputWheel } = await import("../src/desktop/renderer/src/numberInputWheel.js");
  const uninstall = installNumberInputWheel(window.document);
  const changes: string[] = [];
  function Field(): React.JSX.Element {
    const [value, setValue] = React.useState(attributes.value);
    return React.createElement("input", {
      type: "number", min: attributes.min, max: attributes.max, step: attributes.step, disabled: attributes.disabled, value,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => { changes.push(event.target.value); setValue(event.target.value); }
    });
  }
  const root = createRoot(window.document.getElementById("root")!);
  await React.act(async () => root.render(React.createElement(Field)));
  t.after(async () => {
    uninstall();
    await React.act(() => root.unmount());
    window.close();
    for (const undo of restore.reverse()) undo();
  });
  const input = window.document.querySelector<HTMLInputElement>("input[type=number]")!;
  const wheel = async (deltaY: number): Promise<boolean> => {
    const event = new window.WheelEvent("wheel", { deltaY, bubbles: true, cancelable: true });
    await React.act(async () => { input.dispatchEvent(event); });
    return event.defaultPrevented;
  };
  return { React, window, input, changes, wheel };
}

test("聚焦后向上滚加一个 step、向下滚减一个 step，并触发受控 onChange", async (t) => {
  const h = await fixture(t, { min: "0", max: "10", step: "2", value: "4" });
  h.input.focus();
  assert.equal(await h.wheel(-100), true, "聚焦时拦截滚轮，页面不滚动");
  assert.equal(h.input.value, "6");
  assert.equal(await h.wheel(100), true);
  assert.equal(h.input.value, "4");
  assert.deepEqual(h.changes, ["6", "4"]);
});

test("到达上下限后不再变化，也不触发 onChange", async (t) => {
  const h = await fixture(t, { min: "1", max: "3", value: "3" });
  h.input.focus();
  await h.wheel(-1);
  assert.equal(h.input.value, "3");
  await h.wheel(1); await h.wheel(1); await h.wheel(1);
  assert.equal(h.input.value, "1");
  assert.deepEqual(h.changes, ["2", "1"]);
});

test("小数 step 按 step 精度取整", async (t) => {
  const h = await fixture(t, { step: "0.1", value: "0.2" });
  h.input.focus();
  await h.wheel(-1);
  assert.equal(h.input.value, "0.3");
});

test("未聚焦时不拦截滚轮，失焦后恢复页面滚动", async (t) => {
  const h = await fixture(t, { value: "5" });
  assert.equal(await h.wheel(-1), false);
  h.input.focus();
  await h.wheel(-1);
  h.window.document.getElementById("outside")!.focus();
  assert.equal(await h.wheel(-1), false);
  assert.equal(h.input.value, "6");
  assert.deepEqual(h.changes, ["6"]);
});

test("禁用的数字框不响应滚轮", async (t) => {
  const h = await fixture(t, { value: "5", disabled: true });
  h.input.focus();
  assert.equal(await h.wheel(-1), false);
  assert.equal(h.input.value, "5");
  assert.deepEqual(h.changes, []);
});
