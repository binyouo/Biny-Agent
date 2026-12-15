/** 消息表情：加删规则、上限、Biny 只能删自己的，以及从会话事件读出每条消息当前的表情。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { applyReaction, isReactionEmoji, messageReactionLimit, messageReactions, reactionLibrary } from "../src/session/reactions.js";

test("同一个表情只算一次，满 12 个不能再加", () => {
  let reactions = applyReaction([], { emoji: "👍", by: "user" });
  reactions = applyReaction(reactions, { emoji: "👍", by: "assistant" });
  assert.deepEqual(reactions, [{ emoji: "👍", by: "user" }]);
  const full = reactionLibrary.slice(0, messageReactionLimit).map(item => ({ emoji: item.emoji, by: "user" as const }));
  assert.throws(() => applyReaction(full, { emoji: reactionLibrary[messageReactionLimit]!.emoji, by: "user" }), /at most 12/u);
  // 已经有的表情再加一次不算超出。
  assert.equal(applyReaction(full, { emoji: full[0]!.emoji, by: "assistant" }).length, messageReactionLimit);
});

test("你能删任何一个，Biny 只能删自己加的", () => {
  const reactions = [{ emoji: "👀", by: "assistant" as const }, { emoji: "❤️", by: "user" as const }];
  assert.deepEqual(applyReaction(reactions, { emoji: "👀", by: "user", remove: true }), [{ emoji: "❤️", by: "user" }]);
  assert.deepEqual(applyReaction(reactions, { emoji: "👀", by: "assistant", remove: true }), [{ emoji: "❤️", by: "user" }]);
  assert.throws(() => applyReaction(reactions, { emoji: "❤️", by: "assistant", remove: true }), /its own/u);
  assert.deepEqual(applyReaction(reactions, { emoji: "🎉", by: "user", remove: true }), reactions);
});

test("只收单个表情", () => {
  for (const emoji of reactionLibrary.map(item => item.emoji)) assert.equal(isReactionEmoji(emoji), true, emoji);
  assert.equal(reactionLibrary.length, 20);
  assert.equal(reactionLibrary.filter(item => item.meaning).length, 13);
  for (const value of ["", "a", "👍x", "1", " 👍"]) assert.equal(isReactionEmoji(value), false, value);
  assert.throws(() => applyReaction([], { emoji: "ok", by: "user" }), /single emoji/u);
});

test("每条消息以最后一条表情记录为准，坏数据跳过", () => {
  const map = messageReactions([
    { type: "message_metadata", messageId: "m1", metadata: { reactions: [{ emoji: "👀", by: "assistant" }] } },
    { type: "message_metadata", messageId: "m2", metadata: { pinned: true } },
    { type: "assistant_message", messageId: "m1" },
    { type: "message_metadata", messageId: "m1", metadata: { reactions: [{ emoji: "👍", by: "user" }, { emoji: "nope", by: "user" }, { emoji: "🔥", by: "someone" }, null] } },
    { type: "message_metadata", messageId: "m3", metadata: { reactions: [] } }
  ]);
  assert.deepEqual([...map.entries()], [["m1", [{ emoji: "👍", by: "user" }]], ["m3", []]]);
});

test("拒绝相邻的多个表情和残缺序列，支持组合表情、旗帜和键帽", () => {
  for (const emoji of ["👍👍", "🔥😂", "👍🏽🏻", "👩\u200d", "❤️️", "🔥🏻"]) {
    assert.throws(() => applyReaction([], { emoji, by: "user" }), /single emoji/u, emoji);
  }
  for (const emoji of ["👍🏻", "🧑🏽‍💻", "👨‍👩‍👧‍👦", "🇨🇳", "1️⃣", "❤️"]) {
    assert.deepEqual(applyReaction([], { emoji, by: "user" }), [{ emoji, by: "user" }]);
  }
});

test("重复的表情元数据不挤掉其他回应，也不让助手删除用户的回应", () => {
  const unique = reactionLibrary.slice(0, messageReactionLimit).map(({ emoji }) => ({ emoji, by: "user" as const }));
  const reactions = [{ emoji: unique[0]!.emoji, by: "assistant" }, ...unique];
  const list = messageReactions([{ type: "message_metadata", messageId: "m", metadata: { reactions } }]).get("m")!;
  assert.deepEqual(list, unique);
  assert.throws(() => applyReaction(list, { emoji: unique[0]!.emoji, by: "assistant", remove: true }), /its own/u);
});
