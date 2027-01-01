// session-messages 样例的输入，第四部分：逐行、请求、文件形态、拒绝的先后和途中变化。完整的逐行样例在 session-summary。
import { bytes, repeat, text as raw } from "../../../helpers/readPageCases.js";
import type { MessagesCaseInput } from "../../../helpers/sessionMessagesCases.js";
import type { SummaryChange } from "../../../helpers/sessionSummaryCases.js";
import { ordinary } from "./cases-tree.js";
import { call, error, flat, history, of, open, refused, result, user, write } from "./events.js";

const hi = user("hi");
const nested = (levels: number) => `${"[".repeat(levels)}${"]".repeat(levels)}`;
const detail = (levels: number) => `{"type":"error","message":"m","detail":${nested(levels)}}`;
const output = (levels: number) => `{"type":"tool_result","tool":"Read","toolCallId":"1","result":${nested(levels)}}`;
const badEvent = "unsupported_invalid_event";
const depth = "unsupported_nesting_depth";
/** 没有投影的最短事件。 */
const filler = `${write([error])[0]!}\n`;

export const lineCases: Record<string, MessagesCaseInput> = {
  "empty-file": {},
  "only-line-feeds": of("", ""),
  "positions-blank-lines-crlf-and-multibyte": { content: [raw(`\n${write([user("中文🙂")])[0]!}\r\n\n\n \t${write([flat("é")])[0]!} \r\n`)] },
  "duplicate-keys-last-wins": of('{"type":"error","message":"m","content":"a","type":"user_message","content":"b","auditOnly":true,"auditOnly":false}'),
  "invalid-event": refused(badEvent, hi, '{"type":"error"}'),
  "invalid-json": refused(badEvent, hi, "not json"),
  "invalid-utf8": { content: [raw('{"type":"user_message","content":"'), bytes(0xff), raw('"}\n')], goError: badEvent },
  "byte-order-mark": refused(badEvent, `\ufeff${write([hi])[0]!}`),
  "last-line-without-newline": { content: [raw(write([hi, flat("a")]).join("\n"))], goError: "unsupported_file_tail" },
  "lone-surrogate": refused("unsupported_lone_surrogate", String.raw`{"type":"user_message","content":"\ud800"}`),
  "proto-key": refused("unsupported_proto_key", hi, '{"type":"error","message":"m","__proto__":{}}'),
  "number-notation": refused("unsupported_number_notation", hi, '{"type":"error","message":"m","n":1e1000}'),
  "loose-timestamp": refused("unsupported_timestamp_format", hi, '{"type":"user_message","content":"x","contextState":{"lastCompactedAt":"1"}}'),
  // 根对象是第 1 层。
  "nesting-at-limit": of(hi, call("1"), output(999)),
  "nesting-over-limit": refused(depth, hi, call("1"), output(1_000)),
  "nesting-over-limit-outside-page": { ...refused(depth, hi, call("1"), output(1_000)), params: { limit: 1 } },
  "nesting-over-limit-in-unused-field": refused(depth, hi, detail(1_000)),
  "events-at-limit": { content: [repeat(raw(filler), 49_999), raw(`${write([hi])[0]!}\n`)] },
  "events-over-limit": { content: [repeat(raw(filler), 50_000), raw(`${write([hi])[0]!}\n`)], goError: history },
  "events-limit-ignores-blank-lines": { content: [repeat(raw(`\n${filler}`), 49_999), raw(`${write([hi])[0]!}\n`)] },

  "order-invalid-event-before-history": refused(badEvent, call(undefined), "not json"),
  "order-nesting-before-history": refused(depth, call(undefined), detail(1_000)),
  "order-history-before-open": refused(history, call("1"), call(undefined)),
  "order-open-before-page-size": { lines: repeatedCalls(350, 349), params: { offset: 150 }, goError: open },
  "page-size-over-limit": { lines: repeatedCalls(350, 350), params: { offset: 150 }, goError: "unsupported_page_size" },
  "page-size-counts-only-the-page": { lines: repeatedCalls(350, 350), params: { offset: 0, limit: 2 } }
};

