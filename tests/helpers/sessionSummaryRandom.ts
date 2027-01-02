import { childrenOf, eventFields, eventTypes, eventWith, formsOf, isTimeRule, minimal, unionValues, type EventField } from "../fixtures/go-contract/session-summary/schema/forms.js";
import { refusedTimes } from "../fixtures/go-contract/search-projection/context-state/forms.js";
import type { Random } from "./globCases.js";
import { jsonString, randomContent, sameValue } from "./searchProjectionCases.js";
import { expectedSummaryRefusal } from "./sessionSummaryRefusal.js";

const pick = <T>(random: Random, values: readonly T[]): T => values[random(values.length)]!;
const chance = (random: Random, oneIn: number) => random(oneIn) === 0;
const fields = new Map(eventFields.map(field => [field.path, field]));
const looseTimes = Object.values(refusedTimes);

/** 每个字段的写法按 TypeScript 是否接受分成两组：其余字段都取最小的合法值时，这一种写法合不合法。首次用到才计算。 */
let sortedForms: Map<string, { valid: string[]; invalid: (string | undefined)[] }> | undefined;
function formsByValidity() {
  return sortedForms ??= new Map(eventFields.filter(({ path }) => path.includes("<") || path.startsWith("event/2.")).map(field => {
    const valid: string[] = [];
    const invalid: (string | undefined)[] = [];
    // 数组元素和 record 的值不能缺省：那只是少了一个元素。
    for (const value of formsOf(field).filter(form => form !== undefined || !/(?:\[\]|\{\}|>)$/u.test(field.path))) {
      const accepted = expectedSummaryRefusal(Buffer.from(`${eventWith(field.path, value)}\n`)) === undefined;
      if (!accepted) invalid.push(value);
      else if (value !== undefined) valid.push(value);
    }
    return [field.path, { valid, invalid }];
  }));
}

/** 一次构造的状态：target 是要破坏的那一个字段，用过就清掉；overrides 是固定写法的字段。 */
interface Build {
  random: Random;
  /** 可省略的字段有多大机会省略，以八分之几计。 */
  omit: number;
  target?: { path: string; value: string | undefined };
  overrides: Map<string, string>;
}

const leadsTo = (build: Build, path: string) => build.target !== undefined && (build.target.path === path || build.target.path.startsWith(path) && ".[<{".includes(build.target.path[path.length]!));

function buildField(build: Build, field: EventField): string | undefined {
  const { random, target } = build;
  const { path, kind, rule } = field;
  if (target?.path === path) {
    build.target = undefined;
    return target.value;
  }
  const fixed = build.overrides.get(path);
  if (fixed !== undefined) return fixed;
  switch (kind) {
    case "object": case "strict object": return buildObject(build, path);
    case "array": {
      const items: string[] = [];
      for (let count = leadsTo(build, `${path}[]`) || rule ? 1 + random(3) : random(3); count > 0; count -= 1) items.push(buildField(build, fields.get(`${path}[]`)!)!);
      // 被破坏的总是先生成的那一个，换到随机的位置。
      const at = random(items.length + 1);
      return `[${[...items.slice(at), ...items.slice(0, at)].join(",")}]`;
    }
    case "record": return leadsTo(build, `${path}{}`) || chance(random, 2) ? `{${jsonString(random, pick(random, ["k", "", "constructor", "1", "键"]))}:${buildField(build, fields.get(`${path}{}`)!)!}}` : "{}";
    case "union": {
      const options = unionValues(field).map(value => `${path}<${value}>`);
      return buildField(build, fields.get(options.find(option => leadsTo(build, option)) ?? pick(random, options))!);
    }
    default: return leaf(build, field);
  }
}

const strictTime = (random: Random) => new Date(Date.UTC(1990, 0, 1) + random(20_000) * 86_400_000 + random(86_400_000)).toISOString();

