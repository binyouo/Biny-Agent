/** read.page 差分用的随机文件和请求。种子固定时结果固定。 */
export interface RandomReadPage {
  bytes: Buffer;
  startLine: number;
  lineCount: number;
}

const chunkBytes = 64 * 1024;
const limitBytes = 1024 * 1024;

/** 行里的片段：ASCII、多字节字符、BOM、裸 CR、别的不分行的控制字符。 */
const validPieces = ["a", "word", " ", "\t", "é", "中文", "\u{1f600}", "\ufeff", "\r", "\r\r", "\u2028", "\u0085", "\u000b", "\u0000", "<&>", "\\\"", "\ufffd"].map(piece => Buffer.from(piece, "utf8"));
/** 不合法的 UTF-8：截断的序列、过长编码、代理项、超出范围、孤立的后续字节。 */
const invalidPieces = [[0xe4, 0xb8], [0xc0, 0x80], [0xed, 0xa0, 0x80], [0xf4, 0x90, 0x80, 0x80], [0x80], [0xff], [0xf0, 0x9f]].map(piece => Buffer.from(piece));
const lineEnds = ["\n", "\n", "\n", "\r\n", "\r\n", "\r\r\n"].map(end => Buffer.from(end, "utf8"));

type Random = (limit: number) => number;
const pick = <T>(random: Random, values: readonly T[]): T => values[random(values.length)]!;

/** 一行的字节，不含行尾。invalid 为 true 时里面可能有不合法的字节。 */
function randomLine(random: Random, invalid: boolean): Buffer {
  const parts: Buffer[] = [];
  for (let count = random(6); count > 0; count -= 1) parts.push(invalid && random(8) === 0 ? pick(random, invalidPieces) : pick(random, validPieces));
  return Buffer.concat(parts);
}

/** 长度贴着 target 的一行：target 减 2 到加 2 个字节，用多字节字符收尾时序列可能跨过块边界。 */
function longLine(random: Random, target: number): Buffer {
  const tail = pick(random, ["", "é", "中", "\u{1f600}", "\r"]);
  const length = Math.max(0, target - 2 + random(5) - Buffer.byteLength(tail));
  return Buffer.concat([Buffer.alloc(length, pick(random, ["x", "y", " "])), Buffer.from(tail, "utf8")]);
}

/**
 * shape 决定文件的样子：
 *   small    几行到几十行的短行，多数请求能取满或读到文件末尾。
 *   invalid  同上，夹着不合法的字节。
 *   chunk    有一行贴着 64 KiB 的块边界，或者让换行正好落在边界上。
 *   line     有一行贴着 1 MiB 的行上限。
 *   page     许多行加起来贴着 1 MiB 的页上限。
 */
export type RandomReadPageShape = "small" | "invalid" | "chunk" | "line" | "page";

export function randomReadPageShape(random: Random): RandomReadPageShape {
  const roll = random(100);
  return roll < 55 ? "small" : roll < 75 ? "invalid" : roll < 93 ? "chunk" : roll < 97 ? "line" : "page";
}

export function randomReadPage(random: Random, shape: RandomReadPageShape = randomReadPageShape(random)): RandomReadPage {
  const lines: Buffer[] = [];
  if (shape === "page") {
    // 2000 行以内贴着页上限：每行约 limitBytes / count 个字节。
    const count = 2 + random(1999);
    const width = Math.floor((limitBytes - (count - 1)) / count);
    for (let index = 0; index < count; index += 1) lines.push(Buffer.alloc(Math.max(0, width + (index === 0 ? random(5) - 2 : 0)), "p"));
    lines.push(randomLine(random, false));
  } else {
    for (let count = random(shape === "small" || shape === "invalid" ? 40 : 6); count > 0; count -= 1) lines.push(randomLine(random, shape === "invalid"));
    if (shape === "chunk") lines.splice(random(lines.length + 1), 0, longLine(random, chunkBytes * (1 + random(2))));
    if (shape === "line") lines.splice(random(lines.length + 1), 0, longLine(random, limitBytes));
  }
  const parts: Buffer[] = [];
  for (const [index, line] of lines.entries()) {
    parts.push(line);
    // 最后一行有时没有行尾，有时以裸 CR 结束。
    if (index < lines.length - 1 || random(3) > 0) parts.push(pick(random, lineEnds));
  }
  if (random(12) === 0) parts.unshift(Buffer.from("\ufeff", "utf8"));
  const total = lines.length;
  // 起点多数在文件里，有时正好在末尾之后或远在之后。
  const startLine = pick(random, [1, 1, 1 + random(total + 1), 1 + random(total + 1), total + 1, total + 2 + random(50)]);
  // 行数有时正好取到文件末尾（页取满而后面没有内容）。
  const rest = Math.max(1, total - startLine + 1);
  const lineCount = Math.min(2000, pick(random, [1, 2, 1 + random(10), 1 + random(200), rest, rest, rest + 1, 200, 2000]));
  return { bytes: Buffer.concat(parts), startLine, lineCount };
}
