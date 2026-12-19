/** 主对话里的会话卡片：挂在交代它的那一轮下面，普通会话里没有。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MessageTimeline } from "../src/desktop/renderer/src/components/MessageTimeline.js";
import { ProjectTaskCardsContext, type ProjectTaskCardsValue } from "../src/desktop/renderer/src/components/personal/projectTaskCardsContext.js";
import { buildSessionTimeline } from "../src/desktop/renderer/src/sessionTimeline.js";
import type { SessionEvent } from "../src/session/events.js";

// 和实际落盘的一样：规范消息树（agent_message）加展示用的 assistant_message。
const reply = (messageId: string, parentMessageId: string, slotId: string, text: string): SessionEvent =>
  ({ type: "agent_message", messageId, parentMessageId, slotId, message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } });
const events: SessionEvent[] = [
  { type: "user_message", content: "修一下输入框", messageId: "u1" },
  reply("a1", "u1", "u1", "好，开始弄了"),
  { type: "assistant_message", content: "好，开始弄了", messageId: "a1", replyToMessageId: "u1", slotId: "u1" },
  { type: "user_message", content: "在吗", messageId: "u2", parentMessageId: "a1" },
  reply("a2", "u2", "u2", "在"),
  { type: "assistant_message", content: "在", messageId: "a2", replyToMessageId: "u2", slotId: "u2" },
  reply("n1", "a2", "n1", "修好了"),
  { type: "assistant_message", content: "修好了", messageId: "n1", parentMessageId: "a2", slotId: "n1",
    metadata: { notice: { kind: "task", title: "修复输入框", project: { id: "p1", name: "Biny", sessionId: "s1" } } } }
];

function render(value?: ProjectTaskCardsValue): string {
  const timeline = createElement(MessageTimeline, { projectId: "home", sessionId: "main", turns: buildSessionTimeline(events, []), thinking: false, busy: false, onResolvePermission: () => undefined, onRetry: async () => undefined } as never);
  return renderToStaticMarkup(createElement(ProjectTaskCardsContext, { value }, timeline));
}

test("卡片显示项目、标题和状态，挂在交代它的回复下面", () => {
  const html = render({ onOpenSession: () => undefined, tasks: [
    { id: "pt-1", kind: "dispatch", title: "修复输入框", status: "waiting", asking: true, startedAt: "2026-12-11T01:00:00Z", projectId: "p1", sessionId: "s1", project: { name: "Biny", messageIds: ["u1"] } }
  ] });
  assert.equal(html.split("biny-project-task\"").length - 1, 1);
  const card = html.indexOf("biny-project-task\"");
  assert.ok(card > html.indexOf("好，开始弄了") && card < html.indexOf("在吗"));
  assert.match(html.slice(card), /Biny[\s\S]*修复输入框[\s\S]*等你回答/u);
  assert.match(html, /来自 Biny · 修复输入框/u);
});

test("别的会话里没有卡片", () => {
  assert.doesNotMatch(render(), /biny-project-task/u);
});
