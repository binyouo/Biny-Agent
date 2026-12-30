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

/** text 已经是合法的 JSON。按原文判断，被后面的重复键覆盖掉的内容也算。 */
function lineRefusal(text: string, parsed: unknown): string | undefined {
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
  if (maxDepth > 9_996) return "unsupported_nesting_depth";
  if (proto) return "unsupported_proto_key";
  if (notation) return "unsupported_number_notation";
  if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) && Object.hasOwn(parsed, "contextState")) {
    const { type } = parsed as { type?: unknown };
    if (type === "user_message" || type === "assistant_message") return "unsupported_message_field";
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
  "user@example.com", "\u3400\u4dbf", "\uf900\ufaff", "\u303f\u3040", "\u30ff\u3100", "\u0307", "e\u0301", "\u0000", "\u007f", "\ufffd", ".", "-", "_", "/", "$", "contextState", "__proto__"
];
const separators = [" ", " ", " ", " ", "", "\n", "\t", "\r\n", "\r", "\ufeff", "\u0085", "\u00a0", "\u3000", "\u2028", "\u2029", "\u200b", "\u1680", "\u202f", "\u205f", "\u180e", "\u000b", "\u000c", ",", "。", ":"];
const markup = [
  "<think>", "</think>", "<thinking>", "</thinking>", "<thi", "</thin", "<", "</", "<Think>", "<think >", "```", "~~~", "````", "``", "```ts", "~~~~ info", "   ```", "    ```", "\t```",
  "<biny_notification>", "</biny_notification>", "<biny_notif", "<biny_", "notification>", "<Biny_Notification>"
];
const lineBreaks = ["\n", "\n", "\n", "", " ", "\r\n", " \t\r\n", "\u00a0", "\r"];

