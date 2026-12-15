/**
 * 轻量 diff 生成模块。
 *
 * 这里生成的 unified diff 主要用于写入或编辑前的权限确认展示。它不追求完整 git diff hunk
 * 元数据，只需要让用户清楚看到旧内容和新内容的逐行差异。
 */
export function createUnifiedDiff(filePath: string, oldContent: string, newContent: string, operation?: "create" | "update" | "delete"): string {
  if (oldContent === newContent && operation !== "create" && operation !== "delete") return `(no changes in ${filePath})`;

  const oldLines = splitLines(oldContent);
  const newLines = splitLines(newContent);
  // 文件存在性不能从空字符串推断。调用方有实际操作类型时以它为准。
  const created = operation === undefined ? !oldContent : operation === "create";
  const oldHeader = created ? "/dev/null" : `a/${filePath}`;
  const newHeader = operation === "delete" ? "/dev/null" : `b/${filePath}`;
  const lines = [`--- ${oldHeader}`, `+++ ${newHeader}`, "@@"];
  const max = Math.max(oldLines.length, newLines.length);

  for (let index = 0; index < max; index += 1) {
    const oldLine = oldLines[index];
    const newLine = newLines[index];
    if (
      oldLine !== undefined &&
      newLine !== undefined &&
      oldLine.text === newLine.text &&
      oldLine.hasNewline === newLine.hasNewline
    ) {
      lines.push(` ${oldLine.text}`);
      if (!oldLine.hasNewline) lines.push(noNewlineAtEof);
      continue;
    }
    if (oldLine !== undefined) {
      lines.push(`-${oldLine.text}`);
      if (!oldLine.hasNewline) lines.push(noNewlineAtEof);
    }
    if (newLine !== undefined) {
      lines.push(`+${newLine.text}`);
      if (!newLine.hasNewline) lines.push(noNewlineAtEof);
    }
  }

  return lines.join("\n");
}

interface DiffLine {
  text: string;
  hasNewline: boolean;
}

const noNewlineAtEof = "\\ No newline at end of file";

function splitLines(content: string): DiffLine[] {
  if (!content) return [];
  const lines = content.split("\n");
  const hasTrailingNewline = content.endsWith("\n");
  if (hasTrailingNewline) lines.pop();
  return lines.map((text, index) => ({
    text,
    hasNewline: hasTrailingNewline || index < lines.length - 1
  }));
}
