const contextLines = 2;
const maxRemovedLines = 12;
const maxAddedLines = 40;
const maxLineCharacters = 300;

export interface EditSummary {
  addedLines: number;
  deletedLines: number;
  changedText: string;
}

/**
 * 编辑后给模型看的改动片段，省去它为了确认结果再读一遍文件。
 *
 * `createUnifiedDiff` 按行号逐行对比整份文件，插入一行后其后各行都会显示为改动，不能直接发送。
 * 它包含两侧全文，因此在这里还原新旧内容，再去掉相同的首尾。其他来源的 diff 不一定完整，返回 undefined。
 */
export function summarizeEdit(diff: string): EditSummary | undefined {
  const source = diff.split("\n");
  if (!source[0]?.startsWith("--- ") || !source[1]?.startsWith("+++ ") || source[2] !== "@@") return undefined;
  const before: string[] = [];
  const after: string[] = [];
  for (const line of source.slice(3)) {
    const text = line.slice(1);
    if (line.startsWith(" ")) { before.push(text); after.push(text); }
    else if (line.startsWith("-")) before.push(text);
    else if (line.startsWith("+")) after.push(text);
    else if (!line.startsWith("\\")) return undefined;
  }

  let start = 0;
  while (start < before.length && start < after.length && before[start] === after[start]) start += 1;
  let beforeEnd = before.length;
  let afterEnd = after.length;
  while (beforeEnd > start && afterEnd > start && before[beforeEnd - 1] === after[afterEnd - 1]) { beforeEnd -= 1; afterEnd -= 1; }

  // 行数不变时（常见于 replace_all）逐行对应，只列真正变化的行。
  const aligned = beforeEnd === afterEnd;
  const changed = (lines: string[], other: string[], end: number, sign: string): string[] => {
    const result: string[] = [];
    for (let index = start; index < end; index += 1) {
      if (!aligned || lines[index] !== other[index]) result.push(numbered(sign, index, lines[index]!));
    }
    return result;
  };
  const removed = changed(before, after, beforeEnd, "-");
  const added = changed(after, before, afterEnd, "+");
  if (!removed.length && !added.length) return undefined;
  const context = (from: number, to: number): string[] => after.slice(from, to).map((line, index) => numbered(" ", from + index, line));
  return {
    addedLines: added.length,
    deletedLines: removed.length,
    changedText: [
      ...context(Math.max(0, start - contextLines), start),
      ...clipped(removed, maxRemovedLines),
      ...clipped(added, maxAddedLines),
      ...context(afterEnd, Math.min(after.length, afterEnd + contextLines))
    ].join("\n")
  };
}

function numbered(sign: string, index: number, line: string): string {
  const text = line.length > maxLineCharacters ? `${line.slice(0, maxLineCharacters).replace(/[\uD800-\uDBFF]$/u, "")}…` : line;
  return `${sign}${String(index + 1)}| ${text}`;
}

function clipped(lines: string[], limit: number): string[] {
  if (lines.length <= limit) return lines;
  const half = limit / 2;
  return [...lines.slice(0, half), `... [${String(lines.length - limit)} lines omitted] ...`, ...lines.slice(-half)];
}
