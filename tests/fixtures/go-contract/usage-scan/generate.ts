// 用现有 TypeScript 实现生成 usage-scan 契约样例。在仓库根目录运行：
//   node --import tsx tests/fixtures/go-contract/usage-scan/generate.ts
// 会重写本目录的全部 *.json。样例说明见 README.txt。
import { readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scanUsageContributions } from "../../../../src/session/usageScan.js";

type CaseInput = { text: string } | { base64: string };

const time = "2026-01-01T00:00:00.000Z";
const usage = (inputTokens: number) => ({ operation: "agent", modelAlias: "main", provider: "fixture", model: "fixture-model", inputTokens, pricingKnown: false, time });
const runtime = (eventId: unknown) => ({ runtime: { eventId } });
const assistant = (inputTokens: number, extra: object = {}) => ({ type: "assistant_message", content: "hi", usage: usage(inputTokens), ...extra });
/** 字符串原样写入，用来固定 JSON.stringify 写不出来的数字、键和空白；对象按正常会话文件的写法序列化。 */
const lines = (...items: (string | object)[]): CaseInput => ({ text: items.map(item => `${typeof item === "string" ? item : JSON.stringify(item)}\n`).join("") });

const cases: Record<string, CaseInput> = {
  "empty-input": { text: "" },
  "no-usage-lines": lines({ type: "user_message", content: "hi" }, "", { type: "tool_result", tool: "Bash", result: "ok" }),
  "assistant-usage": lines(assistant(1, runtime("event-1"))),
  "last-line-without-newline": { text: `${JSON.stringify(assistant(1))}\n${JSON.stringify(assistant(2))}` },
  "crlf-and-blank-lines": { text: `\r\n${JSON.stringify(assistant(1))}\r\n\n${JSON.stringify(assistant(2))}\r\n` },
  "field-sources-and-order": lines(
    { type: "assistant_message", relatedUsage: [usage(3), usage(2)], usage: usage(1), ...runtime("assistant") },
    { type: "user_message", relatedUsage: [usage(6)], preparationUsage: [usage(5), usage(4)], ...runtime("user") },
    { type: "tool_result", relatedUsage: [usage(7)], ...runtime("tool") },
    { type: "error", message: "failed", relatedUsage: [usage(8)] }
  ),
  "fields-on-other-event-types": lines(
    { type: "user_message", usage: usage(1) },
    { type: "assistant_message", preparationUsage: [usage(2)] },
    { type: "tool_result", usage: usage(3), preparationUsage: [usage(4)] },
    { usage: usage(5) },
    { type: null, relatedUsage: [usage(6)] },
    { relatedUsage: [usage(7)] }
  ),
  "wrong-usage-types": lines(
    ...[null, [], [usage(1)], "text", 1, true].map(value => ({ type: "assistant_message", usage: value })),
    ...[null, {}, usage(2), "text", 1].map(value => ({ type: "user_message", preparationUsage: value, relatedUsage: value })),
    { type: "user_message", preparationUsage: [], relatedUsage: [] }
  ),
  "mixed-array-entries": lines(
    { type: "user_message", preparationUsage: [null, usage(1), [], "text", 2, {}], relatedUsage: [false, usage(3)] },
    { type: "tool_result", relatedUsage: [null, [], "text"] }
  ),
  "usage-is-not-validated": lines({ type: "assistant_message", usage: {} }, { type: "assistant_message", usage: { inputTokens: "12", time: 5, unknown: { nested: [1, null] } } }),
  "event-id-forms": lines(
    assistant(1), assistant(2, { runtime: null }), assistant(3, { runtime: [{ eventId: "in-array" }] }), assistant(4, { runtime: "event" }),
    assistant(5, { runtime: {} }), assistant(6, runtime(null)), assistant(7, runtime(7)), assistant(8, runtime("")), assistant(9, runtime(" ")), assistant(10, runtime("event-10"))
  ),
  "null-versus-omitted": lines(
    '{"type":"assistant_message","usage":{"model":"m","costUsd":null,"time":null},"runtime":{"eventId":null}}',
    '{"type":"assistant_message","usage":{"model":"m"}}'
  ),
  "duplicate-events-are-kept": lines(assistant(1, runtime("same")), assistant(1, runtime("same")), assistant(2, runtime("same"))),
  "duplicate-json-keys": lines(
    '{"type":"user_message","type":"assistant_message","usage":{"model":"first","inputTokens":1},"usage":{"model":"second","outputTokens":1,"outputTokens":2},"runtime":{"eventId":"first"},"runtime":{}}'
  ),
  "key-order": lines('{"usage":{"time":"2026-01-01T00:00:00.000Z","model":"m","10":"ten","2":"two","alpha":1,"Zeta":2},"type":"assistant_message"}'),
  "key-case": lines(
    '{"type":"assistant_message","Usage":{"model":"wrong case"}}',
    '{"Type":"assistant_message","usage":{"model":"wrong type case"}}',
    '{"type":"assistant_message","usage":{"model":"m","Model":"M"},"Usage":{"model":"wrong case"},"Runtime":{"eventId":"wrong case"}}'
  ),
  "large-numbers": lines('{"type":"assistant_message","usage":{"inputTokens":9007199254740991,"outputTokens":9007199254740993,"totalTokens":123456789012345678901234567890,"cacheReadTokens":1.7976931348623157e308,"cacheWriteTokens":-9223372036854775809}}'),
  "number-notation": lines('{"type":"assistant_message","usage":{"inputTokens":1.0,"outputTokens":1e3,"totalTokens":1E+2,"costUsd":0.1,"reasoningTokens":1e-7,"cacheReadTokens":0.30000000000000004,"cacheMissTokens":1e21}}'),
  "unicode": lines(
    assistant(1, { content: "中文🙂", usage: { ...usage(1), modelAlias: "模型🙂 e\u0301 <&>\u2028\u2029" }, ...runtime("事件-1") }),
    '{"type":"assistant_message","usage":{"modelAlias":"\\u4e2d\\ud83d\\ude42\\/\\u0000"}}'
  ),
  "lone-surrogate": lines('{"type":"assistant_message","usage":{"modelAlias":"a\\ud800b"}}'),
  // 两个 ID 都被替换成 U+FFFD 时会变得相同，调用方去重后少算一次。
  "lone-surrogate-distinct-event-ids": lines(
    '{"type":"assistant_message","usage":{"inputTokens":1},"runtime":{"eventId":"event-\\ud800"}}',
    '{"type":"assistant_message","usage":{"inputTokens":2},"runtime":{"eventId":"event-\\ud801"}}'
  ),
  "lone-surrogate-versus-replacement-character": lines(
    '{"type":"assistant_message","usage":{"inputTokens":1},"runtime":{"eventId":"event-\\ud800"}}',
    '{"type":"assistant_message","usage":{"inputTokens":2},"runtime":{"eventId":"event-\ufffd"}}'
  ),
  // 会话原文是三个反斜杠加 ud800：前两个是转义过的反斜杠，后面仍是单独的代理项。
  "lone-surrogate-after-escaped-backslash": lines('{"type":"assistant_message","usage":{"modelAlias":"C:\\\\\\ud800"}}'),
  // 会话原文是两个反斜杠加 ud800，解析后是普通文字，例如 Windows 路径。
  "escaped-backslash-before-ud800": lines('{"type":"assistant_message","usage":{"modelAlias":"C:\\\\ud800"},"runtime":{"eventId":"C:\\\\ud801"}}'),
  "deeply-nested-other-field": lines(`{"type":"assistant_message","content":${"[".repeat(10_001)}${"]".repeat(10_001)},"usage":{"inputTokens":1}}`),
  // E2 82 是缺最后一个字节的三字节序列，FF 是非法字节。
  "invalid-utf8": { base64: Buffer.concat([Buffer.from('{"type":"assistant_message","usage":{"modelAlias":"a'), Buffer.from([0xe2, 0x82]), Buffer.from("b"), Buffer.from([0xff]), Buffer.from('"}}\n')]).toString("base64") },
  "byte-order-mark": lines(`\ufeff${JSON.stringify(assistant(1))}`, assistant(2)),
  "marker-must-match-bytes": lines(
    '{"type":"assistant_message","usage" :{"model":"space before colon"}}',
    '{"type":"assistant_message","\\u0075sage":{"model":"escaped key"}}',
    '{"type":"assistant_message","usage" :{"model":"line selected by another marker"},"relatedUsage":[]}',
    '{"type":"assistant_message","usage": {"model":"space after colon"}}'
  ),
  "marker-outside-usage-fields": lines(
    { type: "tool_result", result: { usage: usage(1), relatedUsage: [usage(2)] } },
    { type: "user_message", content: 'quoted "usage":{} and "relatedUsage":[]' },
    '[{"type":"assistant_message","usage":{"model":"inside array"}}]'
  ),
  "damaged-lines": lines(
    '{"type":"assistant_message","usage":{"inputTokens":1',
    '{"type":"assistant_message","content":"damaged without a marker',
    '{"type":"assistant_message","usage":{},"relatedUsage":[}',
    `${JSON.stringify(assistant(1))}{}`,
    '{"type":"assistant_message","usage":{"inputTokens":01}}',
    '{"type":"assistant_message","usage":{"inputTokens":NaN}}',
    assistant(2, runtime("valid"))
  )
};

