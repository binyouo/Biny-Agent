import { highlightTokens, languageForFence, languageForPath } from "../../presentation/syntaxHighlight.js";

export interface BridgeHighlight {
  language?: string;
  /** 每种样式：亮色、暗色、字形标记（i 斜体、b 粗体、u 下划线）。0 号是默认样式。 */
  styles: [light: string, dark: string, marks: string][];
  /** 依次是“字符数、样式编号”，连起来覆盖全文，换行算在内。没有着色时为空。 */
  runs: number[];
}

export async function highlightCode(code: string, language?: string, path?: string): Promise<BridgeHighlight> {
  const resolved = path ? languageForPath(path) : languageForFence(language);
  const styles: BridgeHighlight["styles"] = [["", "", ""]];
  const tokens = resolved ? await highlightTokens(code, resolved).catch(() => undefined) : undefined;
  if (!tokens) return { language: resolved, styles, runs: [] };
  const numbers = new Map([["\0\0", 0]]);
  const runs: number[] = [];
  const push = (count: number, style: number): void => {
    if (count === 0) return;
    if (runs.at(-1) === style) runs[runs.length - 2]! += count;
    else runs.push(count, style);
  };
  for (const [index, line] of tokens.entries()) {
    if (index > 0) push(1, 0);
    for (const { content, htmlStyle = {} } of line) {
      const style: BridgeHighlight["styles"][number] = [htmlStyle["--shiki-light"] ?? "", htmlStyle["--shiki-dark"] ?? "", fontMarks(htmlStyle)];
      const key = style.join("\0");
      let number = numbers.get(key);
      if (number === undefined) {
        number = styles.push(style) - 1;
        numbers.set(key, number);
      }
      push(Array.from(content).length, number);
    }
  }
  return { language: resolved, styles, runs };
}

function fontMarks(style: Record<string, string>): string {
  return `${style["--shiki-light-font-style"] === "italic" ? "i" : ""}${style["--shiki-light-font-weight"] === "bold" ? "b" : ""}${style["--shiki-light-text-decoration"] === "underline" ? "u" : ""}`;
}
