import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMath).freeze();

function parseBlocks(content: string): { blocks: string[]; documentScope: boolean } {
  const tree = parser.parse(content);
  const hasDefinition = (node: { type: string; children?: readonly { type: string }[] }): boolean =>
    node.type === "definition" || node.type === "footnoteDefinition" || node.type === "html" || Boolean(node.children?.some(hasDefinition));
  const documentScope = hasDefinition(tree);
  if (tree.children.length < 2 || documentScope) return { blocks: [content], documentScope };
  const starts = tree.children.map((node, index) => {
    if (index === 0) return 0;
    const offset = node.position!.start.offset!;
    return content.lastIndexOf("\n", offset - 1) + 1;
  });
  return { blocks: starts.map((start, index) => content.slice(start, starts[index + 1])), documentScope: false };
}

export function splitMarkdownBlocks(content: string): string[] {
  return parseBlocks(content).blocks;
}

export function createMarkdownBlockParser(): (content: string) => string[] {
  let previous = "";
  let blocks = [""];
  let documentScope = false;
  return (content) => {
    if (content === previous) return blocks;
    const prefix = !documentScope && content.startsWith(previous) ? blocks.slice(0, -2) : [];
    const offset = prefix.reduce((length, block) => length + block.length, 0);
    const tail = parseBlocks(content.slice(offset));
    documentScope = tail.documentScope;
    blocks = documentScope ? [content] : [...prefix, ...tail.blocks];
    previous = content;
    return blocks;
  };
}
