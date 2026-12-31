// read-page 样例输入：行长、页长和文件大小的上限，超长行的位置，同时命中几条规则时的先后。说明见 README.txt 第七、八节。
import { bytes, fill, repeat, text, type ContentPart, type ReadPageCaseInput } from "../../../helpers/readPageCases.js";
import { page } from "./cases-lines.js";

const limit = 1024 * 1024;
const half = limit / 2;
const lineLength = "unsupported_line_length";
const pageSize = "unsupported_page_size";
const encoding = "unsupported_text_encoding";
const fileSize = "unsupported_file_size";
/** 349525 个汉字是 1048575 字节。 */
const han = repeat(text("\u4e2d"), 349_525);
const twoHalves: ContentPart[] = [fill(half), text("\n"), fill(half), text("\n")];
const twoHalvesAtLimit: ContentPart[] = [fill(half), text("\n"), fill(half - 1), text("\n")];
const kibLines = (lineBytes: number) => [repeat(text(`${"x".repeat(lineBytes)}\n`), 1024)];
const longThird: ContentPart[] = [text("a\nb\n"), fill(limit + 1), text("\n")];
const longFirst: ContentPart[] = [fill(limit + 1), text("\nb\nc\n")];
/** 每行 16 字节，4194304 行，恰好 67108864 字节。 */
const fileAtLimit = repeat(text("0123456789abcde\n"), 4_194_304);

