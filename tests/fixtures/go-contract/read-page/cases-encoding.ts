// read-page 样例输入：64 KiB 块边界、非法 UTF-8 的各种形状和位置。说明见 README.txt 第四、五、八节。
import { bytes, fill, text, type ContentPart, type ReadPageCaseInput } from "../../../helpers/readPageCases.js";
import { page } from "./cases-lines.js";

const chunk = 64 * 1024;
const encoding = "unsupported_text_encoding";
/** 访问范围内有非法 UTF-8：TypeScript 换成 U+FFFD 返回结果，Go 必须拒绝。 */
const refused = (content: ContentPart[], startLine = 1, lineCount = 1) => page(content, startLine, lineCount, encoding);
const han = bytes(0xe4, 0xb8, 0xad);

export const chunkCases: Record<string, ReadPageCaseInput> = {
  "chunk-boundary-splits-emoji": page([fill(chunk - 1), text("\u{1f600}\ntail")], 1, 1),
  "chunk-boundary-splits-emoji-next-line": page([fill(chunk - 1), text("\u{1f600}\ntail")], 2, 1),
  "chunk-boundary-splits-emoji-before-last-byte": page([fill(chunk - 3), text("\u{1f600}\n")], 1, 1),
  "chunk-boundary-splits-han": page([fill(chunk - 2), text("\u4e2d\n")], 1, 1),
  "chunk-boundary-splits-valid-sequence-after-first-byte": page([fill(chunk - 1), han, text("\n")], 1, 1),
  "chunk-boundary-newline-is-last-byte-of-file": page([fill(chunk - 1), text("\n")], 1, 1),
  "chunk-boundary-newline-then-one-byte": page([fill(chunk - 1), text("\na")], 1, 1),
  "chunk-boundary-splits-crlf": page([fill(chunk - 1), text("\r\nb\n")], 1, 2),
  "chunk-boundary-splits-crlf-first-line": page([fill(chunk - 1), text("\r\nb\n")], 1, 1),
  "chunk-exact-file-without-newline": page([fill(chunk)], 1, 1),
  "chunk-exact-file-without-newline-start-after-end": page([fill(chunk)], 2, 1),
  "chunk-exact-two-lines-first": page([fill(chunk - 1), text("\n"), fill(chunk - 1), text("\n")], 1, 1),
  "chunk-exact-two-lines-both": page([fill(chunk - 1), text("\n"), fill(chunk - 1), text("\n")], 1, 2),
  "chunk-exact-two-lines-second": page([fill(chunk - 1), text("\n"), fill(chunk - 1), text("\n")], 2, 1),
  // 页取满之后只剩截断的字节：hasMore 为真，这些字节在访问范围之外，不拒绝。
  "chunk-boundary-newline-then-truncated-byte": page([fill(chunk - 1), text("\n"), bytes(0xe4)], 1, 1),
  "chunk-boundary-newline-then-truncated-byte-next-line": refused([fill(chunk - 1), text("\n"), bytes(0xe4)], 2, 1),
  "chunk-ends-with-one-truncated-byte-after-page": page([fill(chunk - 2), text("\n"), bytes(0xe4)], 1, 1),
  "chunk-ends-with-two-truncated-bytes-after-page": page([fill(chunk - 3), text("\n"), bytes(0xe4, 0xb8)], 1, 1),
  "chunk-ends-with-three-truncated-bytes-after-page": page([fill(chunk - 4), text("\n"), bytes(0xf0, 0x9f, 0x98)], 1, 1),
  "chunk-boundary-completes-sequence-after-page": page([fill(chunk - 2), text("\n"), han, text("\n")], 1, 1),
  "chunk-boundary-completes-sequence-next-line": page([fill(chunk - 2), text("\n"), han, text("\n")], 2, 1)
};