/** 每次调用后面都有别的事件，所以第 n 条消息带着前 n 次调用。最后才是 closed 次调用的结果。 */
function repeatedCalls(calls: number, closed: number): string[] {
  const ids = Array.from({ length: calls }, (_, index) => String(index));
  return write([...ids.flatMap(id => [{ type: "tool_call", tool: "t", toolCallId: id }, error]), ...ids.slice(0, closed).map(id => result(id, { result: "" }))]);
}

const session = write(ordinary);
const requested = (goError: string | undefined, params: Record<string, unknown>): MessagesCaseInput => ({ lines: session, params, goError });
const badRequest = "invalid_request";
export const requestCases: Record<string, MessagesCaseInput> = {
  "request-offset-null": requested(badRequest, { offset: null }),
  "request-offset-negative": requested(badRequest, { offset: -1 }),
  "request-offset-fraction": requested(badRequest, { offset: 0.5 }),
  "request-offset-not-safe": requested(badRequest, { offset: 9007199254740992 }),
  "request-offset-string": requested(badRequest, { offset: "0" }),
  "request-offset-invalid-with-from-end": requested(badRequest, { offset: -1, fromEnd: true }),
  "request-limit-null": requested(badRequest, { limit: null }),
  "request-limit-zero": requested(badRequest, { limit: 0 }),
  "request-limit-too-large": requested(badRequest, { limit: 201 }),
  "request-limit-fraction": requested(badRequest, { limit: 1.5 }),
  "request-from-end-null": requested(badRequest, { fromEnd: null }),
  "request-from-end-number": requested(badRequest, { fromEnd: 1 }),
  "request-size-null": requested(badRequest, { size: null }),
  "request-page-before-path": requested(badRequest, { limit: 0, path: "{sessions}/\ud800.jsonl" }),
  "request-unknown-field-is-ignored": requested(undefined, { unknown: [1], full: true }),
  "path-lone-surrogate": requested("unsupported_lone_surrogate", { path: "{sessions}/\ud800.jsonl" }),
  "path-outside-sessions": requested("unsupported_path", { path: "{base}/workspace/s.jsonl" }),
  "directory-other-inode": requested("unsupported_file_binding", { "directories.sessions.ino": "1" }),
  "size-over-limit-in-request": requested("unsupported_file_size", { size: 128 * 1024 * 1024 + 1 }),
  "size-smaller-than-file": requested("unsupported_file_change", { size: Buffer.byteLength(session[0]!) + 1 }),
  // 前两行里有没有结果的调用：文件比 size 长先于历史。
  "size-smaller-hides-the-result": requested("unsupported_file_change", { size: Buffer.byteLength(`${session[0]!}\n${session[1]!}\n`) }),

  "file-missing": { file: { kind: "missing" }, goError: "unsupported_file_access" },
  "file-symlink": { file: { kind: "symlink" }, lines: session, goError: "unsupported_file_access" },
  "file-hard-link": { file: { kind: "hard-link" }, lines: session, goError: "unsupported_file_binding" },
  "file-directory": { file: { kind: "directory" }, goError: "unsupported_file_binding" }
};

const changed = (action: SummaryChange["action"], goError: string, afterLine = 1, lines = session): MessagesCaseInput => ({ lines, change: { afterLine, action }, goError });
export const changeCases: Record<string, MessagesCaseInput> = {
  "change-append": changed("append", "unsupported_file_change"),
  "change-append-after-last-line": changed("append", "unsupported_file_change", 4),
  "change-touch": changed("touch", "unsupported_file_change"),
  "change-truncate": changed("truncate", "unsupported_file_change"),
  "change-delete": changed("delete", "unsupported_file_access"),
  "change-replace": changed("replace", "unsupported_file_binding"),
  "change-symlink": changed("symlink", "unsupported_file_binding"),
  // 最后的核对先于历史和没有结果的调用，后于行的问题。
  "change-append-before-history": changed("append", "unsupported_file_change", 1, write([hi, call(undefined)])),
  "change-append-before-open-call": changed("append", "unsupported_file_change", 2, write([hi, call("1")])),
  "change-append-after-invalid-line": changed("append", badEvent, 1, [...write([hi]), "not json"])
};
