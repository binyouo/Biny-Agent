// 按 fields.json 给出会话事件每个字段的写法，样例和差分测试共用。这里只有输入，是否合法一律由 TypeScript 实现判断。
import { readFileSync } from "node:fs";

export interface EventField {
  /** fields.json 里的路径，例如 event/1<tool_call>.reasoningBlocks[].text。 */
  path: string;
  optional: boolean;
  kind: "object" | "strict object" | "array" | "record" | "union" | "intersection" | "unknown" | "string" | "number" | "boolean" | "enum" | "literal";
  /** 类型之后的内容：枚举值、字面值，或者用逗号隔开的限制。 */
  rule: string;
}

const manifest = JSON.parse(readFileSync(new URL("./fields.json", import.meta.url), "utf8")) as Record<string, string>;

export const eventFields: EventField[] = Object.entries(manifest).map(([path, text]) => {
  const [, optional, kind, rule] = /^(optional )?(strict object|[a-z]+)(?:, | )?(.*)$/su.exec(text)!;
  return { path, optional: optional !== undefined, kind: kind as EventField["kind"], rule: rule! };
});
const fields = new Map(eventFields.map(field => [field.path, field]));

export const eventTypes = fields.get("event/1")!.rule.replace(/^by type /u, "").split("|");
export const strictTime = "2026-01-01T00:00:00.000Z";
export const isTimeRule = ({ rule }: EventField) => rule.includes("Invalid timestamp");
const hash = "0123456789abcdef".repeat(4);

