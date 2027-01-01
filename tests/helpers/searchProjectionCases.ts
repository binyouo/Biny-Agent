import { hasLooseTime, randomContextState } from "./contextStateCases.js";
import type { Random } from "./globCases.js";

const pick = <T>(random: Random, values: readonly T[]): T => values[random(values.length)]!;
const chance = (random: Random, oneIn: number) => random(oneIn) === 0;
const nested = (levels: number) => `${"[".repeat(levels)}${"]".repeat(levels)}`;
const loneSurrogate = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
/** 一个 JSON 数字记号：整数部分、小数部分、去掉正负号和前导零的指数。 */
const numberToken = /-?(\d+)(?:\.(\d+))?(?:[eE][+-]?0*(\d*))?/y;

/**
 * Go 必须拒绝这一批时的错误码，否则 undefined。规则见 fixtures/go-contract/search-projection/README.txt 第九节。
 * 与 Go 的实现无关，差分测试用它判断 Go 的拒绝是否正当：不该拒绝的批被拒绝也算不一致。
 */
export function expectedGoRefusal(bytes: Buffer): string | undefined {
  let start = 0;
  for (let newline = bytes.indexOf(0x0a); newline !== -1; newline = bytes.indexOf(0x0a, start)) {
    const text = bytes.subarray(start, newline).toString("utf8").trim();
    start = newline + 1;
    if (!text) continue;
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { continue; }
    const reason = lineRefusal(text, parsed);
    if (reason) return reason;
  }
  return undefined;
}

/** 按原文判断的四种原因。text 已经是合法的 JSON；被后面的重复键覆盖掉的内容也算。session.summary 用同一套规则。 */
export function jsonTextRefusal(text: string, maxNesting = 9_996): string | undefined {
  let depth = 0;
  let maxDepth = 0;
  let lone = false;
  let proto = false;
  let notation = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]!;
    if (character === "{" || character === "[") maxDepth = Math.max(maxDepth, depth += 1);
    else if (character === "}" || character === "]") depth -= 1;
    else if (character === "-" || (character >= "0" && character <= "9")) {
      // 合法 JSON 里，字符串之外的负号和数字只出现在数字记号里。
      numberToken.lastIndex = index;
      const [, whole, fraction, exponent] = numberToken.exec(text)!;
      if (whole!.length + (fraction?.length ?? 0) > 100 || (exponent?.length ?? 0) > 3) notation = true;
      index = numberToken.lastIndex - 1;
    } else if (character === '"') {
      let end = index + 1;
      while (text[end] !== '"') end += text[end] === "\\" ? 2 : 1;
      const value = JSON.parse(text.slice(index, end + 1)) as string;
      if (loneSurrogate.test(value)) lone = true;
      index = end;
      let next = end + 1;
      while (next < text.length && " \t\r\n".includes(text[next]!)) next += 1;
      // 合法 JSON 里，后面是冒号的字符串一定是键。
      if (text[next] === ":" && value === "__proto__") proto = true;
    }
  }
  if (lone) return "unsupported_lone_surrogate";
  if (maxDepth > maxNesting) return "unsupported_nesting_depth";
  if (proto) return "unsupported_proto_key";
  return notation ? "unsupported_number_notation" : undefined;
}

function lineRefusal(text: string, parsed: unknown): string | undefined {
  const reason = jsonTextRefusal(text);
  if (reason) return reason;
  if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && Object.hasOwn(parsed, "contextState")) {
    const { type } = parsed as { type?: unknown };
    if ((type === "user_message" || type === "assistant_message") && hasLooseTime(parsed.contextState)) return "unsupported_timestamp_format";
  }
  return undefined;
}

