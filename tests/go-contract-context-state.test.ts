import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { z } from "zod";
import { goBackendMethodRevisions } from "../src/runtime/goBackend/protocol.js";
import { contextStateSchema } from "../src/session/contextSchema.js";
import { contextStateFields, formsOf, refusedTimes, stateWith, strictTimes, timePaths } from "./fixtures/go-contract/search-projection/context-state/forms.js";
import { hasLooseTime, isStrictTime, randomContextState } from "./helpers/contextStateCases.js";
import { describeSchema } from "./helpers/contextStateSchema.js";
import { seededRandom } from "./helpers/globCases.js";

const manifestText = readFileSync(new URL("./fixtures/go-contract/search-projection/context-state/fields.json", import.meta.url), "utf8");
const accepts = (text: string | undefined) => contextStateSchema.optional().safeParse(text === undefined ? undefined : JSON.parse(text)).success;

// Go 按清单重新实现了这些校验。TypeScript 单方面改动时，Go 会静默漏行或多行，写进索引后关掉开关也还在。
test("contextState 的字段、枚举和限制与契约清单一致", () => {
  assert.deepEqual(describeSchema(contextStateSchema, "contextState"), JSON.parse(manifestText),
    "src/session/contextSchema.ts 与契约清单不同。请同步 server-go/internal/searchproject、context-state/fields.json、README.txt 第十二节和样例，并提高 search.project 的修订号");
});

test("契约清单改动时必须提高 search.project 的修订号", () => {
  /** 每个修订号对应的清单。改清单时加一项，不改已有的项。 */
  const manifests: Record<number, string> = { 2: "b490dd0e1eece0714281791315347d5e0cf1ccbe2c0bffe2addd1248138d9b97" };
  assert.equal(createHash("sha256").update(manifestText).digest("hex"), manifests[goBackendMethodRevisions["search.project"]!],
    "清单变了而修订号没有变：旧的 biny-server 会被当成支持新字段");
});

test("清单的写法能反映 schema 的每一种改动，看不懂的规则会报错", () => {
  const base = { a: z.string(), b: z.enum(["x", "y"]).optional() };
  const described = (schema: z.ZodType) => describeSchema(schema, "s");
  const original = described(z.object(base));
  for (const changed of [
    z.object({ ...base, c: z.string().optional() }), z.object({ a: base.a }), z.object({ ...base, a: base.a.optional() }), z.object({ ...base, b: z.enum(["x", "y", "z"]).optional() }), z.object({ ...base, b: z.enum(["x"]).optional() }),
    z.object({ ...base, a: z.string().regex(/a/u) }), z.object({ ...base, a: z.string().refine(() => true, "rule") }), z.object({ ...base, a: z.array(z.string()) }), z.object(base).refine(() => true, "rule")
  ]) assert.notDeepEqual(described(changed), original);
  for (const [left, right] of [[z.number().max(1), z.number().max(2)], [z.number().min(0), z.number().positive()], [z.number().int(), z.number()], [z.literal(1), z.literal(2)], [z.array(z.string()).min(1), z.array(z.string())]] as const) {
    assert.notDeepEqual(described(left), described(right));
  }
  for (const unknown of [z.strictObject(base), z.object(base).catchall(z.string()), z.string().nullable(), z.union([z.string(), z.number()]), z.string().max(3), z.string().trim(), z.coerce.number().multipleOf(2)]) assert.throws(() => described(unknown), /is not described|unknown keys/u);
});

test("每个字段的写法归类与 TypeScript 的校验一致", () => {
  for (const field of contextStateFields) {
    const { valid, invalid } = formsOf(field);
    assert.ok(valid.length > 0 && invalid.length > 0, field.path);
    for (const value of valid) assert.equal(accepts(stateWith(field.path, value)), true, `${field.path} ${String(value)}`);
    for (const value of invalid) assert.equal(accepts(stateWith(field.path, value)), false, `${field.path} ${String(value)}`);
  }
});

test("严格的时间写法 TypeScript 全部接受；不严格的写法里两种都有，所以 Go 只能拒绝", () => {
  assert.deepEqual([...timePaths].sort(), ["budget.measuredAt", "checkpoint.createdAt", "checkpoint.parentCreatedAt", "lastCompactedAt", "promptEpochCreatedAt", "usageAnchor.measuredAt"]);
  for (const path of timePaths) for (const value of strictTimes) {
    assert.ok(isStrictTime(value) && !hasLooseTime(JSON.parse(stateWith(path, JSON.stringify(value))!)), value);
  }
  const accepted = new Set<boolean>();
  for (const path of timePaths) for (const value of Object.values(refusedTimes)) {
    const state = stateWith(path, JSON.stringify(value));
    assert.ok(!isStrictTime(value) && hasLooseTime(JSON.parse(state!)), value);
    accepted.add(accepts(state));
  }
  assert.equal(accepted.size, 2);
});

test("随机 contextState 只坏在指定的一处，并且覆盖每一个字段", () => {
  const random = seededRandom(20_270_101);
  const broken = new Map<string, number>();
  let sound = 0;
  let lengths = 0;
  for (let index = 0; index < 12_000; index += 1) {
    const state = randomContextState(random, () => "7", () => "1.5");
    const loose = hasLooseTime(JSON.parse(state.text));
    const where = `${String(index)} ${state.broken ?? "valid"} ${state.how ?? ""}`;
    assert.equal(loose, state.how === "loose time", where);
    if (state.how !== "loose time") assert.equal(accepts(state.text), state.broken === undefined, where);
    if (state.broken === undefined) { sound += 1; lengths = Math.max(lengths, state.text.length); }
    else broken.set(`${state.broken}:${state.how!}`, (broken.get(`${state.broken}:${state.how!}`) ?? 0) + 1);
  }
  assert.ok(sound > 6_000 && lengths > 2_000, `${String(sound)} ${String(lengths)}`);
  const expected = [...contextStateFields.map(({ path }) => `${path}:invalid`), ...timePaths.map(path => `${path}:loose time`)];
  assert.deepEqual(expected.filter(name => !broken.has(name)), []);
});
