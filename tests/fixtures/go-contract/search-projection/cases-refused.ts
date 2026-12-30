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
  "refusal-order-within-line": lines(raw`{"type":"user_message","content":"\ud800","contextState":null,"__proto__":1,"metadata":{"a":` + `${nested(9_995)}}}`),
  "refusal-order-depth-before-proto": lines(`{"type":"user_message","content":"user","contextState":null,"__proto__":1,"metadata":{"a":${nested(9_995)}}}`),
  "refusal-order-proto-before-field": lines(u('"contextState":null,"__proto__":1')),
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
  "context-state-near-misses": lines(
    u('"ContextState":1,"contextstate":2,"contextState ":3,"metadata":{"contextState":{}}'), '{"type":"tool_result","tool":"t","contextState":1}', '{"type":"tool_call","tool":"t","contextState":{}}',
    '{"contextState":1}', '[{"type":"user_message","content":"x","contextState":1}]', '{"type":"user_message","content":"last type is another event","contextState":1,"type":"tool_result","tool":"t"}',
    assistant("contextState as text", { messageId: "contextState" })
  )
};

const refused: [string, Record<string, CaseInput>][] = [
  ["unsupported_lone_surrogate", surrogate], ["unsupported_nesting_depth", depth], ["unsupported_proto_key", proto], ["unsupported_message_field", field]
];

export const refusedCases: Record<string, CaseInput> = { ...Object.assign({}, ...refused.map(([, cases]) => cases)) as Record<string, CaseInput>, ...order };

/** Go 必须以这些错误码拒绝的样例。手写维护，expected 仍是 TypeScript 的结果。 */
export const goErrors: Record<string, string> = {
  ...Object.fromEntries(refused.flatMap(([code, cases]) => Object.keys(cases).map(name => [name, code]))),
  "refusal-order-within-line": "unsupported_lone_surrogate",
  "refusal-order-depth-before-proto": "unsupported_nesting_depth",
  "refusal-order-proto-before-field": "unsupported_proto_key",
  "refusal-order-across-lines": "unsupported_message_field"
};