/** 键排序后的 JSON 文字。两个结果的文字相同，才算字段、顺序、有无都相同。 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => typeof item === "object" && item !== null && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([left], [right]) => left < right ? -1 : 1)) : item);
}

const words = [
  "login", "Login", "LOGIN", "fix", "a", "x1", "path/to/file.ts", "$HOME", "-flag", "key_name", "3.14", "İstanbul", "İ", "aİb", "\u212Aelvin", "\u212A", "ΟΔΟΣ", "aΣ", "Σ", "ſ", "ı",
  "Straße", "É", "Ａｂｃ", "中", "中文", "空指针异常", "部署回滚", "こんにちは", "カタカナ", "東京タワー", "ｶﾀｶﾅ", "한국어", "𠀀𠮷", "🙂", "👨‍👩‍👧", "𝐀", "2026-01-01", "1,234.56", "100%",
  "user@example.com", "\u3400\u4dbf", "\uf900\ufaff", "\u303f\u3040", "\u30ff\u3100", "\u0307", "e\u0301", "\u0000", "\u007f", "\ufffd", ".", "-", "_", "/", "$", "contextState", "__proto__",
  // 小写映射特殊的字母：大写 ß、埃符号、欧姆符号、首字母大写的 Dž、罗马数字、带圈字母，以及补充平面里有大小写的字母。
  "\u1e9e", "Stra\u1e9ee", "\u212b", "\u212bngstr\u00f6m", "\u2126", "\u01c5", "a\u01c5b", "\u2160", "\u24b6", "\u{10400}\u{10428}", "ab\u{10400}cd", "\u{1e900}\u{1e922}", "\u{118a0}", "\u{16e40}", "\u{10c80}"
];
const separators = [
  " ", " ", " ", " ", "", "\n", "\t", "\r\n", "\r", "\ufeff", "\u0085", "\u00a0", "\u3000", "\u2028", "\u2029", "\u200b", "\u1680", "\u202f", "\u205f", "\u180e", "\u000b", "\u000c", ",", "。", ":",
  "\u2000", "\u2001", "\u2005", "\u200a"
];
const markup = [
  "<think>", "</think>", "<thinking>", "</thinking>", "<thi", "</thin", "<", "</", "<Think>", "<think >", "```", "~~~", "````", "``", "```ts", "~~~~ info", "   ```", "    ```", "\t```",
  "<biny_notification>", "</biny_notification>", "<biny_notif", "<biny_", "notification>", "<Biny_Notification>"
];
const lineBreaks = ["\n", "\n", "\n", "", " ", "\r\n", " \t\r\n", "\u00a0", "\r", "\n\u2003", "\n\u000b", "\n\u000c ", "\n\u2000\u200a"];

export function randomContent(random: Random): string {
  if (chance(random, 12)) return pick(random, ["", " ", "\ufeff", "\u0085", "\n", "\u00a0\u3000", "\u200b", "<think>", "<", "<biny_notification>x"]);
  if (chance(random, 300)) return pick(random, ["x", "ab", "中", "中文", "a中"]).repeat(1 + random(3_000));
  const tagged = chance(random, 3);
  const parts: string[] = [];
  for (let count = 1 + random(chance(random, 20) ? 80 : 10); count > 0; count -= 1) {
    parts.push(tagged && chance(random, 3) ? pick(random, markup) : pick(random, words));
    parts.push(tagged && chance(random, 2) ? pick(random, lineBreaks) : pick(random, separators));
  }
  return parts.join("");
}

/** 多数时候是 JSON.stringify 的写法，有时把码元逐个写成 \uXXXX。 */
export function jsonString(random: Random, value: string): string {
  if (!chance(random, 6)) return JSON.stringify(value);
  let text = "";
  for (let index = 0; index < value.length; index += 1) {
    const hex = value.charCodeAt(index).toString(16).padStart(4, "0");
    text += chance(random, 3) ? `\\u${chance(random, 2) ? hex.toUpperCase() : hex}` : JSON.stringify(value[index]).slice(1, -1);
  }
  return `"${text}"`;
}

