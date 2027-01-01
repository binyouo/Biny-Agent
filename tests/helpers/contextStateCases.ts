import { buildState, contextStateFields, formsOf, isTimeField, refusedTimes, timePaths, type ContextStateField } from "../fixtures/go-contract/search-projection/context-state/forms.js";
import type { Random } from "./globCases.js";

const pick = <T>(random: Random, values: readonly T[]): T => values[random(values.length)]!;
const chance = (random: Random, oneIn: number) => random(oneIn) === 0;
const forms = new Map(contextStateFields.map(field => [field.path, formsOf(field)]));
const looseTimes = Object.values(refusedTimes);
const timeFields = contextStateFields.filter(isTimeField);
const yearZero = Date.UTC(2000, 0, 1) - 730_485 * 86_400_000;

export interface RandomContextState {
  /** JSON 原文。 */
  text: string;
  /** 被破坏的那一个字段的路径。没有时整个值合法。 */
  broken?: string;
  /** 破坏的方式：不合法的写法，或者时间位置上不在严格写法里的字符串。 */
  how?: "invalid" | "loose time";
}

/** 时间写法是否严格，与 README 第九节第 5 条相同。写法不同于 Go：能原样往返的 24 个字符就是严格写法。 */
export function isStrictTime(value: string): boolean {
  const date = new Date(value);
  return value.length === 24 && Number.isFinite(date.getTime()) && date.toISOString() === value;
}

/** contextState 解析后的值里，六个时间位置有没有不严格的字符串。 */
export function hasLooseTime(state: unknown): boolean {
  return timePaths.some(path => {
    let value = state;
    for (const key of path.split(".")) {
      if (typeof value !== "object" || value === null || Array.isArray(value) || !Object.hasOwn(value, key)) return false;
      value = (value as Record<string, unknown>)[key];
    }
    return typeof value === "string" && !isStrictTime(value);
  });
}

/** 0000 至 9999 年之间的任意时刻。 */
const strictTime = (random: Random) => new Date(yearZero + random(3_652_425) * 86_400_000 + random(86_400_000)).toISOString();

/** 固定的写法，或者把一个严格写法改掉、删掉、多写一个字符。改完仍然严格的不算。 */
function looseTime(random: Random): string {
  if (chance(random, 2)) return pick(random, looseTimes);
  for (;;) {
    const time = strictTime(random);
    const at = random(time.length + 1);
    const value = `${time.slice(0, at)}${pick(random, ["", "0", "3", "6", "9", " ", "-", "+", "t", "z", "０"])}${time.slice(at + random(2))}`;
    if (!isStrictTime(value)) return value;
  }
}

function validLeaf(random: Random, field: ContextStateField, whole: () => string): string {
  if (isTimeField(field)) return JSON.stringify(strictTime(random));
  // failedAt 随便取的时候，retryAfter 取上界才一定不早于它。
  if (field.path === "compactionFailure.retryAfter") return "9007199254740991";
  if (field.type === "number" && !field.rule.includes("<= 1") && chance(random, 3)) return whole();
  return pick(random, forms.get(field.path)!.valid.filter(value => value !== undefined));
}

/**
 * 随机的 contextState：先取一个合法的值，每个可省略的字段随机地有或没有；三分之一再破坏恰好一处。
 * whole 给出一个求值后是非负安全整数的数字写法，badWhole 给出一个不是的；两者都可以超出 Go 接受的数字写法。
 */
export function randomContextState(random: Random, whole: () => string, badWhole: () => string): RandomContextState {
  const target = chance(random, 3) ? pick(random, chance(random, 4) ? timeFields : contextStateFields) : undefined;
  const how = target && isTimeField(target) && !chance(random, 3) ? "loose time" : "invalid";
  // 多数值只有几个可省略的字段，少数几乎全有。
  const omit = pick(random, [2, 4, 4, 8]);
  let pending = target;
  const onTheWay = ({ path }: ContextStateField) => pending !== undefined && (path === "" || pending.path.startsWith(`${path}.`) || pending.path.startsWith(`${path}[`));
  const text = buildState((field, build) => {
    if (field === pending) {
      pending = undefined;
      if (how === "loose time") return JSON.stringify(looseTime(random));
      if (field.rule.includes("safeint") && chance(random, 2)) return badWhole();
      // 数组里别的元素还在，少一个元素不是破坏；空数组由数组自己的不合法写法给出。
      return pick(random, forms.get(field.path)!.invalid.filter(value => value !== undefined || !field.path.endsWith("[]")));
    }
    const required = onTheWay(field);
    if (field.optional && !required && random(8) < omit) return undefined;
    if (field.type === "array") {
      const items: string[] = [];
      for (let count = required || field.rule ? 1 + random(3) : random(3); count > 0; count -= 1) items.push(build().slice(1, -1));
      // 被破坏的总是先生成的那一个，换到随机的位置：只看第一个元素的实现也要露出来。
      const at = random(items.length + 1);
      return `[${[...items.slice(at), ...items.slice(0, at)].filter(Boolean).join(",")}]`;
    }
    return field.type === "object" ? build() : validLeaf(random, field, whole);
  });
  return target ? { text: text ?? "null", broken: target.path, how } : { text: text! };
}
