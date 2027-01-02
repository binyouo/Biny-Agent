// search-projection 样例的输入，第二部分：用户和助手消息各字段的校验，以及排队回执。
import { assistant, lines, user, type CaseInput } from "./cases-lines.js";

const u = (extra: string) => `{"type":"user_message","content":"user"${extra ? `,${extra}` : ""}}`;
const a = (extra: string) => `{"type":"assistant_message","content":"assistant"${extra ? `,${extra}` : ""}}`;
const file = '"name":"a.txt","mimeType":"text/plain","path":"attachments/a.txt"';
const attach = (...elements: string[]) => u(`"attachments":[${elements.join(",")}]`);
const sized = (size: string) => attach(`{${file},"size":${size}}`);
const runtime = (fields: string) => u(`"runtime":{${fields}}`);
const seq = (value: string) => runtime(`"eventId":"e","eventSeq":${value}`);
const identity = '"eventId":"event-1","eventSeq":1';
const imported = (fields: string) => u(`"importSource":{${fields}}`);
const source = '"format":"claude","record":1';

export const fieldCases: Record<string, CaseInput> = {
  "missing-and-wrong-fields": lines(
    '{"type":"user_message"}', '{"type":"user_message","content":1}', '{"type":"user_message","content":null}', '{"type":"user_message","content":["x"]}', '{"type":"user_message","content":{"text":"x"}}',
    u('"messageId":null'), u('"messageId":1'), u('"time":1'), u('"time":null'), u('"auditOnly":"true"'), u('"auditOnly":1'), u('"auditOnly":null'), u('"parentMessageId":1'), u('"slotId":null'),
    u('"parentMessageId":"p","slotId":"s","auditOnly":false'),
    '{"type":"assistant_message"}', '{"type":"assistant_message","content":1}', a('"replyToMessageId":1'), a('"retryOfMessageId":null'), a('"reasoningContent":1'), a('"reasoningContent":null'),
    a('"replyToMessageId":"r","retryOfMessageId":"o","reasoningContent":"thought","parentMessageId":"p","slotId":"s","auditOnly":true')
  ),
  // 只属于另一种消息的字段是未知键，不校验。
  "unknown-keys-are-ignored": lines(
    u('"usage":5,"reasoningBlocks":5,"relatedUsage":"x","replyToMessageId":1,"retryOfMessageId":null,"reasoningContent":1,"extra":{"nested":[1,null]}'),
    a('"skills":5,"attachments":5,"preparationUsage":5,"extra":null'), u('"constructor":1,"toString":2,"hasOwnProperty":3,"valueOf":null,"__proto":{"auditOnly":true}'),
    u('"metadata":{"constructor":{},"toString":[],"hasOwnProperty":"x"},"preparationUsage":[{"constructor":1}]'), a('"preparationUsage":[],"constructor":null,"prototype":{"content":1}')
  ),
  "metadata-forms": lines(u('"metadata":{}'), u('"metadata":{"source":"subagent","nested":{"a":[1,2]}}'), u('"metadata":[]'), u('"metadata":null'), u('"metadata":"text"'), u('"metadata":1'), a('"metadata":{"memoryInjectedCount":0}'), a('"metadata":[{}]'), u('"metadata":[],"preparationUsage":[]')),
  "skills-forms": lines(u('"skills":[]'), u('"skills":["a",""]'), u('"skills":[1]'), u('"skills":["a",null]'), u('"skills":"a"'), u('"skills":null'), u('"skills":{}'), u('"skills":[1],"attachments":[]')),
  "attachments-valid": lines(
    attach(), attach(`{${file}}`), attach(`{${file},"size":0}`, `{${file},"size":12,"extra":true}`), attach('{"name":"","mimeType":"","path":""}'), sized("9007199254740991"),
    attach(`{"name":1,"name":"last name wins","mimeType":"m","path":"p"}`)
  ),
  "attachments-invalid": lines(
    u('"attachments":null'), u('"attachments":{}'), u('"attachments":"a"'), attach("null"), attach("[]"), attach('"a"'), attach('{"name":"a","mimeType":"b"}'), attach('{"name":1,"mimeType":"b","path":"c"}'),
    attach('{"name":"a","mimeType":null,"path":"c"}'), attach('{"Name":"a","mimeType":"b","path":"c"}'), sized("-1"), sized("1.5"), sized('"1"'), sized("null"), sized("true"), sized("9007199254740992"),
    attach(`{${file}}`, '{"name":"a"}'), attach(`{"name":"a","name":1,"mimeType":"m","path":"p"}`)
  ),
  "preparation-usage-forms": lines(
    u('"preparationUsage":[]'), u('"preparationUsage":[{}]'), u('"preparationUsage":[{"inputTokens":1,"nested":[null]},{}]'), u('"preparationUsage":[[]]'), u('"preparationUsage":[null]'),
    u('"preparationUsage":[1]'), u('"preparationUsage":["x"]'), u('"preparationUsage":{}'), u('"preparationUsage":null'), u('"preparationUsage":[{},1]')
  ),
  "reasoning-blocks-forms": lines(
    a('"reasoningBlocks":[]'), a('"reasoningBlocks":[{"text":""}]'), a('"reasoningBlocks":[{"text":"t","providerOptions":{}},{"text":"u","providerOptions":{"a":{"b":1}},"extra":1}]'),
    a('"reasoningBlocks":[{}]'), a('"reasoningBlocks":[{"text":1}]'), a('"reasoningBlocks":[{"Text":"t"}]'), a('"reasoningBlocks":[{"text":"t","providerOptions":[]}]'), a('"reasoningBlocks":[{"text":"t","providerOptions":null}]'),
    a('"reasoningBlocks":[{"text":"t","providerOptions":"x"}]'), a('"reasoningBlocks":[null]'), a('"reasoningBlocks":["t"]'), a('"reasoningBlocks":{}'), a('"reasoningBlocks":null'), a('"reasoningBlocks":[{"text":"t"},[]]')
  ),
  "usage-and-related-usage-forms": lines(
    a('"usage":{}'), a('"usage":{"inputTokens":"12","nested":{"a":[1,null]}}'), a('"usage":[]'), a('"usage":null'), a('"usage":1'), a('"usage":"x"'),
    a('"relatedUsage":[]'), a('"relatedUsage":[{},{"a":1}]'), a('"relatedUsage":[[]]'), a('"relatedUsage":[null]'), a('"relatedUsage":["x"]'), a('"relatedUsage":{}'), a('"relatedUsage":null'),
    a('"usage":{},"relatedUsage":[{}],"reasoningBlocks":[{"text":"t"}]'), a('"usage":[],"relatedUsage":[]')
  ),
  "import-source-valid": lines(
    imported(source), imported('"format":"chatgpt","record":2,"conversationId":"c","toolCallId":"t","messageId":"m","parentMessageId":"p"'),
    a('"importSource":{"format":"codex","record":9007199254740991,"extra":true}'), u(`"importSource":{${source}},"attachments":[],"skills":[],"metadata":{}`)
  ),
  "import-source-invalid": lines(
    u('"importSource":null'), u('"importSource":[]'), u('"importSource":"claude"'), imported(""), imported('"format":"claude"'), imported('"record":1'), imported('"format":"other","record":1'),
    imported('"format":"Claude","record":1'), imported('"format":1,"record":1'), imported('"format":"claude","record":0'), imported('"format":"claude","record":-1'), imported('"format":"claude","record":1.5'),
    imported('"format":"claude","record":"1"'), imported('"format":"claude","record":null'), imported('"format":"claude","record":9007199254740992'),
    imported(`${source},"conversationId":""`), imported(`${source},"toolCallId":""`), imported(`${source},"messageId":""`), imported(`${source},"parentMessageId":""`),
    imported(`${source},"conversationId":null`), imported(`${source},"messageId":1`), a(`"importSource":{${source}},"usage":[]`), u(`"importSource":{${source}},"time":1`)
  ),
  "runtime-valid": lines(
    runtime(identity), runtime(`${identity},"runId":"run","turnId":"turn","extra":null`), a('"runtime":{"eventId":" ","eventSeq":9007199254740991}'),
    u(`"preparationUsage":[],"runtime":{${identity}}`), a(`"importSource":{${source}},"runtime":{${identity},"runId":"r"}`)
  ),
  "runtime-invalid": lines(
    u('"runtime":null'), u('"runtime":[]'), u('"runtime":"event"'), u('"runtime":1'), runtime(""), runtime('"eventId":"e"'), runtime('"eventSeq":1'), runtime('"eventId":"","eventSeq":1'),
    runtime('"eventId":1,"eventSeq":1'), runtime('"EventId":"e","eventSeq":1'), seq("0"), seq("-1"), seq("1.5"), seq('"1"'), seq("null"), seq("true"), seq("9007199254740992"),
    runtime(`${identity},"runId":""`), runtime(`${identity},"turnId":""`), runtime(`${identity},"runId":null`), runtime(`${identity},"turnId":1`),
    u('"preparationUsage":[],"runtime":{"eventId":"e","eventSeq":0}'), a(`"importSource":{${source}},"runtime":[]`), a('"runtime":{"eventId":"e","eventSeq":0}')
  ),
  // 其他类型的事件即使 runtime 不合法也只是不产生索引行。
  "runtime-on-other-events": lines('{"type":"tool_result","tool":"t","runtime":[]}', '{"type":"error","message":"m","runtime":{"eventId":"","eventSeq":0}}', user("after")),
  "number-notation": lines(
    sized("1.0"), sized("1e3"), sized("-0"), sized("0.0"), sized("-0.0"), sized("9007199254740991.4"), sized("9007199254740991.5"), sized("1e400"), sized("-1e400"), sized("1e-400"), sized("4.9e-324"),
    sized("100e-2"), sized("0.5E1"), sized("1E+2"), sized("123456789012345678901234567890"), sized("0.30000000000000004"), sized("2.5e-1"), sized("5e-1"), sized("0e5"), sized("1.7976931348623157e308"), sized("1.7976931348623159e308"),
    seq("1.0"), seq("1E0"), seq("0.9999999999999999999"), seq("1.0000000000000000001"), seq("1e400"), seq("-0"), seq("1e-400"), seq("9007199254740991.4"), seq("9007199254740991.5"), seq("0.5"), seq("10e-1"),
    imported('"format":"claude","record":1.0'), imported('"format":"claude","record":1e400'), imported('"format":"claude","record":0.9999999999999999999'), imported('"format":"claude","record":1e-400'),
    u('"unknown":1e400,"other":-1e400,"metadata":{"n":1e999},"preparationUsage":[{"n":-1e999}]')
  ),
  "queued-receipts": lines(
    user("steer receipt", { messageId: "q1", auditOnly: true, metadata: { queuedDelivery: "steer" } }), user("queue receipt", { messageId: "q2", auditOnly: true, metadata: { queuedDelivery: "queue", other: 1 } }),
    user("delivered message", { messageId: "q1" }), user("audit only without metadata", { auditOnly: true }), user("audit only with other delivery", { auditOnly: true, metadata: { queuedDelivery: "other" } }),
    user("audit only with empty metadata", { auditOnly: true, metadata: {} }), user("delivery without audit only", { metadata: { queuedDelivery: "steer" } }), user("audit only false", { auditOnly: false, metadata: { queuedDelivery: "queue" } }),
    user("delivery is not a string", { auditOnly: true, metadata: { queuedDelivery: ["steer"] } }), user("delivery differs in case", { auditOnly: true, metadata: { queuedDelivery: "Steer" } }),
    user("delivery has a space", { auditOnly: true, metadata: { queuedDelivery: "steer " } }), user("delivery is nested", { auditOnly: true, metadata: { nested: { queuedDelivery: "steer" } } }),
    assistant("assistant messages are never receipts", { auditOnly: true, metadata: { queuedDelivery: "steer" } }),
    user("receipt on the full validation path", { auditOnly: true, metadata: { queuedDelivery: "queue" }, preparationUsage: [], attachments: [] }),
    user("", { auditOnly: true, metadata: { queuedDelivery: "steer" } }), user("invalid receipt is skipped either way", { auditOnly: true, metadata: { queuedDelivery: "steer" }, time: 1 })
  )
};
