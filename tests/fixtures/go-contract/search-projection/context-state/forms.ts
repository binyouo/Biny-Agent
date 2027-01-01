// 按 fields.json 为 contextState 的每个字段给出写法，样例和差分测试共用。这里只有输入，结果一律由 TypeScript 实现算出。
import { readFileSync } from "node:fs";

export interface ContextStateField {
  /** fields.json 里的路径，去掉开头的 contextState。根是空字符串。 */
  path: string;
  optional: boolean;
  /** 规则里的第一个词。 */
  type: string;
  /** 类型之后的内容：枚举值，或者用逗号隔开的限制。 */
  rule: string;
}

/** 写法是 JSON 原文，undefined 表示没有这个键。 */
export interface FieldForms { valid: (string | undefined)[]; invalid: (string | undefined)[] }

const manifest = JSON.parse(readFileSync(new URL("./fields.json", import.meta.url), "utf8")) as Record<string, string>;

export const contextStateFields: ContextStateField[] = Object.entries(manifest).map(([key, text]) => {
  const [, optional, type, rule] = /^(optional )?([a-z]+),? ?(.*)$/u.exec(text)!;
  return { path: key.replace(/^contextState\.?/u, ""), optional: optional !== undefined, type: type!, rule: rule! };
});

export const isTimeField = ({ rule }: ContextStateField) => rule.includes("Invalid timestamp");
export const timePaths = contextStateFields.filter(isTimeField).map(({ path }) => path);

export const hash = "0123456789abcdef".repeat(4);
export const strictTimes = [
  "2026-01-01T00:00:00.000Z", "2026-12-31T23:59:59.999Z", "0000-01-01T00:00:00.000Z", "9999-12-31T23:59:59.999Z",
  "2024-02-29T12:30:45.678Z", "2000-02-29T00:00:00.001Z", "0000-02-29T00:00:00.000Z", "2026-02-28T09:08:07.060Z", "2026-04-30T10:20:30.400Z"
];
/** 名字用在样例的文件名里。有的 TypeScript 接受，有的不接受，Go 一律拒绝。 */
export const refusedTimes: Record<string, string> = {
  "hour-24": "2026-01-01T24:00:00.000Z", "hour-25": "2026-01-01T25:00:00.000Z", "minute-60": "2026-01-01T00:60:00.000Z", "second-60": "2026-01-01T00:00:60.000Z",
  "february-29-common-year": "2026-02-29T00:00:00.000Z", "february-29-in-1900": "1900-02-29T00:00:00.000Z", "february-30-leap-year": "2024-02-30T00:00:00.000Z", "april-31": "2026-04-31T00:00:00.000Z",
  "month-00": "2026-00-01T00:00:00.000Z", "month-13": "2026-13-01T00:00:00.000Z", "day-00": "2026-01-00T00:00:00.000Z", "day-32": "2026-01-32T00:00:00.000Z",
  "lowercase-t": "2026-01-01t00:00:00.000Z", "lowercase-z": "2026-01-01T00:00:00.000z", "space-for-t": "2026-01-01 00:00:00.000Z",
  "no-milliseconds": "2026-01-01T00:00:00Z", "milliseconds-1": "2026-01-01T00:00:00.0Z", "milliseconds-2": "2026-01-01T00:00:00.00Z", "milliseconds-4": "2026-01-01T00:00:00.0000Z",
  "comma-milliseconds": "2026-01-01T00:00:00,000Z", "offset-zero": "2026-01-01T00:00:00.000+00:00", "offset": "2026-01-01T08:00:00.000+08:00", "no-zone": "2026-01-01T00:00:00.000",
  "expanded-year": "+002026-01-01T00:00:00.000Z", "negative-year": "-000001-01-01T00:00:00.000Z", "date-only": "2026-01-01", "digits-only": "1", "epoch-digits": "1767225600000",
  "leading-space": " 2026-01-01T00:00:00.000Z", "trailing-space": "2026-01-01T00:00:00.000Z ", "trailing-newline": "2026-01-01T00:00:00.000Z\n",
  "fullwidth-digits": "２０２６-01-01T00:00:00.000Z", "fullwidth-last-digit": "2026-01-01T00:00:00.00０Z", "arabic-digits": "٢٠٢٦-01-01T00:00:00.000Z", "empty": "", "not-a-time": "not a time"
};

/** 最小的合法值。每种类型一个，必填的子字段由 fields.json 补齐。 */
function minimal(field: ContextStateField): string {
  if (isTimeField(field)) return JSON.stringify(strictTimes[0]);
  if (field.rule.includes("a-f0-9")) return JSON.stringify(hash);
  switch (field.type) {
    case "object": return write(field.path, new Map());
    case "array": return field.rule ? `[${minimal(fieldAt(`${field.path}[]`))}]` : "[]";
    case "enum": return JSON.stringify(field.rule.split("|")[0]);
    case "literal": return field.rule;
    case "boolean": return "false";
    // retryAfter 不能早于 failedAt，取上界才不影响 failedAt 的各种写法。
    case "number": return field.path === "compactionFailure.retryAfter" ? "9007199254740991" : "0";
    default: return '""';
  }
}

function fieldAt(path: string): ContextStateField {
  const field = contextStateFields.find(candidate => candidate.path === path);
  if (!field) throw new Error(`Unknown contextState field: ${path}`);
  return field;
}

