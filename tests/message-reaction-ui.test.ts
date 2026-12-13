import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import React, { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { ReactionsContext, useMessageReactions } from "../src/desktop/renderer/src/components/chat/messageReactionsContext.js";
import { buildSessionTimeline } from "../src/desktop/renderer/src/sessionTimeline.js";
import type { SessionEvent } from "../src/session/events.js";
import { applyReaction, reactionLibrary, type MessageReaction } from "../src/session/reactions.js";

const assets = registerHooks({ load(url, context, next) {
  return url.endsWith(".png") ? { format: "module", source: `export default ${JSON.stringify(url)};`, shortCircuit: true } : next(url, context);
} });
const { MessageTimeline } = await import("../src/desktop/renderer/src/components/MessageTimeline.js").finally(() => assets.deregister());
const events: SessionEvent[] = [
  { type: "user_message", messageId: "u1", content: "问题" },
  { type: "assistant_message", messageId: "a1", content: "回答" },
  { type: "message_metadata", messageId: "u1", metadata: { reactions: [{ emoji: "👀", by: "assistant" }] } }
];

function Chat({ sessionId, history, enabled }: { sessionId: string; history: SessionEvent[]; enabled: boolean }) {
  const value = useMessageReactions(enabled, "p", sessionId, history, assert.fail);
  return createElement(ReactionsContext.Provider, { value }, createElement(MessageTimeline, {
    sessionId, projectId: "p", turns: buildSessionTimeline(history, []), thinking: false,
    onPreviewFile: assert.fail, onOpenExternal: assert.fail, onResolvePermission: async () => assert.fail()
  }));
}

test("消息下方的笑脸、回执、选择器和历史分页都绑定到原消息", async t => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const [key, value] of Object.entries({ window: dom.window, document: dom.window.document, Node: dom.window.Node,
    Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, React, IS_REACT_ACT_ENVIRONMENT: true })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const root = createRoot(document.getElementById("root")!);
  t.after(async () => {
    await act(() => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  const calls: unknown[][] = [];
  let publish: (sessionId: string, messageId: string, reactions: MessageReaction[]) => void = assert.fail;
  const responses = new Map<string, MessageReaction[]>([["u1", [{ emoji: "👀", by: "assistant" }]]]);
  const late = Promise.withResolvers<MessageReaction[]>();
  Object.assign(window, { biny: {
    onAgentEvent: (handle: (value: unknown) => void) => {
      publish = (sessionId, messageId, reactions) => handle({ projectId: "p", event: { type: "message.reactions", sessionId, messageId, reactions } });
      return () => {};
    },
    messageReact: async (project: string, session: string, id: string, emoji: string, remove: boolean) => {
      calls.push([project, session, id, emoji, remove]);
      if (emoji === "🔥") return await late.promise;
      const list = applyReaction(responses.get(id) ?? [], { emoji, remove, by: "user" });
      responses.set(id, list);
      return list;
    }
  } });
  const render = async (sessionId: string, history = events, enabled = true) => {
    await act(() => root.render(createElement(Chat, { sessionId, history, enabled })));
  };
  const click = async (selector: string) => {
    const button = document.querySelector<HTMLButtonElement>(selector);
    assert.ok(button, selector);
    await act(async () => { button.click(); });
  };
  const choose = async (emoji: string, pressed = false) => {
    const button = Array.from(document.querySelectorAll<HTMLButtonElement>(".biny-reaction-picker button")).find(item => item.textContent === emoji);
    assert.ok(button, emoji);
    assert.equal(button.getAttribute("aria-pressed"), String(pressed));
    await act(async () => { button.click(); });
  };
  const action = '.assistant-actions-buttons button[aria-haspopup="dialog"]';
  const userAction = '.user-message-actions button[aria-haspopup="dialog"]';
  await render("s");
  assert.equal(document.querySelector(".user-message .biny-reaction")?.textContent, "👀");
  assert.equal(document.querySelector(".desktop-assistant-message .biny-reactions"), null);
  await click(action);
  assert.equal(document.querySelectorAll("body > .biny-reaction-picker button").length, 20);
  await choose("👍");
  assert.deepEqual(calls.at(-1), ["p", "s", "a1", "👍", false]);
  assert.equal(document.activeElement, document.querySelector(action));
  await render("s", [...events]);
  assert.equal(document.querySelector(".is-assistant.biny-reactions")?.textContent, "👍");
  await click(".is-assistant.biny-reactions button");
  assert.deepEqual(calls.at(-1), ["p", "s", "a1", "👍", true]);
  assert.equal(document.querySelector(".desktop-assistant-message .biny-reactions"), null);
  await click(userAction);
  await choose("👀", true);
  assert.deepEqual(calls.at(-1), ["p", "s", "u1", "👀", true]);
  await click(userAction);
  await act(() => { document.activeElement?.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  assert.equal(document.querySelector(".biny-reaction-picker"), null);
  await act(() => publish("s", "u1", reactionLibrary.slice(0, 12).map(({ emoji }) => ({ emoji, by: "assistant" }))));
  await click(userAction);
  assert.equal(document.querySelectorAll(".biny-reaction-picker button:disabled").length, 8);
  await act(() => { window.dispatchEvent(new dom.window.Event("resize")); });
  assert.equal(document.querySelector(".biny-reaction-picker"), null);
  await click(action);
  await choose("🔥");
  await render("next", events.slice(0, 2));
  await act(() => publish("next", "a1", [{ emoji: "🎉", by: "assistant" }]));
  await act(async () => { late.resolve([{ emoji: "🔥", by: "user" }]); });
  assert.equal(document.querySelector(".is-assistant.biny-reactions")?.textContent, "🎉");
  await render("next", events, false);
  assert.equal(document.querySelector(action), null);
  assert.equal(document.querySelector(userAction), null);
});
