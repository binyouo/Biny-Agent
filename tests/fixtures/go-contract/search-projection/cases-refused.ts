// search-projection 样例的输入，第三部分：Go 必须整批拒绝的输入，以及紧挨着它们、必须正常返回的输入。
import { assistant, lines, nested, raw, user, type CaseInput } from "./cases-lines.js";

const u = (extra: string) => `{"type":"user_message","content":"user"${extra ? `,${extra}` : ""}}`;
const a = (extra: string) => `{"type":"assistant_message","content":"assistant"${extra ? `,${extra}` : ""}}`;

const surrogate: Record<string, CaseInput> = {
  "lone-surrogate-in-content": lines(user("before"), raw`{"type":"user_message","content":"a\ud800b"}`),
  "lone-low-surrogate": lines(raw`{"type":"assistant_message","content":"a\udc00b"}`),
  "lone-surrogate-reversed-pair": lines(raw`{"type":"user_message","content":"\ude42\ud83d"}`),
  "lone-surrogate-in-message-id": lines(raw`{"type":"user_message","content":"text","messageId":"m-\ud800"}`),
  "lone-surrogate-in-key": lines(raw`{"type":"user_message","content":"text","k\ud800":1}`),
  "lone-surrogate-in-other-event": lines(raw`{"type":"tool_result","tool":"Bash","result":"\udfff"}`, user("after")),
  "lone-surrogate-in-non-object": lines(raw`"\ud800"`, user("after")),
  "lone-surrogate-after-escaped-backslash": lines(raw`{"type":"user_message","content":"C:\\\ud800"}`),
  // 前三种原因按原文判断：被后面的重复键覆盖掉的值也算。
  "lone-surrogate-in-overwritten-value": lines(raw`{"type":"user_message","content":"user","k":"\ud800","k":1}`)
};

const depth: Record<string, CaseInput> = {
  "nesting-over-go-limit": lines(`{"type":"user_message","content":"depth 9997","metadata":{"a":${nested(9_995)}}}`),
  "nesting-over-go-limit-in-other-event": lines(`{"type":"tool_result","tool":"t","result":${nested(9_996)}}`, user("after")),
  "nesting-over-go-limit-in-non-object": lines(nested(9_997), user("after")),
  "nesting-over-go-limit-in-overwritten-value": lines(`{"type":"user_message","content":"user","k":${nested(9_996)},"k":1}`)
};

const proto: Record<string, CaseInput> = {
  "proto-key-top-level": lines(u('"__proto__":{"auditOnly":true,"metadata":{"queuedDelivery":"steer"}}')),
  "proto-key-in-metadata": lines(u('"auditOnly":true,"metadata":{"__proto__":{"queuedDelivery":"steer"}}')),
  "proto-key-escaped": lines(raw`{"type":"user_message","content":"user","\u005f_proto__":1}`),
  "proto-key-deeply-nested": lines(a('"usage":{"a":[{"b":{"__proto__":null}}]}')),
  "proto-key-in-other-event": lines('{"type":"tool_result","tool":"t","result":{"__proto__":1}}', user("after")),
  "proto-key-in-non-message-object": lines('{"__proto__":{"type":"user_message","content":"x"}}', user("after")),
  "proto-key-in-array-root": lines('[{"__proto__":1}]', user("after")),
  "proto-key-in-overwritten-value": lines(u('"x":{"a":[{"__proto__":null}]},"x":1')),
  "proto-key-in-overwritten-metadata": lines(u('"metadata":{"__proto__":1},"metadata":{}')),
  "proto-key-in-overwritten-value-of-other-event": lines('{"type":"tool_result","tool":"t","result":{"__proto__":1},"result":null}', user("after"))
};

const zeros = (count: number) => "0".repeat(count);
const nines = (count: number) => "9".repeat(count);
const seq = (value: string) => u(`"runtime":{"eventId":"e","eventSeq":${value}}`);
const sized = (value: string) => u(`"attachments":[{"name":"a","mimeType":"b","path":"c","size":${value}}]`);