const children = new Map(eventFields.map(({ path }) => [path, eventFields.filter(field => field.path.startsWith(`${path}.`) && !/[.[<{]/u.test(field.path.slice(path.length + 1)))]));
/** 一个对象直接的键。 */
export const childrenOf = (path: string) => children.get(path)!;
export const unionValues = ({ rule }: EventField) => rule.replace(/^by \w+ /u, "").split("|");
const keyOf = (path: string) => path.slice(path.lastIndexOf(".") + 1);

/** 最小的合法值。 */
export function minimal(field: EventField): string {
  const { path, kind, rule } = field;
  if (isTimeRule(field)) return JSON.stringify(strictTime);
  switch (kind) {
    case "object": case "strict object": return writeObject(path);
    case "array": return rule ? `[${minimal(fields.get(`${path}[]`)!)}]` : "[]";
    case "record": return "{}";
    case "union": return minimal(fields.get(`${path}<${unionValues(field)[0]!}>`)!);
    case "enum": return JSON.stringify(rule.split("|")[0]);
    case "literal": return rule;
    case "boolean": return "false";
    // retryAfter 不能早于 failedAt，取上界才不影响 failedAt 的各种写法。
    case "number": return path.endsWith("compactionFailure.retryAfter") ? "9007199254740991" : rule.includes("> 0") ? "1" : "0";
    case "string": return rule.includes("a-f0-9") ? JSON.stringify(hash) : rule.includes("length >= 1") ? '"x"' : '""';
    default: return "null";
  }
}

/** 一个对象的 JSON 原文：overrides 里有的键用它的写法（undefined 表示没有这个键），其余必填的键用最小的合法值。 */
export function writeObject(path: string, overrides: ReadonlyMap<string, string | undefined> = new Map()): string {
  const entries: string[] = [];
  for (const child of children.get(path)!) {
    let value = overrides.has(child.path) ? overrides.get(child.path) : child.optional ? undefined : minimal(child);
    // 只有 move 能带、也必须带 destinationPath。
    if (child.path.endsWith(".change.operation") && !overrides.has(child.path) && overrides.get(`${path}.destinationPath`) !== undefined) value = '"move"';
    if (value !== undefined) entries.push(`${JSON.stringify(keyOf(child.path))}:${value}`);
  }
  return `{${entries.join(",")}}`;
}

/** 一行事件的 JSON 原文，path 处用 value，其余只有必填的键。importSource 的字段写在 importSourceOn 这种事件上。 */
export function eventWith(path: string, value: string | undefined, importSourceOn = "turn_status"): string {
  if (path.endsWith("[]")) return eventWith(path.slice(0, -2), value === undefined ? "[]" : `[${value}]`, importSourceOn);
  if (path.endsWith("{}")) return eventWith(path.slice(0, -2), value === undefined ? "{}" : `{"k":${value}}`, importSourceOn);
  if (/^event\/1<\w+>$/u.test(path)) return value!;
  if (path.endsWith(">")) return eventWith(path.slice(0, path.lastIndexOf("<")), value, importSourceOn);
  const parent = path.slice(0, path.lastIndexOf("."));
  if (parent === "event/2") {
    const event = writeObject(`event/1<${importSourceOn}>`);
    return value === undefined ? event : `${event.slice(0, -1)},"importSource":${value}}`;
  }
  return eventWith(parent, writeObject(parent, new Map([[path, value]])), importSourceOn);
}

/** 一个字段的各种写法：缺省、null、类型不对，以及限制两侧的值。不在严格写法里的时间不在这里。 */
export function formsOf(field: EventField): (string | undefined)[] {
  const { kind, rule } = field;
  const own = minimal(field);
  switch (kind) {
    case "unknown": return [undefined, "null", "1", '"x"', "[]", '{"a":null}'];
    case "string": {
      if (isTimeRule(field)) return [undefined, "null", "1767225600000", "{}", own, '"2024-02-29T23:59:59.999Z"', '"0000-01-01T00:00:00.000Z"'];
      if (rule.includes("a-f0-9")) return [undefined, "null", "1", own, JSON.stringify(hash.slice(1)), JSON.stringify(hash.toUpperCase()), JSON.stringify(`${hash}\n`)];
      return [undefined, "null", "1", "[]", '""', '"x"', '" \\n"'];
    }
    case "number": {
      const common = [undefined, "null", '"1"', "true", "0", "-0", "1", "1.0", "-1", "0.5", "1e999"];
      if (rule.includes("safeint")) return [...common, "9007199254740991", "9007199254740991.4", "9007199254740992", "-9007199254740991", "-9007199254740992"];
      return rule.includes("<= 1") ? [...common, "1.0000000000000001", "1.0000000000000002"] : [...common, "9007199254740992", "1.7976931348623157e308", "4.9e-324"];
    }
    case "boolean": return [undefined, "null", '"true"', "1", "true", "false"];
    case "enum": {
      const values = rule.split("|");
      return [undefined, "null", "1", ...values.map(value => JSON.stringify(value)), JSON.stringify(values[0]!.toUpperCase()), JSON.stringify(`${values[0]!} `), '""'];
    }
    case "literal": return [undefined, "null", own, ...own === "true" ? ["false", '"true"', "1"] : own === "1" ? ["1.0", "2", '"1"', "true"] : ['"other"', `${own.slice(0, -1)} "`, "1", `[${own}]`]];
    case "array": return [undefined, "null", "{}", '"x"', "[]", "[null]", own];
    case "record": return [undefined, "null", "[]", '"x"', "{}", '{"a":null,"constructor":1,"1":[{}]}'];
    case "union": return [undefined, "null", "[]", "{}", '"x"', ...unionValues(field).map(value => minimal(fields.get(`${field.path}<${value}>`)!))];
    default: return [undefined, "null", "[]", '"x"', "{}", own, `${own.slice(0, -1)}${own === "{}" ? "" : ","}"unknown":[null],"constructor":1}`];
  }
}

/** 每一种事件的全部字段；importSource 的字段单列。 */
export const fieldsOfType = (type: string) => eventFields.filter(({ path }) => path.startsWith(`event/1<${type}>.`));
export const importSourceFields = eventFields.filter(({ path }) => path.startsWith("event/2."));