/** Go 不能给出相同结果、必须以错误码拒绝的样例。手写维护，expected 仍是 TypeScript 的结果。 */
const goErrors: Record<string, string> = {
  "lone-surrogate": "unsupported_lone_surrogate",
  "lone-surrogate-distinct-event-ids": "unsupported_lone_surrogate",
  "lone-surrogate-versus-replacement-character": "unsupported_lone_surrogate",
  "lone-surrogate-after-escaped-backslash": "unsupported_lone_surrogate",
  "deeply-nested-other-field": "unsupported_nesting_depth"
};
for (const name of Object.keys(goErrors)) if (!Object.hasOwn(cases, name)) throw new Error(`goErrors names an unknown case: ${name}`);

/** JSON 写不出 Infinity 和 -0，写进样例会悄悄变成 null 和 0。 */
function assertRepresentable(name: string, value: unknown): void {
  if (typeof value === "number" && (!Number.isFinite(value) || Object.is(value, -0))) throw new Error(`${name}: JSON cannot represent ${String(value)}`);
  if (value && typeof value === "object") for (const child of Object.values(value)) assertRepresentable(name, child);
}

const directory = path.dirname(fileURLToPath(import.meta.url));
for (const file of readdirSync(directory)) if (file.endsWith(".json")) rmSync(path.join(directory, file));
for (const [name, input] of Object.entries(cases)) {
  const expected = scanUsageContributions("text" in input ? Buffer.from(input.text, "utf8") : Buffer.from(input.base64, "base64"));
  assertRepresentable(name, expected);
  writeFileSync(path.join(directory, `${name}.json`), `${JSON.stringify({ name, input, expected, goError: goErrors[name] }, null, 2)}\n`);
}
console.log(`Wrote ${String(Object.keys(cases).length)} usage-scan cases.`);
