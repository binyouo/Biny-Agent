import assert from "node:assert/strict";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import type { TimelineReasoningStep } from "../src/desktop/renderer/src/sessionTimeline.js";

test("展开活动组直接展示完整思考，无需二次展开", async () => {
  const dom = new JSDOM("<div id='root'></div>", { url: "https://localhost/", pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    navigator: dom.window.navigator,
    HTMLElement: dom.window.HTMLElement,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { ActivitySegment } = await import("../src/desktop/renderer/src/components/chat/ActivitySegment.js");
  const reasoning: TimelineReasoningStep = {
    kind: "reasoning",
    id: "r1",
    content: "先检查入口。\n\n```ts\nconst answer = 42;\n```\n确认配置来源。",
    completed: true,
    durationMs: 2000,
  };
  const container = document.getElementById("root")!;
  const root = createRoot(container);
  const render = (): void => {
    root.render(createElement(ActivitySegment, {
      steps: [reasoning],
      running: false,
      projectId: "p1",
      onPreviewFile: () => undefined,
      onOpenExternal: () => undefined,
    }));
  };
  const clickBy = async (selector: string): Promise<void> => {
    const element = container.querySelector<HTMLElement>(selector);
    assert.ok(element, `missing ${selector}`);
    await act(async () => { element.click(); });
  };
  try {
    await act(async () => render());
    await clickBy(".chat-activity-summary");
    assert.equal(container.querySelector(".chat-think-more"), null);
    assert.equal(container.querySelectorAll(".markdown-code-block").length, 1);
    assert.match(container.textContent ?? "", /确认配置来源。/u);
    await clickBy(".chat-activity-summary");
    assert.doesNotMatch(container.textContent ?? "", /确认配置来源。/u);
  } finally {
    await act(async () => root.unmount());
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    dom.window.close();
  }
});
