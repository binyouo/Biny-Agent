// session-summary 样例的输入，第一部分：分行、JSON 形态、取值规则和大小上限。预期由 generate.ts 调用 TypeScript 实现得到。
import { bytes, fill, repeat, text, type ContentPart } from "../../../helpers/readPageCases.js";
import type { SummaryCaseInput } from "../../../helpers/sessionSummaryCases.js";
import { eventTypes, eventWith, minimal, eventFields } from "./schema/forms.js";

export const invalidEvent = "unsupported_invalid_event";
export const fileTail = "unsupported_file_tail";
const lineLength = "unsupported_line_length";
export const maxLineBytes = 16 * 1024 * 1024 - 1;

export const time = (second: number) => `2026-01-01T00:00:${String(second).padStart(2, "0")}.000Z`;
export const user = (content: string, extra: object = {}) => JSON.stringify({ type: "user_message", content, ...extra });
export const assistant = (content: string, extra: object = {}) => JSON.stringify({ type: "assistant_message", content, ...extra });
export const status = (extra: object = {}) => JSON.stringify({ type: "turn_status", status: "completed", stopReason: "stop", steps: 1, ...extra });
export const lines = (...items: string[]): ContentPart[] => [text(items.map(item => `${item}\n`).join(""))];
const file = (content: ContentPart[], goError?: string): SummaryCaseInput => ({ content, goError });
const of = (...items: string[]) => file(lines(...items));
const refused = (goError: string, ...items: string[]) => file(lines(...items), goError);

const full = [user("hi", { time: time(1) }), assistant("answer", { time: time(2) }), status({ time: time(3) })];