// 数字写法超出范围：指数的绝对值不小于 1000，或者指数之前的数字字符多于 100 个。只看写法，不看值和位置。
const notation: Record<string, CaseInput> = {
  // 独立审查查出的两个方向：Go 的 strconv.ParseFloat 在这里与 JSON.parse 不同。TypeScript 得 1，产生一行。
  "number-exponent-go-drops-row": lines(`{"type":"user_message","content":"hello world","runtime":{"eventId":"e","eventSeq":1${zeros(100_000)}e-100000}}`),
  // TypeScript 得 1.5，不是整数，不产生行。
  "number-exponent-go-adds-row": lines(`{"type":"user_message","content":"hello world","attachments":[{"name":"a","mimeType":"b","path":"c","size":0.${zeros(99_999)}15e100000}]}`),
  // 整数部分 801 位、指数很小：TypeScript 得 1。Go 1.26.5 的 strconv 实测得 0.1；Go 1.27.3 上两端一致。
  "number-mantissa-go-drops-row": lines(seq(`1${zeros(800)}e-800`)),
  // TypeScript 得 1e16，超过安全整数，不产生行。Go 1.26.5 实测得 1e15；Go 1.27.3 上两端一致。
  "number-mantissa-go-adds-row": lines(sized(`1${zeros(800)}e-784`)),
  // 贴着舍入分界、整数部分 801 位：Go 1.27.3（server-go 的 go.mod 指定的版本）实测在这两个写法上与 JSON.parse 不同。
  // 值略小于 4503599627370497.5，TypeScript 得 4503599627370497，产生一行。
  "number-mantissa-tie-go-drops-row": lines(seq(`45035996273704974${nines(784)}e-785`)),
  // 值略大于 45035996273704980，TypeScript 得 45035996273704984，超过安全整数，不产生行。
  "number-mantissa-tie-go-adds-row": lines(sized(`45035996273704980${zeros(783)}1e-784`)),
  "number-exponent-over-limit": lines(user("before"), seq("1e1000")),
  "number-exponent-negative": lines(sized("1e-1000")),
  "number-exponent-uppercase": lines(seq("1E+1000")),
  "number-exponent-leading-zeros-over-limit": lines(seq("1e-0001000")),
  "number-exponent-on-zero": lines(sized("0e1000")),
  "number-exponent-in-unknown-key": lines(u('"unknown":1e1000')),
  "number-exponent-in-nested-array": lines(a('"usage":{"a":[1,[2,{"b":-2.5E-1000}]]}')),
  "number-exponent-in-other-event": lines('{"type":"tool_result","tool":"t","result":1e1000}', user("after")),
  "number-exponent-in-non-object": lines("-1e1000", user("after")),
  "number-exponent-in-overwritten-value": lines(u('"k":1e1000,"k":1')),
  "number-exponent-in-overwritten-runtime": lines(u('"runtime":{"eventId":"e","eventSeq":1e-1000},"runtime":{"eventId":"e","eventSeq":1}')),
  // 101 个数字字符：整数部分、小数部分、两部分合计、整数部分只有一个 0。
  "number-mantissa-over-limit-integer": lines(u(`"n":1${zeros(100)}`)),
  "number-mantissa-over-limit-fraction": lines(sized(`1.${zeros(100)}`)),
  "number-mantissa-over-limit-split": lines(u(`"n":${nines(50)}.${nines(51)}`)),
  "number-mantissa-over-limit-after-zero": lines(u(`"n":-0.${zeros(99)}1`)),
  // 值是 1，两端求值相同，但写法超出范围，仍然拒绝。
  "number-mantissa-over-limit-with-exponent": lines(seq(`1${zeros(100)}e-100`)),
  "number-mantissa-in-other-event": lines(`{"type":"tool_result","tool":"t","result":[${nines(101)}]}`, user("after")),
  "number-mantissa-in-overwritten-value": lines(u(`"k":[{"n":1${zeros(100)}}],"k":1`))
};