function leaf({ random }: Build, field: EventField): string {
  const { path, kind, rule } = field;
  if (isTimeRule(field)) return JSON.stringify(strictTime(random));
  if (/^event\/1<\w+>\.time$/u.test(path)) return chance(random, 5) ? jsonString(random, pick(random, ["", "not a time", "1", "2026-01-01", randomContent(random)])) : JSON.stringify(strictTime(random));
  // failedAt 随便取的时候，retryAfter 取上界才一定不早于它。
  if (path.endsWith(".retryAfter")) return minimal(field);
  if (kind === "string" && rule === "" && chance(random, 3)) return jsonString(random, randomContent(random));
  const value = pick(random, formsByValidity().get(path)!.valid);
  // 合格的整数换一种值相同的写法。
  return kind === "number" && /^[1-9]\d*$/u.test(value) && chance(random, 3) ? sameValue(random, value, true) : value;
}

function buildObject(build: Build, path: string): string {
  const { random } = build;
  const fixed = new Map<string, string | undefined>();
  // 两个跨字段的规则。正在破坏里面的字段时，其余的取固定的合法值。
  if (path.endsWith(".change")) {
    const move = leadsTo(build, `${path}.destinationPath`) || !leadsTo(build, `${path}.operation`) && chance(random, 3);
    fixed.set(`${path}.operation`, move ? '"move"' : pick(random, ['"create"', '"update"', '"delete"']));
    fixed.set(`${path}.destinationPath`, move ? '"to"' : undefined);
  }
  if (path.endsWith(".optimization")) {
    const [before, after] = leadsTo(build, path) ? [0, 0] : [random(100_000), random(100_000)];
    for (const [key, value] of [["beforeTokens", before], ["afterTokens", after], ["savedTokens", before - after]] as const) fixed.set(`${path}.${key}`, String(value));
  }
  const entries: string[] = [];
  for (const child of childrenOf(path)) {
    const needed = leadsTo(build, child.path) || build.overrides.has(child.path);
    let value: string | undefined;
    if (fixed.has(child.path) && build.target?.path !== child.path) value = fixed.get(child.path);
    else {
      // contextState 有几十个字段，少放一些，文件才不会全是它。
      if (child.optional && !needed && (random(8) < build.omit || child.path.endsWith(".contextState") && !chance(random, 3))) continue;
      value = buildField(build, child);
    }
    if (value !== undefined) entries.push(`${jsonString(random, child.path.slice(path.length + 1))}:${value}`);
  }
  if (chance(random, 6)) entries.push(entries.shift()!);
  return `{${entries.join(chance(random, 12) ? pick(random, [" , ", ",\t", "\r,"]) : ",")}}`;
}

const continuation = "Continue the same project-level task autonomously.";
/** 用户消息的各种包装，以及差一点才成为包装的写法。 */
function userText(random: Random): string {
  const text = () => randomContent(random);
  switch (random(12)) {
    case 0: return `<skill ${pick(random, ['name="a"', 'x="1" name="技能"', 'name="a" name="b"', 'xname="a"', 'é name="a"', 'name=""', 'name="a\nb"'])}${pick(random, [">", " x>", "", "/>"])}${text()}${pick(random, ["</skill>", "</skill> \n", "", "</skill></skill>"])}${text()}`;
    case 1: return `${pick(random, [text(), "", `${text()} \n`])}\n\nThis is a verifier-driven task.${text()}`;
    case 2: return `${pick(random, [continuation, ` ${continuation}`])}${pick(random, ["\n\nOriginal objective: ", "\n\nOriginal objective:", ""])}${text()}${pick(random, ["\n\nPrevious attempt feedback:", "\nPrevious attempt feedback:", ""])}${text()}`;
    case 3: return "";
    default: return text();
  }
}

const runtimeValid = ['{"eventId":"e","eventSeq":1}', '{"eventId":"e","eventSeq":9007199254740991.4,"runId":"r","turnId":"t","x":null}', '{"eventSeq":1e0,"eventId":"é"}'];
const runtimeInvalid = ["null", "[]", "{}", '{"eventId":"","eventSeq":1}', '{"eventId":"e","eventSeq":0}', '{"eventId":"e","eventSeq":1.5}', '{"eventId":"e","eventSeq":9007199254740992}', '{"eventId":"e","eventSeq":1,"runId":""}', '{"eventId":"e","eventSeq":1,"turnId":null}'];

