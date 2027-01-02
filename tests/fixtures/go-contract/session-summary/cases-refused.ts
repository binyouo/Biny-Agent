// session-summary 样例的输入，第四部分：拒绝的种类和先后、请求字段、文件形态、读的途中文件被改。
import { bytes, fill, text } from "../../../helpers/readPageCases.js";
import type { SummaryCaseInput, SummaryChange } from "../../../helpers/sessionSummaryCases.js";
import { assistant, invalidEvent, fileTail, lines, maxLineBytes, status, user } from "./cases-lines.js";
import { eventWith } from "./schema/forms.js";

const surrogate = "unsupported_lone_surrogate";
const depth = "unsupported_nesting_depth";
const proto = "unsupported_proto_key";
const notation = "unsupported_number_notation";
const timestamp = "unsupported_timestamp_format";
const access = "unsupported_file_access";
const binding = "unsupported_file_binding";
const fileChange = "unsupported_file_change";
const badPath = "unsupported_path";
const badRequest = "invalid_request";

const nested = (levels: number) => `${"[".repeat(levels)}${"]".repeat(levels)}`;
const zeros = (count: number) => "0".repeat(count);
const event = (extra: string) => `{"type":"error","message":"m",${extra}}`;
const broken = (extra: string) => `{"type":"error",${extra}}`;
const looseTime = '"contextState":{"lastCompactedAt":"1"}';
const message = (extra: string) => `{"type":"user_message","content":"x",${extra}}`;
const hi = user("hi");
const of = (goError: string | undefined, ...items: string[]): SummaryCaseInput => ({ content: lines(...items), goError });
const session = lines(hi, assistant("answer"), status());

export const refusedCases: Record<string, SummaryCaseInput> = {
  "lone-surrogate-in-content": of(surrogate, String.raw`{"type":"user_message","content":"a\ud800b"}`),
  "lone-surrogate-in-ignored-field": of(surrogate, hi, event(String.raw`"detail":["\udc00"]`)),
  "lone-surrogate-in-key": of(surrogate, hi, event(String.raw`"\ude42\ud83d":1`)),
  "lone-surrogate-in-overwritten-value": of(surrogate, hi, event(String.raw`"k":"\ud800","k":1`)),
  "surrogate-pairs-and-escaped-backslashes": of(undefined, String.raw`{"type":"user_message","content":"\ud83d\ude42 C:\\ud800"}`),
  "nesting-at-limit": of(undefined, hi, event(`"detail":${nested(9_995)}`)),
  "nesting-over-limit": of(depth, hi, event(`"detail":${nested(9_996)}`)),
  "nesting-twenty-thousand": of(depth, hi, event(`"detail":${nested(20_000)}`)),
  "brackets-in-strings-are-not-nesting": of(undefined, user("[".repeat(12_000))),
  "proto-key-top-level": of(proto, hi, event('"__proto__":{}')),
  "proto-key-supplies-required-field": of(proto, '{"type":"user_message","__proto__":{"content":"x"}}'),
  "proto-key-on-turn-status": of(proto, hi, status().replace("}", ',"__proto__":{"summary":"s"}}')),
  "proto-key-nested-and-escaped": of(proto, hi, event(String.raw`"detail":[{"\u005f_proto__":1}]`)),
  "proto-key-near-misses": of(undefined, hi, event('"__proto":1,"prototype":2,"constructor":3,"detail":"__proto__"')),
  "number-notation-at-limit": of(undefined, hi, event(`"a":1e999,"b":1E-999,"c":1${zeros(99)},"d":0.${zeros(99)},"e":1e+0000999`)),
  "number-exponent-over-limit": of(notation, hi, event('"a":1e1000')),
  "number-digits-over-limit": of(notation, hi, event(`"a":1${zeros(100)}`)),
  "number-notation-in-overwritten-value": of(notation, hi, event('"a":1e-1000,"a":1')),
  "number-notation-in-strings": of(undefined, user(`1e1000 1${zeros(200)}`)),

  // 不是合法 JSON 的行没有前面几种原因。
  "order-invalid-json-before-surrogate": of(invalidEvent, hi, `${event(String.raw`"detail":"\ud800"`)},`),
  "order-invalid-json-before-depth": of(invalidEvent, hi, nested(12_000).slice(1)),
  "order-invalid-utf8-before-surrogate": { content: [text(`${hi}\n{"type":"error","message":"`), bytes(0xff), text(String.raw`\ud800","__proto__":1e1000}` + "\n")], goError: invalidEvent },
  // 是合法 JSON 但根不是对象的行有。
  "order-root-not-object": of(surrogate, hi, String.raw`"\ud800"`),
  "order-root-array-depth": of(depth, hi, nested(9_997)),
  "order-root-number": of(notation, hi, "1e1000"),
  // 同一行：行长、孤立代理项、嵌套、__proto__、数字写法、时间、无效事件。每个样例都带着它后面的全部问题。
  "order-line-length-first": { content: [text(String.raw`{"k":"\ud800`), fill(maxLineBytes), text('"}\n')], goError: "unsupported_line_length" },
  "order-surrogate-before-depth": of(surrogate, hi, message(String.raw`"content":1,${looseTime},"n":1e1000,"__proto__":1,"k":"\ud800","d":${nested(9_996)}`)),
  "order-depth-before-proto": of(depth, hi, message(`"content":1,${looseTime},"n":1e1000,"__proto__":1,"d":${nested(9_996)}`)),
  "order-proto-before-number": of(proto, hi, message(`"content":1,${looseTime},"n":1e1000,"__proto__":1`)),
  "order-number-before-timestamp": of(notation, hi, message(`"content":1,${looseTime},"n":1e1000`)),
  "order-timestamp-before-invalid": of(timestamp, hi, message(`"content":1,${looseTime}`)),
  "order-timestamp-before-invalid-checkpoint": of(timestamp, hi, '{"type":"context_checkpoint","createdAt":"1"}'),
  "order-timestamp-before-runtime": of(timestamp, hi, message(`${looseTime},"runtime":null`)),
  "timestamp-loose-but-accepted": of(timestamp, hi, eventWith("event/1<context_checkpoint>.createdAt", '"2026-01-01"')),
  "timestamp-loose-and-rejected": of(timestamp, hi, eventWith("event/1<context_checkpoint>.createdAt", '"not a time"')),
  // 不同行：行号最小的那一行决定原因，与种类无关。
  "order-across-lines-invalid-first": of(invalidEvent, hi, broken('"k":1'), event('"__proto__":1'), event(String.raw`"k":"\ud800"`)),
  "order-across-lines-timestamp-first": of(timestamp, hi, message(looseTime), event('"n":1e1000'), "not json"),
  "order-across-lines-number-first": of(notation, event('"n":1e1000'), message(looseTime), event(`"d":${nested(9_996)}`)),
  "order-across-lines-before-line-length": { content: [text(`${hi}\nnot json\n{"k":"`), fill(maxLineBytes), text('"}\n')], goError: invalidEvent },
  // 文件末尾没有换行先于任何一行的问题。
  "order-tail-before-lines": { content: [text(`not json\n${event('"__proto__":1')}\n${hi}`)], goError: fileTail }
};