const positive = ["1", "1.0", "1e0", "100e-2", "0.9999999999999999999", "9007199254740991", "9007199254740991.4", "5", "0.5E1"];
const notPositive = ["0", "-1", "1.5", "9007199254740992", "9007199254740991.5", "1e400", "1e-400", "-0", '"1"', "null", "true", "1e999", "1E-999"];
const size = [...positive, "0", "-0", "0.0", "1e-400", "0e5", "1e-999", "0E+999", "0.0e-0000999"];
const notSize = ["-1", "1.5", "4.9e-324", "9007199254740992", "1e400", "-1e400", '"1"', "null", "1e999"];
const integers = ["1", "7", "42", "123456789012", "9007199254740991"];
/** 刚好超过安全整数的值：求值稍有偏差，不合格的数就会变成合格的。 */
const tooLarge = ["9007199254740992", "10000000000000000", "90071992547409910"];
/**
 * 贴着双精度舍入分界的整数：[开头的数字, 小数点左移的位数, 后面补 0…01（分界之上）还是 9…9（分界之下）]。
 * 前两个的值是合格的 4503599627370497 或 4503599627370498，其余超过安全整数。
 * 用 Go 1.27.3（server-go 的 go.mod 指定的版本）实测：整数部分写到 801 位以上时，strconv.ParseFloat 在这些写法上
 * 与 JSON.parse 不同，漏行和多行都有；100 位以内完全相同。
 */
const ties: [head: string, scale: number, above: boolean][] = [
  ["45035996273704974", 1, false], ["45035996273704975", 1, true], ["45035996273704980", 0, true], ["45035996273704979", 0, false], ["450359962737049632", 0, true], ["9007199254740993", 0, true]
];

function nearTie(random: Random, within: boolean): string {
  const [head, scale, above] = pick(random, ties);
  const fill = (within ? pick(random, [99, 100, 100]) : pick(random, [801, 801, 802, 803, 900, 990])) - head.length;
  return `${head}${above ? `${zeros(fill - 1)}1` : "9".repeat(fill)}${exponentPart(random, -(fill + scale))}`;
}

/** 指数 100000：Go 1.27.3 实测在这两个写法上与 JSON.parse 不同。前一个在 TypeScript 里是 1，后一个是 1.5。 */
const exponentTraps = [() => `1${zeros(100_000)}e-100000`, () => `0.${zeros(99_999)}15e100000`];
const zeros = (count: number) => "0".repeat(count);
const exponentPart = (random: Random, value: number) => `${pick(random, ["e", "E"])}${value < 0 ? "-" : pick(random, ["", "+"])}${zeros(pick(random, [0, 0, 0, 1, 7, 300]))}${String(Math.abs(value))}`;

/**
 * 与十进制整数 digits 值相同的另一种写法：补零、挪小数点、指数带正负号和前导零。
 * within 为真时留在 Go 接受的范围里（指数之前不超过 100 个数字字符，指数的绝对值不超过 999），并经常贴着边界；
 * 为假时一定超出范围。
 */
export function sameValue(random: Random, digits: string, within: boolean): string {
  const room = 100 - digits.length;
  const pad = within ? pick(random, [0, 1, 2, 17, room - 1, room, room]) : pick(random, [room + 1, room + 1, room + 1, 150, 801 - digits.length, 1_000, 5_000]);
  switch (random(4)) {
    case 0: return `${digits}${zeros(pad)}${exponentPart(random, -pad)}`;
    case 1: return `${digits}.${zeros(Math.max(pad, 1))}`;
    case 2: return pad > 0 ? `0.${zeros(pad - 1)}${digits}${exponentPart(random, pad - 1 + digits.length)}` : digits;
    default: {
      const cut = 1 + random(digits.length);
      const fraction = `${digits.slice(cut)}${zeros(pad)}`;
      return `${digits.slice(0, cut)}${fraction ? `.${fraction}` : ""}${exponentPart(random, digits.length - cut)}`;
    }
  }
}

