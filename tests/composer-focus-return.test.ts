/** 排队编辑保存和退出历史消息编辑后的键盘归属；视觉与真实焦点表现由用户人工验收。 */
import assert from "node:assert/strict";
import { test } from "node:test";

async function withDom(run: (dom: import("jsdom").JSDOM, React: typeof import("react")) => Promise<void>): Promise<void> {
  const { JSDOM } = await import("jsdom");
  const dom = new JSDOM("<div id='root'></div>", { url: "https://localhost/", pretendToBeVisual: true });
  Object.defineProperty(dom.window, "matchMedia", { value: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }) });
  Object.defineProperty(dom.window.document, "fonts", { value: { addEventListener() {}, removeEventListener() {} } });
  const React = await import("react");
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element, Node: dom.window.Node, navigator: dom.window.navigator,
    ResizeObserver: class { observe(): void {} unobserve(): void {} disconnect(): void {} },
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window), cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    React, IS_REACT_ACT_ENVIRONMENT: true })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  try {
    await run(dom, React);
  } finally {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    dom.window.close();
  }
}

for (const outcome of ["saved", "rejected"] as const) {
  test(`排队消息按 Enter 保存后焦点回到主输入框：${outcome}`, async () => {
    await withDom(async (dom, React) => {
      const { createRoot } = await import("react-dom/client");
      const { QueuedMessages } = await import("../src/desktop/renderer/src/components/composer/QueuedMessages.js");
      const updates: string[] = [];
      const errors: string[] = [];
      let returned = 0;
      const root = createRoot(document.getElementById("root")!);
      try {
        await React.act(async () => {
          root.render(React.createElement(QueuedMessages, {
            messages: [{ messageId: "a", content: "旧内容", attachmentCount: 0 }], running: true,
            onReturnToDraft: () => { returned += 1; }, onError: (message: string) => { errors.push(message); },
            onRemove: async () => {}, onMove: async () => {}, onSteer: async () => {}, onSendNow: async () => {},
            onUpdate: async (_id: string, input: string) => {
              updates.push(input);
              if (outcome === "rejected") throw new Error("Queued message is no longer pending.");
            }
          }));
        });
        await React.act(async () => { document.querySelector<HTMLButtonElement>(".biny-queued-message-content")!.click(); });
        const textarea = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="编辑待发送消息"]')!;
        await React.act(async () => {
          Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "新内容");
          textarea.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
        });
        await React.act(async () => {
          textarea.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
        });
        assert.deepEqual(updates, ["新内容"]);
        if (outcome === "saved") {
          assert.equal(returned, 1, "保存后编辑框卸载，焦点必须交回主输入框");
          assert.deepEqual(errors, []);
        } else {
          assert.equal(returned, 0, "保存失败时保留编辑框，不能把焦点移走");
          assert.equal(errors.length, 1);
        }
      } finally {
        await React.act(async () => { root.unmount(); });
      }
    });
  });
}

test("编辑历史消息时 Esc 退出编辑，输入法组词中不触发", async () => {
  await withDom(async (dom, React) => {
    const { createRoot } = await import("react-dom/client");
    const { PromptInput } = await import("../src/desktop/renderer/src/components/composer/PromptInput.js");
    let cancelled = 0;
    const root = createRoot(document.getElementById("root")!);
    const render = (onCancelEdit?: () => void) => React.createElement(PromptInput, {
      value: "编辑中的消息", onChange() {}, onReferenceChange() {}, referenceTokens: [], onSubmit() {}, onFiles() {},
      onCancelEdit, disabled: false, placeholder: "输入消息…", skills: [], inputRef: React.createRef<HTMLTextAreaElement>()
    });
    const press = async (init: KeyboardEventInit): Promise<void> => {
      await React.act(async () => {
        document.querySelector("textarea")!.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, ...init }));
      });
    };
    try {
      await React.act(async () => { root.render(render(() => { cancelled += 1; })); });
      await press({ isComposing: true });
      assert.equal(cancelled, 0, "输入法候选中的 Esc 只取消组词");
      await press({});
      assert.equal(cancelled, 1);
      await React.act(async () => { root.render(render(undefined)); });
      await press({});
      assert.equal(cancelled, 1, "非编辑态的 Esc 不产生动作");
    } finally {
      await React.act(async () => { root.unmount(); });
    }
  });
});