/** 一行事件。没有 target 时一定合法。 */
function randomEvent(random: Random, type: string, target?: Build["target"]): string {
  const root = `event/1<${type}>`;
  const build: Build = { random, omit: pick(random, [2, 5, 5, 7]), target, overrides: new Map() };
  if (type === "user_message") {
    build.overrides.set(`${root}.content`, jsonString(random, userText(random)));
    if (chance(random, 3)) {
      // 排队回执和差一点的写法。
      build.overrides.set(`${root}.auditOnly`, pick(random, ["true", "true", "true", "false"]));
      build.overrides.set(`${root}.metadata`, `{"queuedDelivery":${pick(random, ['"steer"', '"queue"', '"queue"', '"Queue"', "true", '["steer"]', '"x","queuedDelivery":"queue"'])}}`);
    }
  }
  if (type === "assistant_message") build.overrides.set(`${root}.content`, jsonString(random, chance(random, 5) ? "" : randomContent(random)));
  if (type === "user_message" || type === "assistant_message") if (chance(random, 250)) build.overrides.set(`${root}.content`, JSON.stringify(pick(random, ["ab ", "中", "🙂"]).repeat(20_000 + random(80_000))));
  let text = buildField(build, fields.get(root)!)!;
  const more: string[] = [];
  if (leadsTo(build, "event/2") || chance(random, 6)) {
    const value = buildField(build, fields.get("event/2.importSource")!);
    if (value !== undefined) more.push(`"importSource":${value}`);
  }
  if (chance(random, 4)) more.push(`${chance(random, 5) ? '"runtime":null,' : ""}"runtime":${pick(random, runtimeValid)}`);
  if (chance(random, 6)) more.push(pick(random, ['"extra":[null,{"a":1.5e3}]', '"constructor":{}', '"Type":1', '"n":-0', '"":"\\\\ud800"', `"n":${sameValue(random, "7", true)}`]));
  if (more.length) text = `${text.slice(0, -1)},${more.join(",")}}`;
  // 前面多写一个会被后面覆盖的键。
  return chance(random, 10) ? `{${pick(random, ['"type":"error"', '"type":null', '"ty\\u0070e":1'])},${text.slice(1)}` : text;
}

const breakableFields = (type: string) => [...formsByValidity()].filter(([path, { invalid }]) => invalid.length > 0 && (path.startsWith(`event/1<${type}>.`) || path.startsWith("event/2.")));
const breakable = new Map<string, ReturnType<typeof breakableFields>>();
/** 时间位置：两种消息的 contextState 和检查点自己的两处。 */
const timeFields = eventFields.filter(isTimeRule);
const insert = (line: string, entry: string) => `${line.slice(0, -1)},${entry}}`;
const valid = (random: Random) => randomEvent(random, pick(random, eventTypes));