/** 随机的数字写法，值不一定是整数。within 的含义同上；为假时要么数字字符太多，要么指数太长。 */
function anyNumber(random: Random, within: boolean): string {
  const digitsOf = (count: number) => Array.from({ length: count }, () => String(random(10))).join("");
  const longDigits = !within && chance(random, 2);
  const total = longDigits ? pick(random, [101, 101, 102, 300, 801, 2_000]) : pick(random, [1, 2, 16, 17, 18, 20, 99, 100, 100]);
  const whole = 1 + random(total);
  const exponent = within || longDigits ? pick(random, [0, 1, -1, 5, -whole, 308, -324, 998, 999, 999, -999, -999]) : pick(random, [1_000, -1_000, 1_001, -9_999, 99_999, -99_999, 100_000, -100_000, 1_000_000]);
  const integer = whole === 1 && chance(random, 3) ? "0" : `${String(1 + random(9))}${digitsOf(whole - 1)}`;
  return `${chance(random, 6) ? "-" : ""}${integer}${total > whole ? `.${digitsOf(total - whole)}` : ""}${(within || longDigits) && chance(random, 4) ? "" : exponentPart(random, exponent)}`;
}
const file = '"name":"a","mimeType":"m","path":"p"';

/** 每个字段的合法写法和不合法写法，都是 JSON 原文。 */
function fieldForms(random: Random): Record<string, [valid: string[], invalid: string[]]> {
  const runtime = (seq: string, more = "") => `{"eventId":"e","eventSeq":${seq}${more}}`;
  const imported = (record: string, more = "") => `{"format":"${pick(random, ["claude", "chatgpt", "codex"])}","record":${record}${more}}`;
  // 三分之一的数字不取自固定的表；其中二十分之一超出 Go 接受的范围。
  const whole = () => chance(random, 3) ? sameValue(random, pick(random, integers), !chance(random, 20)) : pick(random, positive);
  const other = (table: string[]) => chance(random, 3) ? anyNumber(random, !chance(random, 20)) : pick(random, table);
  return {
    messageId: [['"m1"', '""', '" id\\n"', '"消息-🙂"'], ["null", "1", "[]"]],
    time: [['"2026-01-01T00:00:00.000Z"', '""', '"not a time"'], ["1", "null"]],
    auditOnly: [["true", "true", "false"], ["1", "null", '"true"']],
    metadata: [['{}', '{"queuedDelivery":"steer"}', '{"queuedDelivery":"queue","x":1}', '{"queuedDelivery":"Steer"}', '{"source":"subagent"}', '{"queuedDelivery":["steer"]}', '{"a":{"queuedDelivery":"steer"}}', '{"queuedDelivery":"x","queuedDelivery":"queue"}'], ["[]", "null", '"m"']],
    parentMessageId: [['"p"', '""'], ["1", "null"]],
    slotId: [['"s"'], ["1", "null"]],
    importSource: [[imported(whole()), imported("2", ',"conversationId":"c","toolCallId":"t","messageId":"m","parentMessageId":"p","x":null')], [imported(other(notPositive)), imported("1", ',"conversationId":""'), imported("1", ',"messageId":null'), '{"format":"other","record":1}', '{"record":1}', "null", "[]"]],
    runtime: [[runtime(whole()), runtime("7", ',"runId":"r","turnId":"t","x":1')], [runtime(other(notPositive)), runtime("1", ',"runId":""'), runtime("1", ',"turnId":null'), '{"eventId":"","eventSeq":1}', '{"eventSeq":1}', "{}", "null", "[]"]],
    attachments: [["[]", `[{${file}}]`, `[{${file},"size":${chance(random, 2) ? whole() : pick(random, size)}},{${file},"x":1}]`], [`[{${file},"size":${other(notSize)}}]`, '[{"name":"a","mimeType":"m"}]', "[null]", "null", "{}"]],
    skills: [["[]", '["a",""]'], ["[1]", "null", '"a"']],
    preparationUsage: [["[]", "[{}]", '[{"n":1},{}]'], ["[[]]", "[null]", "{}", "null"]],
    reasoningContent: [['"thought"', '""'], ["1", "null"]],
    replyToMessageId: [['"r"'], ["1", "null"]],
    retryOfMessageId: [['"o"'], ["1", "null"]],
    reasoningBlocks: [["[]", '[{"text":"t"}]', '[{"text":"","providerOptions":{"a":1},"x":1}]'], ['[{}]', '[{"text":1}]', '[{"text":"t","providerOptions":[]}]', '[{"text":"t","providerOptions":null}]', "[null]", "{}", "null"]],
    usage: [["{}", '{"inputTokens":"1","n":[null]}'], ["[]", "null", "1"]],
    relatedUsage: [["[]", '[{},{"a":1}]'], ["[[]]", '["x"]', "{}", "null"]]
  };
}

