import assert from "node:assert/strict";
import { test } from "node:test";
import { memoryLanguage, nearDuplicates, shouldBackOffSleep, splitCluster, storedMemoriesLanguage } from "../src/agent/context/memorySleepHelpers.js";
import type { MemoryEntry } from "../src/agent/context/memoryTypes.js";

const entry = (id: string, importance: number): MemoryEntry => ({
  id, content: id, durability: "permanent", importance, accessCount: 0, tags: [],
  createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z"
}) as unknown as MemoryEntry;

test("只归档自身近似重复的条目，其余留给模型", () => {
  const cluster = [entry("topic", 0.9), entry("copy", 0.1), entry("original", 0.5), entry("other", 0.2)];
  const { merges, rest } = nearDuplicates(cluster, (left, right) => [left, right].sort().join() === "copy,original");
  assert.deepEqual(merges.map(({ keep, losers }) => [keep.id, losers.map((item) => item.id)]), [["original", ["copy"]]]);
  assert.deepEqual(rest.map((item) => item.id), ["topic", "original", "other"]);
});

test("过大的聚类先连最相似的条目，并在超过上限前停下", () => {
  const groups = splitCluster([
    { leftId: "b", rightId: "c", similarity: 0.8 },
    { leftId: "a", rightId: "b", similarity: 0.99 },
    { leftId: "c", rightId: "d", similarity: 0.97 }
  ], 3);
  assert.deepEqual(groups.map((group) => group.sort()).sort(), [["a", "b"], ["c", "d"]]);
});

test("连续三次失败才退避，换天或中间有其他结果时重新计数", () => {
  const now = new Date(2026, 11, 24, 12);
  const at = (hour: number, status: "failed" | "completed" | "cancelled", day = 24) => ({ status, startedAt: new Date(2026, 11, day, hour).toISOString() });
  assert.equal(shouldBackOffSleep([at(3, "failed"), at(4, "failed"), at(5, "failed")], now), true);
  assert.equal(shouldBackOffSleep([at(3, "failed"), at(4, "failed")], now), false);
  assert.equal(shouldBackOffSleep([at(3, "failed"), at(4, "failed"), at(5, "cancelled"), at(6, "failed")], now), false);
  assert.equal(shouldBackOffSleep([at(23, "failed", 23), at(4, "failed"), at(5, "failed")], now), false);
});

test("识别记忆语言时忽略路径与代码里的拉丁字母", () => {
  assert.equal(memoryLanguage("用户在 ~/Library/Application Support/ChatMemo 里保存聊天记录"), "Chinese");
  assert.equal(memoryLanguage("ユーザーはダークモードが好き"), "Japanese");
  assert.equal(memoryLanguage("사용자는 다크 모드를 좋아한다"), "Korean");
  assert.equal(memoryLanguage("The user likes dark mode"), undefined);
  const stored = (content: string) => ({ content, createdAt: "2026-12-01T00:00:00.000Z" });
  assert.equal(storedMemoriesLanguage([stored("用户喜欢黑咖啡"), stored("用户住在上海浦东"), stored("User likes tea")]), "Chinese");
  assert.equal(storedMemoriesLanguage([stored("用户喜欢黑咖啡"), stored("User likes tea")]), undefined);
});