/** 各种破坏。多数会让 Go 拒绝整份文件，有几种偶尔仍然合法，是否该拒绝由 expectedSummaryRefusal 判断。 */
const breaks: Record<string, (random: Random) => string | Buffer> = {
  field: random => {
    const type = pick(random, eventTypes);
    if (!breakable.has(type)) breakable.set(type, breakableFields(type));
    const [path, { invalid }] = pick(random, breakable.get(type)!);
    return randomEvent(random, type, { path, value: pick(random, invalid) });
  },
  looseTime: random => {
    const { path } = pick(random, timeFields);
    return randomEvent(random, /^event\/1<(\w+)>/u.exec(path)![1]!, { path, value: JSON.stringify(pick(random, looseTimes)) });
  },
  runtime: random => insert(valid(random), `"runtime":${pick(random, runtimeInvalid)}`),
  steps: random => insert(randomEvent(random, "turn_status"), `"steps":${pick(random, ["9007199254740992", "9007199254740991.5", "1e300", "-1", "1.5", "null"])}`),
  crossField: random => pick(random, [
    '{"type":"tool_execution","tool":"Edit","toolCallId":"c","sequence":1,"operationId":"o","state":"succeeded","change":{"operation":"move","path":"a","committed":true,"diff":""}}',
    '{"type":"tool_execution","tool":"Edit","toolCallId":"c","sequence":1,"operationId":"o","state":"succeeded","change":{"operation":"update","destinationPath":"b","path":"a","committed":true,"diff":""}}',
    '{"type":"tool_result","tool":"t","optimization":{"id":"i","kind":"rtk","estimator":"utf8/3","beforeTokens":10,"afterTokens":4,"savedTokens":5,"toolCalls":0}}',
    eventWith("event/1<user_message>.contextState.compactionFailure", `{"inputFingerprint":"${"a".repeat(64)}","kind":"no_savings","failedAt":2,"retryAfter":1}`)
  ]),
  type: random => insert(valid(random), `"type":${pick(random, ['"unknown"', "null", '""', '"User_message"', "1", '"error"'])}`),
  root: random => pick(random, ["[]", "null", "1", '"user_message"', "{}", `[${valid(random)}]`]),
  syntax: random => {
    const line = valid(random);
    return pick(random, [
      () => line.slice(0, random(line.length)), () => `${line},`, () => `${line}{}`, () => `x${line}`, () => line.replace(":", ":0"), () => line.replace("}", ",}"), () => line.replace('"', '"\t'), () => line.replace(":", ":\u00a0"), () => `${line}\u000b`
    ])();
  },
  byteOrderMark: random => `\ufeff${valid(random)}`,
  whitespaceOnly: random => pick(random, ["\r", " ", "\t", " \r", "\u3000"]),
  invalidUtf8: random => {
    const line = Buffer.from(valid(random));
    const at = random(line.length + 1);
    return Buffer.concat([line.subarray(0, at), Buffer.from(pick(random, [[0xff], [0xe2, 0x82], [0xed, 0xa0, 0x80], [0xc0, 0x80], [0xf0, 0x9f]])), line.subarray(at)]);
  },
  loneSurrogate: random => insert(valid(random), pick(random, ['"k":"a\\ud800b"', '"k\\udc00":1', '"k":["\\ude42\\ud83d"]', '"k":"\\ud800","k":1'])),
  protoKey: random => insert(valid(random), pick(random, ['"__proto__":1', '"k":[{"\\u005f_proto__":null}]', '"k":{"__proto__":{}},"k":1'])),
  number: random => insert(valid(random), `"n":${pick(random, [sameValue(random, "7", false), "1e1000", "0e-1000"])}`),
  nesting: random => insert(valid(random), `"deep":${"[".repeat(9_994 + random(4))}`).slice(0, -1).replace(/\[+$/u, open => `${open}${"]".repeat(open.length)}}`)
};
export const breakNames = Object.keys(breaks);

export interface RandomSession {
  bytes: Buffer;
  /** 放进去的破坏，按行的先后。 */
  broken: string[];
}

/** 一份随机的会话文件。同一个 random 状态得到同样的字节。三分之二没有破坏，否则 Go 总在拒绝，比不出结果。 */
export function randomSession(random: Random): RandomSession {
  const lines: (string | Buffer)[] = Array.from({ length: pick(random, [0, 1, 1, 2, 3, 4, 6, 9, 14, 30]) }, () => {
    if (chance(random, 12)) return "";
    const line = randomEvent(random, chance(random, 3) ? pick(random, ["user_message", "assistant_message", "turn_status"]) : pick(random, eventTypes));
    return chance(random, 8) ? `${pick(random, ["", " ", "\t\r"])}${line}${pick(random, ["\r", "\r", " ", "\t\r"])}` : line;
  });
  // 没有用户消息就没有摘要，别的字段都比不出来。
  if (lines.length && !chance(random, 4)) lines.splice(random(lines.length + 1), 0, randomEvent(random, "user_message"));
  const broken: string[] = [];
  if (chance(random, 3)) {
    let at = 0;
    for (let count = pick(random, [1, 1, 1, 2, 3]); count > 0; count -= 1) {
      const name = pick(random, breakNames);
      at += random(lines.length - at + 1);
      lines.splice(at, 0, breaks[name]!(random));
      broken.push(name);
      at += 1;
    }
  }
  const parts = lines.flatMap(line => [Buffer.from(line as string), Buffer.from("\n")]);
  if (chance(random, 25)) {
    broken.push("tail");
    if (parts.length && chance(random, 2)) parts.pop();
    else parts.push(Buffer.from(pick(random, [valid(random), '{"type":"user', "\r", "{}"])));
  }
  return { bytes: Buffer.concat(parts), broken };
}