const children = new Map(contextStateFields.map(({ path }) => [path, contextStateFields.filter(field => {
  const rest = path ? field.path.startsWith(`${path}.`) ? field.path.slice(path.length + 1) : "" : field.path;
  return rest !== "" && !/[.[]/u.test(rest);
})]));
const childrenOf = (path: string) => children.get(path)!;

/** 一个对象的 JSON 原文：overrides 里有的键用它的写法，其余必填的键用最小的合法值。 */
function write(path: string, overrides: ReadonlyMap<string, string | undefined>): string {
  const entries: string[] = [];
  for (const child of childrenOf(path)) {
    const value = overrides.has(child.path) ? overrides.get(child.path) : child.optional ? undefined : minimal(child);
    if (value !== undefined) entries.push(`${JSON.stringify(child.path.slice(path ? path.length + 1 : 0))}:${value}`);
  }
  return `{${entries.join(",")}}`;
}

/** contextState 的 JSON 原文，path 处用 value，上层和同层只有必填的键。path 以 [] 结尾时 undefined 表示空数组。 */
export function stateWith(path: string, value: string | undefined): string | undefined {
  if (path === "") return value;
  if (path.endsWith("[]")) return stateWith(path.slice(0, -2), value === undefined ? "[]" : `[${value}]`);
  const parent = path.includes(".") ? path.slice(0, path.lastIndexOf(".")) : "";
  return stateWith(parent, write(parent, new Map([[path, value]])));
}

/** 一个对象字段的 JSON 原文，每个子字段都由 choose 给出。choose 返回 undefined 时没有这个键。 */
export function objectWith(path: string, choose: (child: ContextStateField) => string | undefined): string {
  return write(path, new Map(childrenOf(path).map(child => [child.path, choose(child)])));
}

const tooLarge = ["9007199254740991.5", "9007199254740992", "1e999"];
function numberForms({ rule }: ContextStateField): FieldForms {
  const common = { valid: ["0", "-0", "0.0", "1", "1.0", "1e0", "1e-400", "-1e-400"], invalid: ["-1", "-4.9e-324", "-0.5", "-1e999", "1e999", "1.7976931348623159e308"] };
  if (rule.includes("safeint")) return { valid: [...common.valid, "9007199254740991", "9007199254740991.4", "0.9999999999999999999", "100e-2"], invalid: [...common.invalid, ...tooLarge, "0.5", "1.5", "4.9e-324"] };
  if (rule.includes("<= 1")) return { valid: [...common.valid, "0.5", "4.9e-324", "1.0000000000000001"], invalid: [...common.invalid, "1.0000000000000002", "1.5", "2"] };
  return { valid: [...common.valid, "0.5", "4.9e-324", "9007199254740992", "1.7976931348623157e308"], invalid: common.invalid };
}

/** 一个字段的合法写法和不合法写法。时间位置上不在严格写法里的字符串不在这里，见 refusedTimes。 */
export function formsOf(field: ContextStateField): FieldForms {
  const { path, type, rule, optional } = field;
  const element = path.endsWith("[]");
  const own: Record<string, string> = { string: '"x"', number: "1", literal: "1", boolean: "true", array: "[]", object: "{}" };
  const forms: FieldForms = { valid: [], invalid: ["null", ...['"x"', "1", "true", "[]", "{}"].filter(value => value !== own[type])] };
  // 数组元素没有这个键就是空数组，只有 references 不允许。
  const missing = element ? !fieldAt(path.slice(0, -2)).rule : optional || path === "";
  forms[missing ? "valid" : "invalid"].push(undefined);
  const add = ({ valid, invalid }: FieldForms) => { forms.valid.push(...valid); forms.invalid.push(...invalid); };
  if (isTimeField(field)) add({ valid: strictTimes.map(value => JSON.stringify(value)), invalid: ["1767225600000", '["2026-01-01T00:00:00.000Z"]'] });
  else if (rule.includes("a-f0-9")) {
    const texts = [hash.slice(1), `${hash}0`, hash.toUpperCase(), `${hash.slice(1)}g`, `${hash.slice(1)}A`, `${hash}\n`, ` ${hash.slice(1)}`, `${hash.slice(1)}０`, ""];
    add({ valid: [JSON.stringify(hash), JSON.stringify("f".repeat(64))], invalid: texts.map(value => JSON.stringify(value)) });
  } else if (type === "enum") {
    const values = rule.split("|");
    const wrong = [values[0]!.toUpperCase(), `${values[0]!} `, values[0]!.slice(0, -1), "", rule];
    add({ valid: values.map(value => JSON.stringify(value)), invalid: wrong.map(value => JSON.stringify(value)) });
  } else if (type === "number") add(numberForms(field));
  else if (type === "literal") add({ valid: ["1", "1.0", "0.9999999999999999999"], invalid: ["0", "2", "1.5", '"1"'] });
  else if (type === "boolean") add({ valid: ["true", "false"], invalid: ['"true"', "0"] });
  else if (type === "string") add({ valid: ['""', '"x"', '" 文字\\n"'], invalid: [] });
  else if (type === "array") add({ valid: [minimal(field)], invalid: rule ? ["[]"] : [] });
  else {
    // 对象：{} 是否合法取决于有没有必填的子字段；多出来的键不影响结果。
    const text = minimal(field);
    add({ valid: [text, `${text.slice(0, -1)}${text === "{}" ? "" : ","}"unknown":[null,{"measuredAt":"1"}],"constructor":1}`], invalid: text === "{}" ? [] : ["{}"] });
  }
  return forms;
}

/** 从根开始逐个字段生成。choose 决定每个字段的写法，whole() 是这个字段连同全部子字段的写法。 */
export function buildState(choose: (field: ContextStateField, whole: () => string) => string | undefined): string | undefined {
  const build = (field: ContextStateField): string | undefined => choose(field, () => {
    if (field.type === "object") return objectWith(field.path, build);
    if (field.type === "array") return `[${build(fieldAt(`${field.path}[]`)) ?? ""}]`;
    return formsOf(field).valid.find(value => value !== undefined)!;
  });
  return build(fieldAt(""));
}