const field: Record<string, CaseInput> = {
  "context-state-on-user-message": lines(user("before"), u('"contextState":{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false},"compactedMessages":0}')),
  "context-state-on-assistant-message": lines(a('"contextState":{"budget":{"maxTokens":1,"usedTokens":0,"omitted":[],"autoCompacted":false},"compactedMessages":0}')),
  "context-state-null": lines(u('"contextState":null')),
  "context-state-invalid": lines(a('"contextState":{}')),
  "context-state-escaped-key": lines(raw`{"type":"user_message","content":"user","context\u0053tate":1}`),
  "context-state-on-invalid-message": lines('{"type":"user_message","contextState":null}'),
  "context-state-on-receipt": lines(u('"auditOnly":true,"metadata":{"queuedDelivery":"steer"},"contextState":null')),
  "context-state-on-empty-message": lines('{"type":"assistant_message","content":"","contextState":null}'),
  "context-state-type-by-last-key": lines('{"type":"tool_result","tool":"t","contextState":1,"type":"user_message","content":"user"}'),
  "context-state-duplicate-key": lines(u('"contextState":1,"contextState":null'))
};

const order: Record<string, CaseInput> = {
  // 同一行里有多种原因时按固定顺序取第一种；不同行时取行号最小的那一行的原因。
  "refusal-order-within-line": lines(raw`{"type":"user_message","content":"\ud800","contextState":null,"n":1e1000,"__proto__":1,"metadata":{"a":` + `${nested(9_995)}}}`),
  "refusal-order-depth-before-proto": lines(`{"type":"user_message","content":"user","contextState":null,"__proto__":1,"metadata":{"a":${nested(9_995)}}}`),
  "refusal-order-proto-before-field": lines(u('"contextState":null,"__proto__":1')),
  "refusal-order-proto-before-number": lines(u('"contextState":null,"n":1e1000,"__proto__":1')),
  "refusal-order-number-before-field": lines(u(`"contextState":null,"n":1${zeros(100)}`)),
  "refusal-order-across-lines": lines(user("valid"), u('"contextState":null'), raw`{"type":"user_message","content":"\ud800"}`, u('"__proto__":1'))
};

