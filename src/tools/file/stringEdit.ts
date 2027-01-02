import { redactSecrets } from "../../utils/secrets.js";

// Unicode 模式只命中未配对的代理项，避免匹配半个字符或在 UTF-8 落盘时被改写为 U+FFFD。
export function assertUnicodeText(value: string, field: string): void {
  if (/[\uD800-\uDFFF]/u.test(value)) throw new Error(`${field} must contain valid Unicode.`);
}

export class StringEditNotFoundError extends Error {
  /** 相近的原文。它是文件内容，调用方确认模型有权读取后才能写进报错。 */
  constructor(readonly closest?: string) {
    super("old_string was not found. Read the file and use the exact text.");
  }
}

const maxHintLines = 12;
const maxHintLineCharacters = 200;
const maxScoredLineCharacters = 500;

function closestLines(content: string, oldString: string): string | undefined {
  const lines = content.split("\n");
  const needle = oldString.split("\n").map(line => line.trim());
  while (needle.length && !needle[0]) needle.shift();
  while (needle.length && !needle.at(-1)) needle.pop();
  if (!needle.length) return undefined;

  // 多行片段通常只有个别行写错：让完全相同的行投票决定对齐位置。
  const positions = new Map<string, number[]>();
  for (const [index, line] of needle.entries()) {
    if (!/[\p{L}\p{N}]/u.test(line)) continue;
    const known = positions.get(line) ?? [];
    if (known.length < 4) positions.set(line, [...known, index]);
  }
  const votes = new Map<number, number>();
  for (const [index, line] of lines.entries()) {
    for (const position of positions.get(line.trim()) ?? []) votes.set(index - position, (votes.get(index - position) ?? 0) + 1);
  }
  let start: number | undefined;
  let best = 0;
  for (const [candidate, count] of votes) if (count > best) { best = count; start = candidate; }

  // 没有相同的行时，用最长的一行按词语重合度找最像的位置。
  if (start === undefined) {
    const words = (line: string) => new Set(line.slice(0, maxScoredLineCharacters).match(/[\p{L}\p{N}_]+/gu) ?? []);
    const probe = needle.reduce((longest, line, index) => line.length > needle[longest]!.length ? index : longest, 0);
    const wanted = words(needle[probe]!);
    if (!wanted.size) return undefined;
    best = 0.5;
    for (const [index, line] of lines.entries()) {
      const found = words(line);
      let shared = 0;
      for (const word of found) if (wanted.has(word)) shared += 1;
      const score = 2 * shared / (wanted.size + found.size);
      if (score > best || score === best && start === undefined) { best = score; start = index - probe; }
    }
  }
  if (start === undefined) return undefined;

  const first = Math.max(0, start);
  const end = Math.min(lines.length, start + needle.length);
  const shown = lines.slice(first, Math.min(end, first + maxHintLines)).map((line, index) => {
    // 先脱敏再截断，避免留下半截凭据。
    const text = redactSecrets(line.replace(/\r$/u, ""));
    const clipped = text.length > maxHintLineCharacters ? `${text.slice(0, maxHintLineCharacters).replace(/[\uD800-\uDBFF]$/u, "")}…` : text;
    return `${String(first + index + 1)}| ${clipped}`;
  });
  if (!shown.length) return undefined;
  if (end - first > shown.length) shown.push("...");
  return `Closest lines in the file (line numbers are not part of the text):\n${shown.join("\n")}`;
}

/** 搜索替换输入：先精确匹配，再容忍换行和行内空白差异；歧义不静默选第一个位置。 */
export function applyStringEdit(content: string, oldString: string, newString: string, replaceAll = false): { content: string; firstChangedLine: number; replacements: number } {
  if (!oldString) throw new Error("old_string must not be empty. Use Write to create a file.");
  if (oldString === newString) throw new Error("old_string and new_string are identical.");
  assertUnicodeText(oldString, "old_string");
  assertUnicodeText(newString, "new_string");
  // 用字面量分隔和拼接，避免逐个分配匹配对象，也让替换文本里的 $& 等字符保持原样。
  if (replaceAll && content.indexOf(oldString, 0) >= 0) {
    const parts = content.split(oldString);
    return { content: parts.join(newString), firstChangedLine: parts[0]!.split("\n").length, replacements: parts.length - 1 };
  }
  const spans: Array<{ start: number; end: number }> = [];
  let offset = 0;
  while (offset <= content.length - oldString.length) {
    const start = content.indexOf(oldString, offset);
    if (start < 0) break;
    spans.push({ start, end: start + oldString.length });
    offset = start + oldString.length;
  }
  if (!replaceAll && spans.length === 1 && content.indexOf(oldString, spans[0]!.start + 1) >= 0) {
    throw new Error("old_string matches overlapping locations. Provide more context or set replace_all.");
  }
  if (!spans.length && oldString.trim()) {
    const lines = content.split("\n");
    const starts: number[] = [];
    let position = 0;
    for (const line of lines) { starts.push(position); position += line.length + 1; }
    const needle = oldString.replaceAll("\r\n", "\n").split("\n");
    const trailingNewline = needle.at(-1) === "";
    if (trailingNewline) needle.pop();
    const normalizers = [
      (line: string) => line.replace(/\r$/u, ""),
      (line: string) => line.trim(),
      (line: string) => line.trim().replace(/\s+/gu, " ")
    ];
    for (const normalize of normalizers) {
      for (let index = 0; index <= lines.length - needle.length; index += 1) {
        if (!needle.every((line, delta) => normalize(lines[index + delta]!) === normalize(line))) continue;
        const last = index + needle.length - 1;
        if (trailingNewline && last === lines.length - 1) continue;
        const start = starts[index]! + (index === 0 && content.startsWith("\uFEFF") && !oldString.startsWith("\uFEFF") ? 1 : 0);
        spans.push({ start, end: starts[last]! + (trailingNewline ? lines[last]!.length + 1 : lines[last]!.replace(/\r$/u, "").length) });
      }
      if (spans.length) break;
    }
  }
  if (!spans.length) throw new StringEditNotFoundError(closestLines(content, oldString));
  if (spans.length > 1 && !replaceAll) throw new Error(`old_string matches ${String(spans.length)} locations. Provide more context or set replace_all.`);
  const firstChangedLine = content.slice(0, spans[0]!.start).split("\n").length;
  // 只截取未替换的原文片段，避免密集替换时为每一处匹配重建整份文件。
  const pieces: string[] = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start < cursor) throw new Error("Replacement spans overlap. Provide more exact context.");
    pieces.push(content.slice(cursor, span.start));
    cursor = span.end;
  }
  pieces.push(content.slice(cursor));
  const result = pieces.join(newString);
  if (result === content) throw new Error("The replacement does not change the file.");
  return { content: result, firstChangedLine, replacements: spans.length };
}
