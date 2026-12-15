/** 有界并发：结果顺序固定，且任何时刻都不超过给定窗口。 */
import assert from "node:assert/strict";
import test from "node:test";
import { createConcurrencyLimiter, mapConcurrent } from "../src/utils/concurrency.js";

test("mapConcurrent 按输入顺序返回结果", async () => {
  const items = Array.from({ length: 50 }, (_, index) => index);
  const results = await mapConcurrent(items, 4, async (item) => {
    await new Promise((resolve) => setTimeout(resolve, (item * 7) % 5));
    return item * 2;
  });
  assert.deepEqual(results, items.map((item) => item * 2));
});

test("mapConcurrent 不超过并发窗口", async () => {
  let active = 0;
  let peak = 0;
  await mapConcurrent(Array.from({ length: 40 }, (_, index) => index), 3, async () => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setImmediate(resolve));
    active -= 1;
  });
  assert.equal(peak, 3);
});

test("归还槽位直接移交下一个等待者，不会短暂超出上限", async () => {
  const run = createConcurrencyLimiter(2);
  let active = 0;
  let peak = 0;
  const task = async (): Promise<void> => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 1));
    active -= 1;
  };
  await Promise.all(Array.from({ length: 10 }, async () => await run(task)));
  assert.equal(peak, 2);
});

test("空输入与非法窗口", async () => {
  assert.deepEqual(await mapConcurrent([], 4, async () => 1), []);
  await assert.rejects(async () => await mapConcurrent([1], 0, async () => 1), /Concurrency limit/u);
});