export const lineCases: Record<string, SummaryCaseInput> = {
  "empty-file": file([]),
  "only-line-feeds": of("", "", ""),
  "ordinary-session": of(...full),
  "crlf-line-endings": file([text(full.map(line => `${line}\r\n`).join(""))]),
  "two-carriage-returns": file([text(full.map(line => `${line}\r\r\n`).join(""))]),
  "blank-lines-keep-their-numbers": of("", full[0]!, "", "", full[1]!, "", full[2]!, ""),
  "json-whitespace-around-and-inside": of(` \t${full[0]!} \t`, '  { "type" : "assistant_message" ,\t"content" :\r"spaced" }  ', ` ${status()}\t`),
  "line-with-only-carriage-return": file([text(`${full[0]!}\n\r\n${full[1]!}\n`)], invalidEvent),
  "line-with-only-spaces": refused(invalidEvent, full[0]!, "  ", full[1]!),
  "line-with-only-tab": refused(invalidEvent, "\t"),
  "byte-order-mark-first-line": refused(invalidEvent, `\ufeff${full[0]!}`, full[1]!),
  "byte-order-mark-later-line": refused(invalidEvent, full[0]!, `\ufeff${full[1]!}`),
  "byte-order-mark-only": refused(invalidEvent, "\ufeff"),
  "byte-order-mark-inside-string": of(user("\ufeffkept\ufeff"), assistant("\ufeffkept")),
  "no-break-space-around-line": refused(invalidEvent, `\u00a0${full[0]!}`),

  // 最后一行没有换行：TypeScript 依次是计入、忽略、报错，Go 一律以 unsupported_file_tail 拒绝。
  "last-line-without-newline-valid": file([text(`${full[0]!}\n${full[1]!}`)], fileTail),
  "last-line-without-newline-truncated": file([text(`${full[0]!}\n${full[1]!.slice(0, 20)}`)], fileTail),
  "last-line-without-newline-invalid-event": file([text(`${full[0]!}\n{"type":"unknown"}`)], fileTail),
  "last-line-without-newline-only-line": file([text(full[0]!)], fileTail),
  "last-line-without-newline-carriage-return": file([text(`${full[0]!}\n\r`)], fileTail),

  // 不合法的 UTF-8：TypeScript 换成 U+FFFD 之后继续。
  "invalid-utf8-in-content": file([text('{"type":"user_message","content":"a'), bytes(0xff, 0xe2, 0x82), text('b"}\n')], invalidEvent),
  "invalid-utf8-in-key": file([text('{"type":"user_message","content":"a","k'), bytes(0xc0, 0x80), text('":1}\n')], invalidEvent),
  "invalid-utf8-surrogate-bytes": file([text('{"type":"user_message","content":"a'), bytes(0xed, 0xa0, 0x80), text('b"}\n')], invalidEvent),
  "invalid-utf8-outside-string": file([text(`${full[0]!}\n`), bytes(0xff), text("\n")], invalidEvent),
  "replacement-character-is-valid": of(user("a\ufffdb"), assistant("\ufffd")),
  "supplementary-plane-and-controls": of(user("👨‍👩‍👧 𠮷 \u0000\u001f\u007f\u2028\u2029<&>"), assistant("🙂\u0085 \"\\/")),

  "duplicate-keys-last-wins": of('{"type":"user_message","content":1,"content":"last","time":null,"time":"t"}', '{"type":"assistant_message","content":"first","content":""}'),
  "duplicate-type-last-wins": of('{"type":"error","message":"m","content":"now a user","type":"user_message"}', '{"type":"user_message","content":"x","message":"m","type":"error"}'),
  "duplicate-key-last-is-invalid": refused(invalidEvent, '{"type":"user_message","content":"x","content":null}'),
  "duplicate-key-escaped-name": of(String.raw`{"type":"user_message","content":"first","c\u006fntent":"last"}`),
  "key-case-matters": refused(invalidEvent, '{"type":"user_message","Content":"x"}'),
  "not-json": refused(invalidEvent, full[0]!, "not json"),
  "two-values-on-one-line": refused(invalidEvent, `${full[0]!}${full[1]!}`),
  "truncated-line-in-the-middle": refused(invalidEvent, full[0]!, full[1]!.slice(0, 20), full[2]!),
  "root-array": refused(invalidEvent, `[${full[0]!}]`),
  "root-null": refused(invalidEvent, "null"),
  "root-string": refused(invalidEvent, '"user_message"'),
  "root-number": refused(invalidEvent, "1"),
  "root-empty-object": refused(invalidEvent, "{}"),
  "unknown-type": refused(invalidEvent, full[0]!, '{"type":"unknown"}'),
  "type-not-a-string": refused(invalidEvent, '{"type":["user_message"],"content":"x"}'),

  // 取值
  "no-user-message": of(assistant("answer", { time: time(1) }), status({ time: time(2) })),
  "no-assistant-message": of(user("hi")),
  "no-times": of(user("hi"), assistant("answer"), status()),
  "time-is-any-string": of(user("hi", { time: "" }), assistant("a", { time: "not a time" }), status()),
  "time-on-any-event": of('{"type":"error","message":"m","time":"first"}', user("hi"), '{"type":"turn_interrupted","reason":"paused","content":"","time":"last"}', assistant("a")),
  "time-order-is-file-order": of(user("hi", { time: time(9) }), assistant("a", { time: time(1) })),
  "first-user-message-wins": of(user("first"), user("second")),
  "first-user-message-may-be-empty": of(user(""), user("second")),
  "last-assistant-message-wins": of(user("hi"), assistant("first"), assistant("second")),
  "empty-assistant-message-is-skipped": of(user("hi"), assistant("kept"), assistant("")),
  "assistant-message-cleaned-to-nothing-is-kept": of(user("hi"), assistant("not this one"), assistant("<think>only</think>")),
  "audit-only-assistant-message-counts": of(user("hi"), assistant("audit", { auditOnly: true, metadata: { queuedDelivery: "steer" } })),
  "queued-receipt-steer-first": of(user("receipt", { auditOnly: true, metadata: { queuedDelivery: "steer" } }), user("real")),
  "queued-receipt-queue-first": of(user("receipt", { auditOnly: true, metadata: { queuedDelivery: "queue" } }), user("real")),
  "queued-receipt-only": of(user("receipt", { auditOnly: true, metadata: { queuedDelivery: "queue" }, time: time(1) }), assistant("a")),
  "queued-receipt-duplicate-keys": of('{"type":"user_message","content":"receipt","auditOnly":false,"auditOnly":true,"metadata":{"queuedDelivery":"x","queuedDelivery":"steer"}}', user("real")),
  "queued-receipt-near-misses": {
    variants: {
      before: "", after: `${user("second")}\n`,
      lines: [{ auditOnly: true }, { auditOnly: false, metadata: { queuedDelivery: "steer" } }, { metadata: { queuedDelivery: "steer" } }, { auditOnly: true, metadata: { queuedDelivery: "Steer" } }, { auditOnly: true, metadata: { queuedDelivery: ["steer"] } },
        { auditOnly: true, metadata: { a: { queuedDelivery: "steer" } } }, { auditOnly: true, metadata: { queuedDelivery: null } }].map(extra => ({ line: user("first", extra) }))
    }
  },
  "queued-receipt-with-import-source": of(user("receipt", { auditOnly: true, metadata: { queuedDelivery: "steer" }, importSource: { format: "codex", record: 1 } }), user("real")),
  "last-turn-status-wins": of(user("hi"), status({ steps: 1 }), assistant("a"), status({ steps: 2, summary: "最后" }), assistant("b")),
  "turn-status-offset-after-multibyte-and-blank-lines": file([text(`\n${user("多字节 🙂")}\r\n\n`), text(`${status()}\r\n\n`)]),
  "turn-status-without-user-message": of(status()),
  "turn-status-key-order-and-number-notation": of(user("hi"), '{"z":1.50,"10":1e2,"2":0.1,"type":"turn_status","steps":1.0,"stopReason":"x","status":"completed","a":{"9":1,"1":2}}'),
  "turn-status-key-order-with-import-source": of(user("hi"), '{"z":1.50,"10":1e2,"2":0.1,"type":"turn_status","steps":1.0,"stopReason":"x","status":"completed","importSource":{"format":"codex","record":1,"drop":1}}'),
  "every-event-type": of(...eventTypes.map(type => minimal(eventFields.find(({ path }) => path === `event/1<${type}>`)!))),

  // turn_status 的 steps：快速路径接受 2 的 53 次方，带 importSource 时不接受。Go 两种都拒绝。
  "steps-around-safe-integer": {
    variants: {
      before: `${user("hi")}\n`, after: "",
      lines: ["9007199254740990", "9007199254740991", "9007199254740991.4", "9007199254740991.5", "9007199254740992", "9007199254740993", "1e300", "-0", "0", "-1", "0.5", "1e999"].flatMap(steps => {
        const line = eventWith("event/1<turn_status>.steps", steps);
        return [{ line }, { line: `${line.slice(0, -1)},"importSource":{"format":"claude","record":1}}` }];
      })
    }
  },
  "runtime-identity": {
    variants: {
      before: `${user("hi")}\n`, after: "",
      lines: ['{"eventId":"e","eventSeq":1}', '{"eventId":"e","eventSeq":9007199254740991,"runId":"r","turnId":"t","x":null}', '{"eventId":"e","eventSeq":1.0}', "null", "[]", '"x"', "{}", '{"eventId":"","eventSeq":1}', '{"eventId":1,"eventSeq":1}', '{"eventId":"e"}',
        '{"eventId":"e","eventSeq":0}', '{"eventId":"e","eventSeq":1.5}', '{"eventId":"e","eventSeq":9007199254740992}', '{"eventId":"e","eventSeq":"1"}', '{"eventId":"e","eventSeq":1,"runId":""}', '{"eventId":"e","eventSeq":1,"runId":null}',
        '{"eventId":"e","eventSeq":1,"turnId":""}', '{"eventId":"e","eventSeq":1,"turnId":1}'
      ].flatMap(runtime => ["user_message", "model_request", "turn_status"].map(type => ({ line: `${minimal(eventFields.find(({ path }) => path === `event/1<${type}>`)!).slice(0, -1)},"runtime":${runtime}}` })))
    }
  },
  // 事件编号不要求连续或不重复：那是回放的规则，摘要不检查。
  "runtime-sequence-is-not-checked": of(user("hi", { runtime: { eventId: "e", eventSeq: 5 } }), assistant("a", { runtime: { eventId: "e", eventSeq: 5 } })),

  // 上限
  "more-than-50000-events": file([text(`${user("hi")}\n`), repeat(text('{"type":"error","message":""}\n'), 50_001)]),
  "line-length-at-limit": file([text('{"type":"user_message","content":"hi","k":"'), fill(maxLineBytes - 45), text('"}\n')]),
  "line-length-over-limit": file([text(`${user("hi")}\n{"type":"user_message","content":"hi","k":"`), fill(maxLineBytes - 44), text('"}\n')], lineLength),
  "line-length-counts-carriage-return": file([text('{"type":"user_message","content":"hi","k":"'), fill(maxLineBytes - 45), text('"}\r\n')], lineLength),
  "line-length-over-limit-after-decoding": file([text('{"type":"user_message","content":"'), repeat(bytes(0xff), 6 * 1024 * 1024), text('"}\n')], lineLength),
  "line-length-within-limit-after-decoding": file([text('{"type":"user_message","content":"'), repeat(bytes(0xff), 1024), text('"}\n')], invalidEvent),
  "file-size-at-limit": file([text(`${user("x".repeat(987))}\n`), repeat(text(`${user("x".repeat(987))}\n`), 128 * 1024 - 1)]),
  "file-size-over-limit": file([repeat(text(`${user("x".repeat(987))}\n`), 128 * 1024), text("\n")], "unsupported_file_size")
};
