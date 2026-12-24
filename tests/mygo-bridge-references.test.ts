import assert from "node:assert/strict";
import { test } from "node:test";
import { BridgeSessionView } from "../src/desktop/bridge/sessionView.js";
import type { DesktopSessionDocument } from "../src/desktop/protocol.js";

test("MyGo 引用按助手消息 ID 向前翻页，到达目标后停止", async () => {
  const view = new BridgeSessionView("project", "session", 1, false);
  view.completeLoad({ session: { id: "session" }, events: [], liveEvents: [], earlierCursor: "recent" } as DesktopSessionDocument);
  const cursors: string[] = [];
  await view.revealEarlier("original", async before => {
    cursors.push(before);
    assert.ok(cursors.length <= 2, "读取越过目标页");
    return {
      earlierCursor: before === "recent" ? "target" : "older",
      events: [
        { type: "user_message", messageId: before, content: "请求" },
        { type: "assistant_message", messageId: before === "recent" ? "latest" : "original", content: "回答" }
      ]
    };
  });
  assert.deepEqual(cursors, ["recent", "target"]);
  assert.equal(view.turnsOf()[0]?.assistantMessageId, "original");
  await view.revealEarlier("original", () => { throw Error("重复读取"); });
  await assert.rejects(view.revealEarlier("deleted", async () => ({ events: [] })), /未在当前会话找到原消息/u);
});