const requested = (goError: string, params: Record<string, unknown>): SummaryCaseInput => ({ content: session, params, goError });
export const requestCases: Record<string, SummaryCaseInput> = {
  "request-path-null": requested(badRequest, { path: null }),
  "request-path-number": requested(badRequest, { path: 1 }),
  "request-size-null": requested(badRequest, { size: null }),
  "request-size-string": requested(badRequest, { size: "10" }),
  "request-size-negative": requested(badRequest, { size: -1 }),
  "request-size-fraction": requested(badRequest, { size: 1.5 }),
  "request-size-not-safe": requested(badRequest, { size: 9007199254740992 }),
  "request-directories-null": requested(badRequest, { directories: null }),
  "request-directory-null": requested(badRequest, { "directories.workspace": null }),
  "request-directory-path-null": requested(badRequest, { "directories.global.path": null }),
  "request-directory-dev-number": requested(badRequest, { "directories.sessions.dev": 1 }),
  "request-directory-ino-sign": requested(badRequest, { "directories.sessions.ino": "-1" }),
  "request-directory-ino-leading-zero": requested(badRequest, { "directories.sessions.ino": "01" }),
  "request-directory-ino-empty": requested(badRequest, { "directories.sessions.ino": "" }),
  "request-directory-ino-too-large": requested(badRequest, { "directories.sessions.ino": "18446744073709551616" }),
  "request-unknown-field-is-ignored": { content: session, params: { unknown: [1], "directories.unknown": null } },

  "path-lone-surrogate": requested(surrogate, { path: "{sessions}/\ud800.jsonl" }),
  "path-lone-surrogate-in-directory": requested(surrogate, { "directories.workspace.path": "{base}/\udc00" }),
  "path-lone-surrogate-before-path": requested(surrogate, { path: "./\ud800.jsonl" }),
  "path-relative": requested(badPath, { path: "s.jsonl" }),
  "path-double-slash": requested(badPath, { path: "{sessions}//s.jsonl" }),
  "path-dot-segment": requested(badPath, { path: "{sessions}/./s.jsonl" }),
  "path-parent-segment": requested(badPath, { path: "{sessions}/x/../s.jsonl" }),
  "path-trailing-slash": requested(badPath, { path: "{file}/" }),
  "path-nul": requested(badPath, { path: "{sessions}/a\0.jsonl" }),
  "path-outside-sessions": requested(badPath, { path: "{base}/workspace/s.jsonl" }),
  "path-in-subdirectory": requested(badPath, { path: "{sessions}/2026/s.jsonl" }),
  "path-other-extension": requested(badPath, { path: "{sessions}/s.json" }),
  "path-only-extension": requested(badPath, { path: "{sessions}/.jsonl" }),
  "path-backslash-in-name": requested(badPath, { path: "{sessions}/a\\b.jsonl" }),
  "path-directory-not-normalized": requested(badPath, { "directories.workspace.path": "{base}/workspace/" }),
  "path-global-sessions-elsewhere": requested(badPath, { "directories.globalSessions.path": "{base}/agent/other" }),
  "path-sessions-not-inside-global-sessions": requested(badPath, { "directories.sessions.path": "{base}/workspace" }),
  "path-before-file-access": requested(badPath, { path: "{base}/missing/s.jsonl" }),

  // size 与打开的文件不同
  "size-smaller-than-file": requested(fileChange, { size: Buffer.byteLength(hi) + 1 }),
  "size-smaller-and-not-after-newline": requested(fileTail, { size: 10 }),
  "size-zero-for-nonempty-file": requested(fileChange, { size: 0 }),
  "size-larger-than-file": requested(fileChange, { size: 1_000_000 }),
  "size-smaller-hides-nothing-after-it": { content: lines(hi, "not json"), params: { size: Buffer.byteLength(hi) + 1 }, goError: fileChange },
  "size-over-limit-in-request": requested("unsupported_file_size", { size: 128 * 1024 * 1024 + 1 }),

  // 目录的身份
  "directory-workspace-other-inode": requested(binding, { "directories.workspace.ino": "1" }),
  "directory-global-other-inode": requested(binding, { "directories.global.ino": "1" }),
  "directory-global-sessions-other-inode": requested(binding, { "directories.globalSessions.ino": "1" }),
  "directory-sessions-other-inode": requested(binding, { "directories.sessions.ino": "18446744073709551615" }),
  "directory-sessions-other-device": requested(binding, { "directories.sessions.dev": "18446744073709551615" }),
  "directory-workspace-missing": requested(access, { "directories.workspace.path": "{base}/gone" }),
  "directory-workspace-is-a-file": requested(binding, { "directories.workspace.path": "{file}" }),
  // 先核对目录，再打开文件。
  "directory-sessions-other-inode-and-file-missing": { file: { kind: "missing" }, params: { "directories.sessions.ino": "18446744073709551615" }, goError: binding },
  "directory-workspace-missing-and-file-missing": { file: { kind: "missing" }, params: { "directories.workspace.path": "{base}/gone" }, goError: access },
  "binding-before-tail": { content: [text(hi)], params: { "directories.workspace.ino": "1" }, goError: binding }
};