const otherEvents = [
  '{"type":"tool_call","tool":"Bash","args":{"command":"echo"},"assistantContent":"not indexed"}', '{"type":"tool_result","tool":"Bash","result":"ok","content":"not indexed"}',
  '{"type":"error","message":"m"}', '{"type":"turn_status","status":"completed","stopReason":"stop","steps":1}', '{"type":"unknown","content":"x"}', '{"content":"no type"}',
  '{"type":null,"content":"x"}', '{"type":"user_message ","content":"x"}', '{"Type":"user_message","content":"x"}', "{}"
];
const otherRoots = ['[{"type":"user_message","content":"x"}]', '"user_message"', "1", "true", "null", "[]", "-0.5e3"];

/** 一个对象的 JSON 原文。entries 可以有重复的键。 */
function writeObject(random: Random, entries: [string, string][]): string {
  const [colon, comma] = chance(random, 10) ? pick(random, [[" : ", " ,\t"], ["\r:\t", ",\r "]] as const) : [":", ","];
  return `{${entries.map(([key, value]) => `${jsonString(random, key)}${colon}${value}`).join(comma)}}`;
}

/** contextState 的 JSON 原文。少数在开头或末尾再写一个键：在开头的会被后面同名的键覆盖，在末尾的覆盖前面的。 */
function contextState(random: Random): string {
  // 一个 contextState 有几十个数字，超出 Go 接受范围的写法要少得多，否则多数批都因为数字被拒绝，走不到校验。
  const whole = () => chance(random, 3) ? sameValue(random, pick(random, integers), !chance(random, 500)) : pick(random, size);
  const badWhole = () => chance(random, 3) ? sameValue(random, pick(random, tooLarge), !chance(random, 20)) : pick(random, notSize);
  const { text } = randomContextState(random, whole, badWhole);
  if (!text.startsWith('{"') || !chance(random, 12)) return text;
  const extra = pick(random, [
    '"lastCompactedAt":"1"', '"lastCompactedAt":1', '"lastCompactedAt":"2026-01-01T00:00:00.000Z"', '"compactedMessages":-1', '"compactedMessages":2', '"budget":{"measuredAt":"1"}', '"usageAnchor":[{"measuredAt":"1"}]',
    '"LastCompactedAt":"1"', '"x":{"__proto__":1}', '"summary":"\\ud800"', '"summary":null,"summary":"last"', '"last\\u0043ompactedAt":"2026-02-29T00:00:00.000Z"'
  ]);
  return chance(random, 2) ? `{${extra},${text.slice(1)}` : `${text.slice(0, -1)},${extra}}`;
}

/** Go 必须拒绝的内容，随机加到任何一种对象上。contextState 加在其他事件上时不该拒绝。 */
function addRefusals(random: Random, entries: [string, string][]): void {
  if (chance(random, 30)) entries.push(["contextState", chance(random, 2) ? contextState(random) : pick(random, ["null", "{}", "1", '{"budget":{}}', '{"lastCompactedAt":"1"}'])]);
  if (chance(random, 60)) entries.push(pick(random, [["__proto__", "1"], ["x", '{"a":[{"__proto__":null}]}'], ["__proto", "1"], ["x", '"__proto__"']] as [string, string][]));
  if (chance(random, 60)) entries.push(pick(random, [["k", '"a\\ud800b"'], ["k\udc00", "1"], ["k", '["\\ude42\\ud83d"]'], ["k", '"C:\\\\ud800"'], ["k", '"\\ud83d\\ude42"']] as [string, string][]));
  if (chance(random, 400)) entries.push(["deep", nested(9_994 + random(4))]);
  if (chance(random, 25)) {
    // 未知键里的数字：三分之一超出范围。写在字符串里的不是数字记号。
    const number = anyNumber(random, !chance(random, 3));
    entries.push(pick(random, [["n", number], ["n", number], ["x", `[1,{"n":[${number}]}]`], ["n", `"${number}"`]] as [string, string][]));
  }
}