export const limitCases: Record<string, ReadPageCaseInput> = {
  // 行长：含行尾的 CR，恰好等于上限不算超
  "line-at-limit-without-newline": page([fill(limit)], 1, 1),
  "line-at-limit-with-newline": page([fill(limit), text("\n")], 1, 1),
  "line-over-limit-without-newline": page([fill(limit + 1)], 1, 1, lineLength),
  "line-over-limit-with-newline": page([fill(limit + 1), text("\n")], 1, 1, lineLength),
  "line-at-limit-counting-cr": page([fill(limit - 1), text("\r\n")], 1, 1),
  "line-over-limit-counting-cr": page([fill(limit), text("\r\n")], 1, 1, lineLength),
  "line-at-limit-ends-with-cr-without-newline": page([fill(limit - 1), text("\r")], 1, 1),
  "line-over-limit-ends-with-cr-without-newline": page([fill(limit), text("\r")], 1, 1, lineLength),
  "line-at-limit-multibyte": page([han, text("a\n")], 1, 1),
  "line-over-limit-multibyte": page([han, text("ab\n")], 1, 1, lineLength),
  "line-over-limit-multibyte-shifted": page([text("ab"), han, text("\n")], 1, 1, lineLength),
  "line-far-over-limit": page([fill(3 * limit), text("\n")], 1, 1, lineLength),

  // 页长：各行（去掉 CR 之后）的字节数加行间的 LF，恰好等于上限不算超
  "page-at-limit-two-lines": page(twoHalvesAtLimit, 1, 2),
  "page-at-limit-crlf-is-not-counted": page([fill(half), text("\r\n"), fill(half - 1), text("\r\n")], 1, 2),
  "page-at-limit-last-line-without-newline": page([fill(half), text("\n"), fill(half - 1)], 1, 2),
  "page-at-limit-many-lines": page(kibLines(1023), 1, 1024),
  "page-at-limit-count-larger-than-lines": page(kibLines(1023), 1, 2000),
  "page-at-limit-before-empty-line": page([...twoHalvesAtLimit, text("\n")], 1, 2),
  "page-over-limit-two-lines": page(twoHalves, 1, 2, pageSize),
  "page-over-limit-larger-count": page(twoHalves, 1, 3, pageSize),
  "page-over-limit-first-line-alone-fits": page(twoHalves, 1, 1),
  "page-over-limit-second-line-alone-fits": page(twoHalves, 2, 1),
  "page-over-limit-last-line-without-newline": page([fill(half), text("\n"), fill(half)], 1, 2, pageSize),
  "page-over-limit-by-separator-of-empty-line": page([...twoHalvesAtLimit, text("\n")], 1, 3, pageSize),
  "page-over-limit-many-lines": page(kibLines(1024), 1, 1024, pageSize),
  "page-over-limit-before-count-is-reached": page(kibLines(1024), 1, 2000, pageSize),
  "page-below-limit-one-line-fewer": page(kibLines(1024), 1, 1023),
  "page-below-limit-from-second-line": page(kibLines(1024), 2, 1024),

  // 超长行在页取满之后：不在访问范围内，不拒绝
  "long-line-after-page": page(longThird, 1, 2),
  "long-line-after-page-one-line": page(longThird, 2, 1),
  "long-line-after-page-without-newline": page([text("a\nb\n"), fill(limit + 1)], 1, 2),
  "long-line-far-after-page": page([text("a\n"), fill(3 * limit)], 1, 1),
  // 超长行在页内、在跳过的行里、或者在没取满的页之后：拒绝
  "long-line-in-page": page(longThird, 1, 3, lineLength),
  "long-line-is-the-page": page(longThird, 3, 1, lineLength),
  "long-line-in-skipped-range": page(longFirst, 2, 1, lineLength),
  "long-line-in-skipped-range-later-page": page(longFirst, 3, 1, lineLength),
  "long-line-after-unfilled-page": page([text("a\n"), fill(limit + 1)], 1, 5, lineLength),
  "long-line-skipped-when-start-is-after-end": page([text("a\n"), fill(limit + 1)], 5, 1, lineLength),
  "line-at-limit-in-skipped-range": page([fill(limit), text("\nb\n")], 2, 1),
  "line-at-limit-skipped-when-start-is-after-end": page([text("a\n"), fill(limit)], 5, 1),

  // 同时命中几条：行号最小的那一行决定；同一行里先行长，再编码，再页长
  "refusal-order-encoding-line-before-long-line": page([bytes(0xff), text("\n"), fill(limit + 1), text("\nc\n")], 3, 1, encoding),
  "refusal-order-long-line-before-encoding-line": page([fill(limit + 1), text("\n"), bytes(0xff), text("\nc\n")], 3, 1, lineLength),
  "refusal-order-length-before-encoding-in-one-line": page([fill(limit), bytes(0xff), text("\n")], 1, 1, lineLength),
  "refusal-order-encoding-before-page-size-in-one-line": page([fill(half), text("\n"), bytes(0xff), fill(half), text("\n")], 1, 2, encoding),
  "refusal-order-encoding-line-before-page-size-line": page([bytes(0xff), fill(half), text("\n"), fill(half), text("\n")], 1, 2, encoding),
  "refusal-order-page-size-line-before-encoding-line": page([...twoHalves, bytes(0xff), text("\n")], 1, 3, pageSize),
  "refusal-order-page-size-line-before-long-line": page([...twoHalves, fill(limit + 1), text("\n")], 1, 3, pageSize),
  // 非法字节换成 U+FFFD 之后变长：原始 349526 字节的行，TypeScript 算作 1048578 字节而报超长；Go 按原始字节不超，以编码拒绝。
  "invalid-utf8-expands-over-line-limit": page([repeat(bytes(0xff), 349_526), text("\n")], 1, 1, encoding),
  "invalid-utf8-expands-to-line-limit": page([repeat(bytes(0xff), 349_525), text("a\n")], 1, 1, encoding),

  // 文件大小：大于 67108864 字节才拒绝，先于逐行的判断。TypeScript 没有这个上限。
  "file-size-at-limit-first-line": page([fileAtLimit], 1, 1),
  "file-size-at-limit-last-line": page([fileAtLimit], 4_194_304, 1),
  "file-size-at-limit-start-after-end": page([fileAtLimit], 4_194_305, 1),
  "file-size-over-limit": page([fileAtLimit, text("\n")], 1, 1, fileSize),
  "file-size-over-limit-before-encoding": page([bytes(0xff), text("\n"), fileAtLimit], 1, 1, fileSize),
  "file-size-over-limit-before-line-length": page([fill(limit + 1), text("\n"), fileAtLimit], 1, 1, fileSize)
};

/**
 * 这些样例另外记下经过 Read 工具并打开 hashline 的结果（样例的 hashline 字段）。Go 的结果相同，都不拒绝：
 * 原始的页没有超，加了前缀之后超不超由 TypeScript 在拿到结果之后判断。
 */
export const hashlineCases: Record<string, ReadPageCaseInput> = {
  "hashline-small-page": page([text("a\nb\n")], 1, 2),
  "hashline-raw-line-at-limit": page([fill(limit), text("\n")], 1, 1),
  "hashline-raw-line-leaves-room-for-prefix": page([fill(limit - 20), text("\n")], 1, 1),
  "hashline-raw-page-at-limit": page(twoHalvesAtLimit, 1, 2),
  "hashline-raw-page-at-limit-first-line": page(twoHalvesAtLimit, 1, 1)
};