export const fileCases: Record<string, SummaryCaseInput> = {
  "file-hard-link": { file: { kind: "hard-link" }, content: session, goError: binding },
  "file-symlink": { file: { kind: "symlink" }, content: session, goError: access },
  "file-fifo": { file: { kind: "fifo" }, goError: binding },
  "file-directory": { file: { kind: "directory" }, goError: binding },
  "file-missing": { file: { kind: "missing" }, goError: access },
  "file-without-read-permission": { file: { kind: "regular", mode: 0 }, content: session, requires: ["unprivileged"], goError: access },
  "file-sessions-directory-is-symlink": { file: { kind: "sessions-symlink" }, content: session, goError: binding }
};

const changed = (action: SummaryChange["action"], goError: string, afterLine = 1): SummaryCaseInput => ({ content: session, change: { afterLine, action }, goError });
export const changeCases: Record<string, SummaryCaseInput> = {
  "change-append": changed("append", fileChange),
  "change-append-after-last-line": changed("append", fileChange, 3),
  "change-touch": changed("touch", fileChange),
  "change-truncate": changed("truncate", fileChange),
  "change-delete": changed("delete", access),
  "change-replace": changed("replace", binding),
  "change-replace-after-last-line": changed("replace", binding, 3),
  "change-hard-link": changed("hard-link", binding),
  "change-symlink": changed("symlink", binding),
  "change-replace-sessions-directory": changed("replace-sessions", binding),
  // 行的问题先于最后的核对。
  "change-append-with-invalid-line": { content: lines(hi, "not json"), change: { afterLine: 1, action: "append" }, goError: invalidEvent }
};