function randomMessage(random: Random): string {
  const type = random(2) ? "user_message" : "assistant_message";
  const entries: [string, string][] = [["type", jsonString(random, type)]];
  if (!chance(random, 40)) entries.push(["content", chance(random, 40) ? pick(random, ["1", "null", "[]"]) : jsonString(random, randomContent(random))]);
  const forms = fieldForms(random);
  for (const [key, [valid, invalid]] of Object.entries(forms)) {
    if (!chance(random, key === "messageId" || key === "time" ? 2 : 7)) continue;
    entries.push([key, chance(random, 6) ? pick(random, invalid) : pick(random, valid)]);
  }
  if (chance(random, 30)) {
    // 要判断整数的三个字段上，放一个合格或刚好不合格的值的另一种写法：一半贴着范围的边界，一半超出范围。
    // 超出范围的写法 Go 必须拒绝；不拒绝的实现会在这里漏行或多行。
    const number = chance(random, 40) ? pick(random, exponentTraps)() : chance(random, 2) ? nearTie(random, chance(random, 2)) : sameValue(random, pick(random, chance(random, 2) ? integers : tooLarge), chance(random, 2));
    entries.push(pick(random, [["runtime", `{"eventId":"e","eventSeq":${number}}`], ["importSource", `{"format":"codex","record":${number}}`], ["attachments", `[{${file},"size":${number}}]`]] as [string, string][]));
  }
  if (chance(random, 3)) entries.push(["contextState", contextState(random)]);
  addRefusals(random, entries);
  // 重复的键，同一个键可以重复好几次：后面的值可能合法也可能不合法。
  for (let repeats = chance(random, 8) ? pick(random, [1, 1, 1, 2, 3, 6]) : 0; repeats > 0; repeats -= 1) {
    const [key] = pick(random, entries);
    if (key === "contextState") { entries.push([key, contextState(random)]); continue; }
    const [valid, invalid] = Object.hasOwn(forms, key) ? forms[key]! : [[jsonString(random, type), '"tool_result"', jsonString(random, "second")], ["1"]];
    entries.push([key, chance(random, 3) ? pick(random, invalid) : pick(random, valid)]);
  }
  if (chance(random, 12)) {
    const index = random(entries.length);
    const [key, value] = entries[index]!;
    entries[index] = [key[0]!.toUpperCase() + key.slice(1), value];
  }
  if (chance(random, 10)) entries.push(entries.shift()!);
  return writeObject(random, entries);
}

function randomValidLine(random: Random): string {
  const kind = random(20);
  if (kind < 14) return randomMessage(random);
  if (kind < 15) return pick(random, otherRoots);
  const event = pick(random, otherEvents);
  const entries: [string, string][] = [];
  addRefusals(random, entries);
  return entries.length && event !== "{}" ? `${event.slice(0, -1)},${writeObject(random, entries).slice(1)}` : event;
}

