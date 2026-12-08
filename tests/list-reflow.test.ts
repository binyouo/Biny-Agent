/** 列表重排补间的位移规划；实际观感由 Desktop 人工验收。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { planReflow, type ReflowPoint } from "../src/desktop/renderer/src/listReflow.js";

const points = (entries: Array<[string, number, number?]>): Map<string, ReflowPoint> =>
  new Map(entries.map(([key, y, x = 0]) => [key, { x, y }]));

test("删除后留下的行从旧位置补位，未移动的行和已消失的行不产生补间", () => {
  assert.deepEqual(planReflow(points([["a", 0], ["b", 32], ["c", 64]]), points([["a", 0], ["c", 32]]), new Map()), [
    { key: "c", kind: "move", dx: 0, dy: 32 }
  ]);
});

test("置顶入口从原会话行的旧位置移入，其余行让位", () => {
  const before = points([["section:置顶", 0], ["row:x", 200]]);
  const after = points([["section:置顶", 0], ["pin:x", 32], ["row:x", 232]]);
  assert.deepEqual(planReflow(before, after, new Map([["pin:x", "row:x"]])), [
    { key: "pin:x", kind: "fly", dx: 0, dy: 168 },
    { key: "row:x", kind: "move", dx: 0, dy: -32 }
  ]);
});

test("没有来源或来源此前不存在的新元素淡入，亚像素抖动不算位移", () => {
  assert.deepEqual(planReflow(points([["a", 10]]), points([["a", 10.3], ["b", 40], ["c", 72]]), new Map([["c", "missing"]])), [
    { key: "b", kind: "enter" },
    { key: "c", kind: "enter" }
  ]);
});