/** 必须正常返回的近似输入：损坏的行只是跳过，最后一个换行之后的内容不处理，相似的键名不算。 */
export const acceptedNearRefusals: Record<string, CaseInput> = {
  "lone-surrogate-in-damaged-line": lines(raw`{"type":"user_message","content":"a\ud800b"`, raw`{"type":"user_message","content":"a\ud800b"},`, user("damaged lines are skipped, not refused")),
  "lone-surrogate-in-incomplete-last-line": { text: `${JSON.stringify(user("complete"))}\n` + raw`{"type":"user_message","content":"a\ud800b"}` },
  "surrogate-pairs-are-not-lone": lines(raw`{"type":"user_message","content":"\ud83d\ude42 \uD83D\uDE00 \udbff\udfff","messageId":"\ud800\udc00"}`),
  "nesting-at-go-limit": lines(`{"type":"user_message","content":"depth 9996","metadata":{"a":${nested(9_994)}}}`, `{"type":"tool_result","tool":"t","result":${nested(9_995)}}`, nested(9_996)),
  "nesting-over-go-limit-in-damaged-line": lines(`{"type":"user_message","content":"damaged","metadata":${nested(12_000)}`, `${nested(12_000)}]`, user("damaged lines are skipped, not refused")),
  "brackets-inside-strings-are-not-nesting": lines(user("[".repeat(12_000)), user("{".repeat(12_000), { messageId: "]".repeat(12_000) })),
  "proto-key-in-damaged-line": lines('{"type":"user_message","content":"damaged","__proto__":1', user("damaged lines are skipped, not refused")),
  "proto-key-near-misses": lines(u('"__proto":1,"_proto__":2,"__Proto__":3,"__proto__ ":4,"prototype":5,"constructor":6'), user("__proto__ as a value", { messageId: "__proto__", metadata: { key: "__proto__" } })),
  // 范围的边界：指数的绝对值 999，前导零不算指数的位数。
  "number-exponent-at-limit": lines(
    sized("1e999"), sized("1e-999"), sized("0E+999"), seq("1E-999"), seq("1e+0000001"), seq("10e-0000001"), seq("1e0000000"), seq(`1000e-${zeros(200)}3`),
    u('"n":1e+0000999,"m":-1E-0000999,"k":[1e999,{"x":999e-999}]'), '{"type":"tool_result","tool":"t","result":[1e999,-1E-999]}', "1e999", user("after")
  ),
  // 恰好 100 个数字字符：整数部分、小数部分、两部分合计、整数部分只有一个 0，带不带指数。
  "number-mantissa-at-limit": lines(
    seq(`1${zeros(99)}e-99`), sized(`1.${zeros(99)}`), sized(`0.${zeros(99)}`), sized(`0.${zeros(98)}1`), seq(`${nines(50)}.${nines(50)}e-49`), seq(`9007199254740991.${zeros(84)}`),
    seq(`9007199254740992.${zeros(84)}`), seq(`1${zeros(99)}E-${zeros(200)}99`), u(`"n":-${nines(100)}e999,"m":[${nines(100)}]`), nines(100), user("after")
  ),
  "number-text-in-strings": lines(
    user(`1e1000 and 1E-1000 and 1${zeros(150)}`, { messageId: "1e1000", time: `0.${zeros(150)}` }), u(`"n":"1e1000","1e1000":"key","${nines(101)}":1,"k":["-1${zeros(150)}e-1000"]`),
    raw`{"type":"user_message","content":"quote \" 1e1000","k":"\\","n":"1e1000\\"}`, assistant(`1${zeros(150)}e1000`)
  ),
  "number-exponent-in-damaged-line": lines(`${u('"n":1e1000')},`, `{"type":"user_message","content":"damaged","n":1${zeros(100)}`, '{"type":"user_message","content":"damaged","n":1e1000.5}', user("damaged lines are skipped, not refused")),
  "number-exponent-in-incomplete-last-line": { text: `${JSON.stringify(user("complete"))}\n${u('"n":1e1000')}` },
  "context-state-near-misses": lines(
    u('"ContextState":1,"contextstate":2,"contextState ":3,"metadata":{"contextState":{}}'), '{"type":"tool_result","tool":"t","contextState":1}', '{"type":"tool_call","tool":"t","contextState":{}}',
    '{"contextState":1}', '[{"type":"user_message","content":"x","contextState":1}]', '{"type":"user_message","content":"last type is another event","contextState":1,"type":"tool_result","tool":"t"}',
    assistant("contextState as text", { messageId: "contextState" })
  )
};

const refused: [string, Record<string, CaseInput>][] = [
  ["unsupported_lone_surrogate", surrogate], ["unsupported_nesting_depth", depth], ["unsupported_proto_key", proto], ["unsupported_number_notation", notation],
  ["unsupported_message_field", field]
];

export const refusedCases: Record<string, CaseInput> = { ...Object.assign({}, ...refused.map(([, cases]) => cases)) as Record<string, CaseInput>, ...order };

/** Go 必须以这些错误码拒绝的样例。手写维护，expected 仍是 TypeScript 的结果。 */
export const goErrors: Record<string, string> = {
  ...Object.fromEntries(refused.flatMap(([code, cases]) => Object.keys(cases).map(name => [name, code]))),
  "refusal-order-within-line": "unsupported_lone_surrogate",
  "refusal-order-depth-before-proto": "unsupported_nesting_depth",
  "refusal-order-proto-before-field": "unsupported_proto_key",
  "refusal-order-proto-before-number": "unsupported_proto_key",
  "refusal-order-number-before-field": "unsupported_number_notation",
  "refusal-order-across-lines": "unsupported_message_field"
};