export const invalidUtf8Cases: Record<string, ReadPageCaseInput> = {
  // 形状，都在页内
  "invalid-utf8-byte-ff": refused([text("a"), bytes(0xff), text("b\n")]),
  "invalid-utf8-byte-fe": refused([text("a"), bytes(0xfe), text("b\n")]),
  "invalid-utf8-overlong-two-bytes": refused([text("a"), bytes(0xc0, 0x80), text("b\n")]),
  "invalid-utf8-overlong-two-bytes-c1": refused([bytes(0xc1, 0xbf), text("\n")]),
  "invalid-utf8-overlong-three-bytes": refused([bytes(0xe0, 0x80, 0x80), text("\n")]),
  "invalid-utf8-overlong-three-bytes-highest": refused([bytes(0xe0, 0x9f, 0xbf), text("\n")]),
  "invalid-utf8-overlong-four-bytes": refused([bytes(0xf0, 0x80, 0x80, 0x80), text("\n")]),
  "invalid-utf8-truncated-two-of-three-then-ascii": refused([bytes(0xe4, 0xb8, 0x61), text("\n")]),
  "invalid-utf8-truncated-one-of-three-then-ascii": refused([bytes(0xe4, 0x61), text("\n")]),
  "invalid-utf8-truncated-two-of-three-before-newline": refused([bytes(0xe4, 0xb8), text("\nb\n")], 1, 2),
  "invalid-utf8-truncated-two-of-three-at-end-of-file": refused([text("a"), bytes(0xe4, 0xb8)]),
  "invalid-utf8-truncated-one-of-three-at-end-of-file": refused([text("a"), bytes(0xe4)]),
  "invalid-utf8-truncated-one-of-two-at-end-of-file": refused([text("a"), bytes(0xc3)]),
  "invalid-utf8-truncated-one-of-two-before-newline": refused([bytes(0xc3), text("\n")]),
  "invalid-utf8-truncated-three-of-four-before-newline": refused([bytes(0xf0, 0x9f, 0x98), text("\n")]),
  "invalid-utf8-truncated-three-of-four-at-end-of-file": refused([bytes(0xf0, 0x9f, 0x98)]),
  "invalid-utf8-truncated-two-of-four-at-end-of-file": refused([bytes(0xf0, 0x9f)]),
  "invalid-utf8-high-surrogate": refused([bytes(0xed, 0xa0, 0x80), text("\n")]),
  "invalid-utf8-low-surrogate": refused([bytes(0xed, 0xbf, 0xbf), text("\n")]),
  "invalid-utf8-surrogate-pair": refused([bytes(0xed, 0xa0, 0xbd, 0xed, 0xb8, 0x80), text("\n")]),
  "invalid-utf8-above-highest-code-point": refused([bytes(0xf4, 0x90, 0x80, 0x80), text("\n")]),
  "invalid-utf8-lead-byte-f5": refused([bytes(0xf5, 0x80, 0x80, 0x80), text("\n")]),
  "invalid-utf8-five-byte-sequence": refused([bytes(0xf8, 0x88, 0x80, 0x80, 0x80), text("\n")]),
  "invalid-utf8-lone-continuation-byte": refused([bytes(0x80), text("\n")]),
  "invalid-utf8-two-continuation-bytes": refused([bytes(0x80, 0xbf), text("\n")]),
  "invalid-utf8-many-bytes": refused([bytes(0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff), text("\n")]),
  "invalid-utf8-utf16-little-endian-file": refused([bytes(0xff, 0xfe, 0x61, 0x00, 0x0a, 0x00)], 1, 5),
  "invalid-utf8-utf16-big-endian-file": refused([bytes(0xfe, 0xff, 0x00, 0x61, 0x00, 0x0a)], 1, 5),
  "invalid-utf8-across-chunk-boundary-after-first-byte": refused([fill(chunk - 1), bytes(0xe4), text("a\n")]),
  "invalid-utf8-across-chunk-boundary-after-second-byte": refused([fill(chunk - 2), bytes(0xe4, 0xb8), text("a\n")]),
  "invalid-utf8-across-chunk-boundary-four-byte": refused([fill(chunk - 2), bytes(0xf0, 0x9f, 0xff), text("\n")]),

  // 位置：页之前（跳过的行）。TypeScript 照常返回，Go 拒绝。
  "invalid-utf8-before-page": refused([text("a"), bytes(0xff), text("\nb\nc\n")], 2, 1),
  "invalid-utf8-before-page-read-to-end": refused([text("a"), bytes(0xff), text("\nb\nc\n")], 2, 2),
  "invalid-utf8-only-in-skipped-line-start-after-end": refused([text("a"), bytes(0xff), text("\n")], 2, 1),
  "invalid-utf8-only-in-skipped-line-start-far-after-end": refused([text("a"), bytes(0xff), text("\n")], 5, 1),
  // 位置：页内
  "invalid-utf8-in-page": refused([text("a\nb"), bytes(0xff), text("\nc\n")], 2, 1),
  "invalid-utf8-in-last-line-of-page": refused([text("a\nb\nc"), bytes(0xff), text("\n")], 3, 1),
  "invalid-utf8-in-line-after-unfilled-page": refused([text("a\nb"), bytes(0xff), text("\n")], 1, 5),
  "invalid-utf8-in-last-line-without-newline": refused([text("a\nb"), bytes(0xe4)], 2, 1),
  "invalid-utf8-in-last-line-without-newline-page-filled": refused([text("a\nb"), bytes(0xe4)], 1, 2),
  "invalid-utf8-truncated-byte-is-last-line": refused([text("ok\n"), bytes(0xe4)], 2, 1),
  "invalid-utf8-truncated-byte-is-last-line-page-filled": refused([text("ok\n"), bytes(0xe4)], 1, 2),
  "invalid-utf8-right-after-page-read-as-next-line": refused([text("a\n"), bytes(0xff)], 2, 1),
  // 位置：页取满之后，在访问范围之外，不拒绝。
  "invalid-utf8-after-page": page([text("a\nb\nc"), bytes(0xff), text("\n")], 2, 1),
  "invalid-utf8-after-page-from-first-line": page([text("a\nb\nc"), bytes(0xff), text("\n")], 1, 2),
  "invalid-utf8-right-after-page": page([text("a\n"), bytes(0xff)], 1, 1),
  "invalid-utf8-after-page-in-later-chunk": page([text("a\n"), fill(chunk), bytes(0xff), text("\n")], 1, 1),
  "invalid-utf8-after-page-in-last-line-without-newline": page([text("a\nb"), bytes(0xe4)], 1, 1),
  "truncated-byte-after-page": page([text("ok\n"), bytes(0xe4)], 1, 1),
  "truncated-three-bytes-after-page": page([text("ok\n"), bytes(0xf0, 0x9f, 0x98)], 1, 1)
};
