// read-page 样例输入：分行、行结束符、BOM、startLine 和 lineCount 的边界、特殊字符。说明见 README.txt。
import { bytes, repeat, text, type ContentPart, type ReadPageCaseInput } from "../../../helpers/readPageCases.js";

/** 普通文件 base/file.txt，读 startLine 起的 lineCount 行。goError 是 Go 必须给出的原因码。 */
export function page(content: ContentPart[], startLine: number, lineCount: number, goError?: string): ReadPageCaseInput {
  return { file: { kind: "regular", content }, params: { startLine, lineCount }, goError };
}

const lines = (value: string, startLine: number, lineCount: number) => page([text(value)], startLine, lineCount);
const bom = bytes(0xef, 0xbb, 0xbf);
const numbered = repeat(text("line\n"), 250);

export const lineCases: Record<string, ReadPageCaseInput> = {
  // 空文件和只有一行的文件
  "empty-file": page([], 1, 1),
  "empty-file-default-page": page([], 1, 200),
  "empty-file-start-after-end": page([], 2, 1),
  "one-line-without-newline": lines("one", 1, 1),
  "one-line-without-newline-larger-count": lines("one", 1, 2),
  "one-line-without-newline-start-after-end": lines("one", 2, 1),
  "one-line-with-newline": lines("one\n", 1, 1),
  "one-line-with-newline-larger-count": lines("one\n", 1, 2),
  "one-line-with-newline-start-after-end": lines("one\n", 2, 1),
  "only-newline": lines("\n", 1, 1),
  "only-newline-start-after-end": lines("\n", 2, 1),

  // 文件结尾的各种形态下的 hasMore
  "two-lines-last-without-newline-first": lines("one\ntwo", 1, 1),
  "two-lines-last-without-newline-both": lines("one\ntwo", 1, 2),
  "two-lines-last-without-newline-second": lines("one\ntwo", 2, 1),
  "two-lines-last-with-newline-first": lines("one\ntwo\n", 1, 1),
  "two-lines-last-with-newline-both": lines("one\ntwo\n", 1, 2),
  "two-lines-last-with-newline-second": lines("one\ntwo\n", 2, 1),
  "two-empty-lines-first": lines("\n\n", 1, 1),
  "two-empty-lines-both": lines("\n\n", 1, 2),
  "two-empty-lines-second": lines("\n\n", 2, 1),
  "trailing-empty-line-first": lines("one\n\n", 1, 1),
  "trailing-empty-line-both": lines("one\n\n", 1, 2),
  "page-is-exactly-the-rest": lines("a\nb\nc\n", 2, 2),
  "page-is-exactly-the-rest-without-newline": lines("a\nb\nc", 2, 2),
  "page-stops-before-last-line-without-newline": lines("a\nb\nc", 1, 2),
  "count-one-more-than-lines": lines("a\nb\nc\n", 1, 4),

  // CR：只有紧挨在 LF 前面的一个被去掉
  "crlf-line": lines("one\r\n", 1, 1),
  "only-crlf": lines("\r\n", 1, 1),
  "only-cr": lines("\r", 1, 1),
  "cr-at-end-of-file-is-kept": lines("one\r", 1, 1),
  "cr-alone-is-last-line": lines("one\n\r", 2, 1),
  "cr-alone-after-first-page": lines("one\n\r", 1, 1),
  "cr-inside-line-does-not-break": lines("a\rb\nc", 1, 5),
  "cr-twice-before-newline": lines("a\r\r\n", 1, 5),
  "crlf-then-cr-at-end-of-file": lines("a\r\nb\r", 1, 5),
  "mixed-line-endings": lines("a\r\nb\nc\r\n", 1, 3),
  "mixed-line-endings-first-two": lines("a\r\nb\nc\r\n", 1, 2),
  "mixed-line-endings-last": lines("a\r\nb\nc\r\n", 3, 1),
  "newline-before-cr": lines("a\n\rb\n\r", 1, 5),

  // BOM 不删除
  "byte-order-mark": page([bom, text("a\n")], 1, 1),
  "byte-order-mark-only": page([bom], 1, 1),
  "byte-order-mark-before-newline": page([bom, text("\n")], 1, 1),
  "byte-order-mark-on-second-line": page([text("a\n"), bom, text("b\n")], 1, 2),
  "byte-order-mark-twice": page([bom, bom, text("a")], 1, 1),

  // startLine 和 lineCount 的边界
  "start-at-last-line": lines("a\nb\n", 2, 1),
  "start-one-after-last-line": lines("a\nb\n", 3, 1),
  "start-far-after-last-line": lines("a\nb\n", 400, 2000),
  "start-largest": lines("a\nb\n", 9_007_199_254_740_991, 1),
  "start-after-last-line-without-newline": lines("a\nb", 3, 1),
  "count-largest": lines("a\nb\n", 1, 2000),
  "default-page-of-longer-file": page([numbered], 1, 200),
  "second-default-page-of-longer-file": page([numbered], 201, 200),
  "count-largest-fills-page": page([repeat(text("\n"), 2001)], 1, 2000),
  "count-largest-ends-at-end-of-file": page([repeat(text("\n"), 2001)], 2, 2000),

  // 行里的普通字符
  "nul-bytes": lines("a\u0000b\n\u0000\n\u0000", 1, 3),
  "nul-byte-only": lines("\u0000", 1, 1),
  "control-characters": lines("\u0001\u0008\u001b\u007f\n\t\n", 1, 2),
  "unicode-separators-do-not-break-lines": lines("a\u2028b\u2029c\u0085d\u000be\u000cf\n", 1, 5),
  "line-separator-only": lines("\u2028", 1, 1),
  "line-separator-start-after-end": lines("\u2028", 2, 1),
  "supplementary-plane": lines("\u{1f600}\n\u{1d400}b\n\u{10ffff}", 1, 3),
  "supplementary-plane-middle-line": lines("\u{1f600}\n\u{1d400}b\n\u{10ffff}", 2, 1),
  "basic-plane-edges": lines("\ud7ff\ue000\ufffd\ufffe\uffff\n", 1, 1),
  "han-and-combining-marks": lines("\u4e2d\u6587\ne\u0301\n", 1, 2),
  "whitespace-is-kept": lines("  a  \n\t\n ", 1, 3),
  "markup-characters": lines("<a href=\"x\">&amp;</a>\n\\n\n", 1, 2)
};
