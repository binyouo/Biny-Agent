// search-projection 样例的输入，第一部分：分行和 JSON 形态。
// expected 由 generate.ts 调用现有 TypeScript 实现得到，这里只写输入。
export type CaseInput = { text: string } | { base64: string };

export const time = "2026-01-01T00:00:00.000Z";
export const user = (content: string, extra: object = {}) => ({ type: "user_message", content, ...extra });
export const assistant = (content: string, extra: object = {}) => ({ type: "assistant_message", content, ...extra });
/** 字符串原样写入，用来固定 JSON.stringify 写不出来的键、数字和空白；对象按正常会话文件的写法序列化。 */
export const lines = (...items: (string | object)[]): CaseInput => ({ text: items.map(item => `${typeof item === "string" ? item : JSON.stringify(item)}\n`).join("") });
export const raw = String.raw;
export const nested = (levels: number) => `${"[".repeat(levels)}${"]".repeat(levels)}`;

const bytes = (...parts: (string | number[])[]) => Buffer.concat(parts.map(part => typeof part === "string" ? Buffer.from(part) : Buffer.from(part))).toString("base64");

export const lineCases: Record<string, CaseInput> = {
  "empty-input": { text: "" },
  "only-invalid-lines": lines("not json", "{", '{"type":"user_message","content":"cut', "[]", "null"),
  "damaged-line-in-the-middle": lines(user("before", { messageId: "m1" }), '{"type":"user_message","content":"damaged"', user("after", { messageId: "m3" })),
  "line-numbers-count-every-line": lines("", { type: "tool_result", tool: "Bash", result: "ok" }, "damaged", user("fourth line"), "   ", assistant("sixth line")),
  "blank-and-whitespace-lines": { text: `\n\n \t\n\u00a0\u3000\ufeff\n\r\n${JSON.stringify(user("after blanks"))}\n` },
  "crlf-line-endings": { text: `${JSON.stringify(user("first"))}\r\n\r\n${JSON.stringify(assistant("second"))}\r\n` },
  "carriage-return-is-not-a-line-break": { text: `${JSON.stringify(user("one"))}\r${JSON.stringify(user("two"))}\n${JSON.stringify(user("three"))}\r\r\n` },
  "byte-order-mark": lines(`\ufeff${JSON.stringify(user("after a byte order mark"))}`, user("second"), `\ufeff\ufeff${JSON.stringify(assistant("after two"))}\ufeff`),
  "last-line-without-newline": { text: `${JSON.stringify(user("complete"))}\n${JSON.stringify(user("not terminated"))}` },
  "last-line-is-partial": { text: `${JSON.stringify(user("complete"))}\n{"type":"user_message","content":"par` },
  "only-line-without-newline": { text: JSON.stringify(user("not terminated")) },
  "last-line-ends-with-carriage-return": { text: `${JSON.stringify(user("complete"))}\n${JSON.stringify(user("carriage return only"))}\r` },
  "unicode-whitespace-around-line": lines(
    `\u00a0${JSON.stringify(user("no-break space"))}\u00a0`, `\u2028${JSON.stringify(user("line separator"))}\u2029`,
    `\u3000\u1680\u2000\u200a\u202f\u205f${JSON.stringify(user("other spaces"))}\u000b\u000c`,
    `\u0085${JSON.stringify(user("next line is not trimmed"))}`, `${JSON.stringify(user("zero width space is not trimmed"))}\u200b`,
    `\u180e${JSON.stringify(user("mongolian vowel separator is not trimmed"))}`, `\u001f${JSON.stringify(user("unit separator is not trimmed"))}`
  ),
  "json-whitespace-inside": lines('  { "type" : "user_message" ,\t"content" :\r"spaced" , "messageId":"m1" }  ', '{"type":"user_message",\u00a0"content":"no-break space between tokens"}'),
  "damaged-json-forms": lines(
    '{"type":"user_message","content":"trailing comma",}', '{"type":"user_message","content":"leading zero","n":01}', '{"type":"user_message","content":"nan","n":NaN}',
    "{'type':'user_message','content':'single quotes'}", '{"type":"user_message","content":"raw\ttab"}', raw`{"type":"user_message","content":"bad \x escape"}`,
    '{"type":"user_message","content":"plus","n":+1}', '{"type":"user_message","content":"dot","n":.5}', '{"type":"user_message","content":"dot end","n":1.}',
    `${JSON.stringify(user("two values"))}{}`, `${JSON.stringify(user("trailing text"))} x`, raw`{"type":"user_message","content":"short escape \u12"}`, user("valid")
  ),
  "non-object-roots": lines(`[${JSON.stringify(user("inside an array"))}]`, '"user_message"', "1", "true", "null", "{}"),
  "other-event-types": lines(
    { type: "tool_call", tool: "Bash", args: { command: "echo" }, assistantContent: "not indexed" }, { type: "tool_result", tool: "Bash", result: "not indexed", content: "not indexed" },
    { type: "error", message: "not indexed" }, { type: "turn_status", status: "completed", stopReason: "stop", steps: 1 },
    { type: "agent_message", message: { role: "assistant", content: [{ type: "text", text: "not indexed" }] } }, { type: "turn_interrupted", reason: "paused", content: "not indexed" },
    { type: "unknown_type", content: "not indexed" }, { content: "no type" }, { type: null, content: "null type" }, { type: 1, content: "number type" }, { type: "", content: "empty type" },
    { type: "user_message ", content: "type with a space" }, { type: ["user_message"], content: "array type" }, user("indexed")
  ),
  "duplicate-json-keys": lines(
    '{"type":"tool_result","type":"user_message","content":"first","content":"last content wins","messageId":"first","messageId":"last"}',
    '{"type":"user_message","type":"tool_result","tool":"t","content":"last type is not a message"}',
    '{"type":"user_message","content":"last value is invalid","content":1}', '{"type":"user_message","content":1,"content":"last value is valid"}',
    '{"type":"user_message","content":"receipt by last keys","auditOnly":false,"auditOnly":true,"metadata":{},"metadata":{"queuedDelivery":"queue","queuedDelivery":"steer"}}',
    '{"type":"user_message","content":"not a receipt by last keys","auditOnly":true,"auditOnly":false,"metadata":{"queuedDelivery":"steer"}}',
    '{"type":"user_message","content":"metadata is replaced, not merged","auditOnly":true,"metadata":{"queuedDelivery":"steer"},"metadata":{"other":1}}',
    '{"type":"assistant_message","content":"time","time":"first","time":"last","time":""}', '{"type":"user_message","content":"last messageId is invalid","messageId":"m","messageId":null}'
  ),
  "key-case": lines(
    '{"Type":"user_message","content":"wrong type key"}', '{"type":"user_message","Content":"wrong content key"}', '{"type":"User_Message","content":"wrong type value"}',
    '{"type":"user_message","content":"other keys ignore case variants","MessageId":"M","Time":"T","AuditOnly":true,"Metadata":{"queuedDelivery":"steer"},"messageid":1,"TIME":2}',
    '{"type":"user_message","content":"exact keys win","MessageId":"wrong","messageId":"right","Time":"wrong","time":"right"}',
    '{"type":"user_message","content":"receipt needs exact keys","auditOnly":true,"metadata":{"QueuedDelivery":"steer"}}', '{"type":"user_message","content":"Content key after","Content":1,"CONTENT":null}'
  ),
  "escaped-keys-and-values": lines(
    raw`{"\u0074ype":"user_message","cont\u0065nt":"escaped keys","messageI\u0064":"m\u0031"}`, raw`{"type":"user_\u006dessage","content":"escaped type value"}`,
    raw`{"type":"user_message","content":"\u4e2d\u6587 \ud83d\ude42 \/ \\ \" \b\f\n\r\t \u0000 \u00e9 \uFEFF"}`, raw`{"type":"user_message","content":"C:\\ud800 is a path","messageId":"C:\\udc00"}`
  ),
  // E2 82 和 F0 9F 是被截断的序列，FF、FE 是非法字节，ED A0 80 是编码成 UTF-8 的代理项，C0 80 是过长编码。
  "invalid-utf8": { base64: bytes('{"type":"user_message","content":"a', [0xe2, 0x82], "b", [0xff], "c", [0xed, 0xa0, 0x80], "d", [0xf0, 0x9f], "e", [0xc0, 0x80], '","messageId":"', [0xfe], '"}\n', [0xff], '{"type":"user_message","content":"invalid byte before the line"}\n') },
  "message-id-and-time": lines(
    user("neither"), user("both", { messageId: "m1", time }), user("id only", { messageId: "m2" }), assistant("time only", { time }), user("empty strings are kept", { messageId: "", time: "" }),
    user("not validated", { messageId: " spaced id \n", time: "not a time" }), assistant("unicode", { messageId: "消息-🙂", time: "２０２６" })
  )
};