function randomLine(random: Random): string {
  const kind = random(20);
  if (kind < 2) return pick(random, ["", "", " ", "\t", "\r", "\ufeff", "\u00a0\u3000", "\u0085", "\u200b"]);
  let line = randomValidLine(random);
  if (kind < 5) {
    // 损坏的行。
    line = pick(random, [
      () => line.slice(0, random(line.length + 1)), () => `${line},`, () => `${line}{}`, () => `${line} x`, () => line.replace('"', '"\t'), () => `x${line}`,
      () => line.replace("}", ",}"), () => line.replace(":", ":0"), () => `\u0085${line}`, () => `${line}\u200b`, () => line.replaceAll('"', "'"),
      // 记号之间只允许空格、制表符、CR：其他空白出现在这里，这一行就是损坏的。
      () => line.replace(":", ":\u000b"), () => line.replace(":", "\u000c:"), () => line.replace(":", ":\u2000"), () => line.replace(",", ",\u2005"), () => line.replace(",", "\u200a,")
    ])();
  }
  // 行两端的空白会被去掉，包括垂直制表符、换页符和 U+2000 至 U+200A。
  if (chance(random, 8)) {
    const before = pick(random, [" ", "\ufeff", "\u00a0", "\u3000\u2028", "\t ", "\u000b", "\u000c", "\u2000", "\u2003\u200a", "\u000b\u2006\u000c"]);
    line = `${before}${line}${pick(random, [" ", "\ufeff", "\u2029", "", "\u000b", "\u000c", "\u200a", "\u2001\u2009\u000c"])}`;
  }
  return chance(random, 8) ? `${line}\r` : line;
}

const invalidBytes = [[0xff], [0xe2, 0x82], [0xed, 0xa0, 0x80], [0xc0, 0x80], [0xf0, 0x9f], [0xef, 0xbb, 0xbf]];

/** 一行很长的消息，正文约 target 字节。numbered 时每个词都不同，分词结果与正文一样长。 */
function longLine(random: Random, target: number): string {
  const numbered = chance(random, 2);
  const parts: string[] = [];
  for (let bytes = 0, index = 0; bytes < target; index += 1) {
    const part = `${pick(random, words)}${numbered ? String(index) : ""}${pick(random, separators)}`;
    parts.push(part);
    bytes += Buffer.byteLength(part);
  }
  return `{"type":"${random(2) ? "user_message" : "assistant_message"}","content":${JSON.stringify(parts.join(""))},"messageId":"long"}`;
}

const maxBatchBytes = 4 * 1024 * 1024;

/** 第几批带一行很长的消息，以及它正文的字节数。很大的批只有这几个，差分才不会明显变慢。 */
export const longLineBatches: ReadonlyMap<number, number> = new Map([[400, 300 * 1024], [1_200, 1024 * 1024], [2_000, 400 * 1024], [2_800, 3 * 1024 * 1024], [3_600, 600 * 1024]]);

/**
 * 一批随机的会话行。覆盖 README 列出的每一类输入及其组合；同一个 random 状态得到同样的字节。
 * 多数批很小。少数与索引实际交出去的批一样大：128 行以上，或者带一行 longLineBytes 字节的消息，不超过 4 MiB。
 */
export function randomSearchBatch(random: Random, longLineBytes = 0): Buffer {
  const count = chance(random, 250) ? pick(random, [128, 129, 200, 600]) : pick(random, [0, 1, 1, 1, 2, 2, 3, 4, 6, 9, 14, 30]);
  let text = Array.from({ length: count }, () => `${randomLine(random)}\n`).join("");
  if (longLineBytes) text += `${longLine(random, longLineBytes)}\n`;
  // 最后一个换行之后的内容不是完整的行。
  if (chance(random, 6)) text += pick(random, [() => randomValidLine(random), () => randomValidLine(random).slice(0, 5 + random(20)), () => "\r", () => '{"type":"user_message","content":"\\ud800"}'])();
  let bytes = Buffer.from(text, "utf8");
  if (chance(random, 25)) {
    const at = random(bytes.length + 1);
    bytes = Buffer.concat([bytes.subarray(0, at), Buffer.from(pick(random, invalidBytes)), bytes.subarray(at)]);
  }
  // 索引不交出超过 4 MiB 的批。超过时截到上限之内的最后一个换行。
  return bytes.length > maxBatchBytes ? bytes.subarray(0, bytes.lastIndexOf(0x0a, maxBatchBytes - 1) + 1) : bytes;
}