function randomContent(random: Random): string {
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
function jsonString(random: Random, value: string): string {
  if (!chance(random, 6)) return JSON.stringify(value);
  let text = "";
  for (let index = 0; index < value.length; index += 1) {
    const hex = value.charCodeAt(index).toString(16).padStart(4, "0");
    text += chance(random, 3) ? `\\u${chance(random, 2) ? hex.toUpperCase() : hex}` : JSON.stringify(value[index]).slice(1, -1);
  }
  return `"${text}"`;
}

const positive = ["1", "1.0", "1e0", "100e-2", "0.9999999999999999999", "9007199254740991", "9007199254740991.4", "5", "0.5E1"];
const notPositive = ["0", "-1", "1.5", "9007199254740992", "9007199254740991.5", "1e400", "1e-400", "-0", '"1"', "null", "true"];
const size = [...positive, "0", "-0", "0.0", "1e-400", "0e5"];
const notSize = ["-1", "1.5", "4.9e-324", "9007199254740992", "1e400", "-1e400", '"1"', "null"];
const file = '"name":"a","mimeType":"m","path":"p"';

/** 每个字段的合法写法和不合法写法，都是 JSON 原文。 */
function fieldForms(random: Random): Record<string, [valid: string[], invalid: string[]]> {
  const runtime = (seq: string, more = "") => `{"eventId":"e","eventSeq":${seq}${more}}`;
  const imported = (record: string, more = "") => `{"format":"${pick(random, ["claude", "chatgpt", "codex"])}","record":${record}${more}}`;
  return {
    messageId: [['"m1"', '""', '" id\\n"', '"消息-🙂"'], ["null", "1", "[]"]],
    time: [['"2026-01-01T00:00:00.000Z"', '""', '"not a time"'], ["1", "null"]],
    auditOnly: [["true", "true", "false"], ["1", "null", '"true"']],
    metadata: [['{}', '{"queuedDelivery":"steer"}', '{"queuedDelivery":"queue","x":1}', '{"queuedDelivery":"Steer"}', '{"source":"subagent"}', '{"queuedDelivery":["steer"]}', '{"a":{"queuedDelivery":"steer"}}', '{"queuedDelivery":"x","queuedDelivery":"queue"}'], ["[]", "null", '"m"']],
    parentMessageId: [['"p"', '""'], ["1", "null"]],
    slotId: [['"s"'], ["1", "null"]],
    importSource: [[imported(pick(random, positive)), imported("2", ',"conversationId":"c","toolCallId":"t","messageId":"m","parentMessageId":"p","x":null')], [imported(pick(random, notPositive)), imported("1", ',"conversationId":""'), imported("1", ',"messageId":null'), '{"format":"other","record":1}', '{"record":1}', "null", "[]"]],
    runtime: [[runtime(pick(random, positive)), runtime("7", ',"runId":"r","turnId":"t","x":1')], [runtime(pick(random, notPositive)), runtime("1", ',"runId":""'), runtime("1", ',"turnId":null'), '{"eventId":"","eventSeq":1}', '{"eventSeq":1}', "{}", "null", "[]"]],
    attachments: [["[]", `[{${file}}]`, `[{${file},"size":${pick(random, size)}},{${file},"x":1}]`], [`[{${file},"size":${pick(random, notSize)}}]`, '[{"name":"a","mimeType":"m"}]', "[null]", "null", "{}"]],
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
  const [colon, comma] = chance(random, 10) ? [" : ", " ,\t"] : [":", ","];
  return `{${entries.map(([key, value]) => `${jsonString(random, key)}${colon}${value}`).join(comma)}}`;
}

/** Go 必须拒绝的内容，随机加到任何一种对象上。contextState 加在其他事件上时不该拒绝。 */
function addRefusals(random: Random, entries: [string, string][]): void {
  if (chance(random, 30)) entries.push(["contextState", pick(random, ["null", "{}", "1", '{"budget":{}}'])]);
  if (chance(random, 60)) entries.push(pick(random, [["__proto__", "1"], ["x", '{"a":[{"__proto__":null}]}'], ["__proto", "1"], ["x", '"__proto__"']] as [string, string][]));
  if (chance(random, 60)) entries.push(pick(random, [["k", '"a\\ud800b"'], ["k\udc00", "1"], ["k", '["\\ude42\\ud83d"]'], ["k", '"C:\\\\ud800"'], ["k", '"\\ud83d\\ude42"']] as [string, string][]));
  if (chance(random, 400)) entries.push(["deep", nested(9_994 + random(4))]);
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
  addRefusals(random, entries);
  if (chance(random, 8)) {
    // 重复的键：后一个值可能合法也可能不合法。
    const [key] = pick(random, entries);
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
      () => line.replace("}", ",}"), () => line.replace(":", ":0"), () => `\u0085${line}`, () => `${line}\u200b`, () => line.replaceAll('"', "'")
    ])();
  }
  if (chance(random, 12)) line = `${pick(random, [" ", "\ufeff", "\u00a0", "\u3000\u2028", "\t "])}${line}${pick(random, [" ", "\ufeff", "\u2029", ""])}`;
  return chance(random, 8) ? `${line}\r` : line;
}

const invalidBytes = [[0xff], [0xe2, 0x82], [0xed, 0xa0, 0x80], [0xc0, 0x80], [0xf0, 0x9f], [0xef, 0xbb, 0xbf]];

/** 一批随机的会话行。覆盖 README 列出的每一类输入及其组合；同一个 random 状态得到同样的字节。 */
export function randomSearchBatch(random: Random): Buffer {
  const count = pick(random, [0, 1, 1, 1, 2, 2, 3, 4, 6, 9, 14, 30]);
  let text = Array.from({ length: count }, () => `${randomLine(random)}\n`).join("");
  // 最后一个换行之后的内容不是完整的行。
  if (chance(random, 6)) text += pick(random, [() => randomValidLine(random), () => randomValidLine(random).slice(0, 5 + random(20)), () => "\r", () => '{"type":"user_message","content":"\\ud800"}'])();
  let bytes = Buffer.from(text, "utf8");
  if (chance(random, 25)) {
    const at = random(bytes.length + 1);
    bytes = Buffer.concat([bytes.subarray(0, at), Buffer.from(pick(random, invalidBytes)), bytes.subarray(at)]);
  }
  return bytes;
}
