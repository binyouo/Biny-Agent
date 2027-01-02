import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { groupTests } from "./run-go-tests.mjs";

test("every Go test lands in exactly one group", () => {
  for (const [total, count] of [[1, 1], [7, 4], [281, 16], [3, 8]]) {
    const tests = Array.from({ length: total }, (_, index) => `Test${index}`);
    const groups = groupTests(tests, count);
    assert.equal(groups.length, Math.min(count, total));
    assert.ok(groups.every(group => group.length));
    assert.deepEqual(groups.flat().sort(), [...tests].sort());
  }
});

test("missing packages and invalid job counts or shards are rejected", () => {
  for (const args of [[], ["--jobs=0", "."], ["--jobs=x", "."], ["--shard=3/2", "."], ["--shard=0/2", "."]]) {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("./run-go-tests.mjs", import.meta.url)), ...args], { encoding: "utf8" });
    assert.notEqual(result.status, 0, args.join(" "));
    assert.match(result.stderr, /Use run-go-tests\.mjs/u);
  }
});
