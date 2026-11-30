export function createUnifiedDiff(filePath: string, oldContent: string, newContent: string): string {
  if (oldContent === newContent) return `(no changes in ${filePath})`;

  const oldLines = splitLines(oldContent);
  const newLines = splitLines(newContent);
  const oldHeader = oldContent ? `a/${filePath}` : "/dev/null";
  const lines = [`--- ${oldHeader}`, `+++ b/${filePath}`, "@@"];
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
