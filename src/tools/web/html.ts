const strippedBlocks = /<(script|style|noscript|template|svg)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const lineBreakTags = /<(?:br|\/p|\/div|\/li|\/?dl|\/?dt|\/?dd|\/h[1-6]|\/tr|\/section|\/article|\/header|\/footer)\b[^>]*>/gi;
const listItemTags = /<li\b[^>]*>/gi;
const readableBlockTags = new Set(["p", "div", "li", "h1", "h2", "h3", "h4", "h5", "h6", "tr", "section", "article", "header", "footer", "blockquote", "pre", "ul", "ol", "dl", "dt", "dd", "table"]);
const unreadableTags = new Set(["script", "style", "noscript", "template", "svg"]);

export function htmlToText(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(strippedBlocks, " ")
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(lineBreakTags, "\n")
      .replace(listItemTags, "\n- ")
      .replace(/<[^>]*>/g, "")
  )
    .split("\n")
    .map((line) => line.replace(/[^\S\n]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export interface ReadableHtmlDocument {
  title?: string;
  text: string;
}

export async function extractReadableHtml(html: string, url: string): Promise<ReadableHtmlDocument> {
  const fallbackTitle = htmlTitle(html);
  if (!html.trim()) return { title: fallbackTitle, text: htmlToText(html) };

  const [{ Readability }, { JSDOM }] = await Promise.all([
    import("@mozilla/readability"),
    import("jsdom")
  ]);
  let closeDom: (() => void) | undefined;
  try {
    const dom = new JSDOM(html, { url });
    closeDom = () => dom.window.close();
    const article = new Readability(dom.window.document, { serializer: readableNodeText }).parse();
    const text = article?.content ?? "";
    if (text.trim()) {
      const title = article?.title?.replace(/\s+/g, " ").trim() || fallbackTitle;
      return { title, text };
    }
  } catch {} finally {
    closeDom?.();
  }
  return { title: fallbackTitle, text: htmlToText(html) };
}

interface ReadableTextPart {
  text: string;
  preformatted: boolean;
}

function readableNodeText(node: Node): string {
  const parts: ReadableTextPart[] = [];
  collectReadableText(node, parts);
  return parts
    .map((part) => part.preformatted ? part.text : normalizeReadableText(part.text))
    .filter((text) => text.length > 0)
    .join("\n\n");
}

function appendReadableProse(parts: ReadableTextPart[], text: string): void {
  const last = parts.at(-1);
  if (last && !last.preformatted) last.text += text;
  else parts.push({ text, preformatted: false });
}

function collectReadableText(node: Node, parts: ReadableTextPart[]): void {
  if (node.nodeType === 3) {
    appendReadableProse(parts, node.textContent ?? "");
    return;
  }
  const tag = node.nodeName.toLowerCase();
  if (unreadableTags.has(tag)) return;
  if (tag === "pre") {
    parts.push({ text: preformattedNodeText(node), preformatted: true });
    return;
  }
  if (tag === "br") {
    appendReadableProse(parts, "\n");
    return;
  }
  if (tag === "li") appendReadableProse(parts, "\n- ");
  else if (readableBlockTags.has(tag)) appendReadableProse(parts, "\n");
  for (const child of Array.from(node.childNodes)) collectReadableText(child, parts);
  if (tag === "td" || tag === "th") appendReadableProse(parts, "\t");
  else if (readableBlockTags.has(tag)) appendReadableProse(parts, "\n");
}

function preformattedNodeText(node: Node): string {
  if (node.nodeType === 3) return node.textContent ?? "";
  const tag = node.nodeName.toLowerCase();
  if (unreadableTags.has(tag)) return "";
  if (tag === "br") return "\n";
  return Array.from(node.childNodes, preformattedNodeText).join("");
}

function normalizeReadableText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/\u00a0/g, " ")
    .split("\n")
    .map((line) => line.replace(/[^\S\n]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function htmlTitle(html: string): string | undefined {
  const opening = /<title\b/i.exec(html);
  if (!opening) return undefined;
  const openingEnd = html.indexOf(">", opening.index + opening[0].length);
  if (openingEnd < 0) return undefined;
  const closingPattern = /<\/title\s*>/gi;
  closingPattern.lastIndex = openingEnd + 1;
  const closing = closingPattern.exec(html);
  if (!closing) return undefined;
  const title = decodeHtmlEntities(html.slice(openingEnd + 1, closing.index)).replace(/\s+/g, " ").trim();
  return title || undefined;
}

export function decodeHtmlEntities(value: string): string {
  return value.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/giu, (entity, code: string) => {
    const lower = code.toLowerCase();
    if (lower === "amp") return "&";
    if (lower === "lt") return "<";
    if (lower === "gt") return ">";
    if (lower === "quot") return '"';
    if (lower === "apos") return "'";
    if (lower === "nbsp") return " ";
    const numeric = lower.startsWith("#x") ? Number.parseInt(lower.slice(2), 16) : Number.parseInt(lower.slice(1), 10);
    return Number.isInteger(numeric) && numeric >= 0 && numeric <= 0x10ffff ? String.fromCodePoint(numeric) : entity;
  });
}
