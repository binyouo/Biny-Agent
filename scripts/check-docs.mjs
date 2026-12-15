import { existsSync, globSync, readFileSync } from "node:fs";
import path from "node:path";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";

const root = process.cwd();
const parser = unified().use(remarkParse).use(remarkGfm);
const documents = new Map();
const errors = [];

function walk(node, callback) {
  callback(node);
  for (const child of node.children ?? []) walk(child, callback);
}

function text(node) {
  return node.value ?? (node.children ?? []).map(text).join("");
}

function load(filename) {
  if (documents.has(filename)) return documents.get(filename);
  const tree = parser.parse(readFileSync(path.join(root, filename), "utf8"));
  const anchors = new Set();
  const definitions = new Map();
  const counts = new Map();
  walk(tree, node => {
    if (node.type === "heading") {
      const slug = text(node).toLowerCase().replace(/[^\p{L}\p{M}\p{N}_\- ]/gu, "").replace(/ /g, "-");
      const count = counts.get(slug) ?? 0;
      counts.set(slug, count + 1);
      anchors.add(count ? `${slug}-${count}` : slug);
    }
    if (node.type === "html") {
      for (const match of node.value.matchAll(/\b(?:id|name)=["']([^"']+)["']/g)) anchors.add(match[1]);
    }
    if (node.type === "definition") definitions.set(node.identifier.toLowerCase(), node.url);
  });
  const document = { tree, anchors, definitions };
  documents.set(filename, document);
  return document;
}

function resolve(filename, url) {
  if (/^[a-z][a-z\d+.-]*:/i.test(url) || url.startsWith("//")) return undefined;
  const separator = url.indexOf("#");
  const pathname = decodeURIComponent((separator < 0 ? url : url.slice(0, separator)).split("?")[0]);
  const target = pathname ? path.resolve(root, path.dirname(filename), pathname) : path.join(root, filename);
  const relative = path.relative(root, target).split(path.sep).join("/");
  if (relative.startsWith("../") || path.isAbsolute(relative)) throw new Error(`reference outside repository: ${url}`);
  return { filename: relative, anchor: separator < 0 ? undefined : decodeURIComponent(url.slice(separator + 1)) };
}

function links(node, definitions = new Map()) {
  const result = [];
  walk(node, child => {
    if (child.type === "link" || child.type === "image") result.push({ node: child, url: child.url });
    if (child.type === "linkReference" || child.type === "imageReference") {
      result.push({ node: child, url: definitions.get(child.identifier.toLowerCase()) });
    }
  });
  return result;
}

function checkDocument(filename, queue) {
  const document = load(filename);
  for (const { node, url } of links(document.tree, document.definitions)) {
    try {
      if (!url) throw new Error("undefined reference link");
      const target = resolve(filename, url);
      if (!target) continue;
      if (!existsSync(path.join(root, target.filename))) throw new Error(`missing target: ${url}`);
      if (target.anchor && target.filename.endsWith(".md") && !load(target.filename).anchors.has(target.anchor)) {
        throw new Error(`missing anchor: ${url}`);
      }
      if (/^docs\/[^/]+\.md$/.test(target.filename)) queue.add(target.filename);
    } catch (error) {
      errors.push(`${filename}:${node.position.start.line}: ${error.message}`);
    }
  }
  walk(document.tree, node => {
    if (node.type !== "inlineCode" || !/^(?:src|tests|scripts|config|docs)\/[^\s]+$/.test(node.value)) return;
    const target = node.value.replace(/:\d+(?::\d+)?$/, "");
    if (!globSync(target, { cwd: root }).length) errors.push(`${filename}:${node.position.start.line}: missing path: ${target}`);
  });
}

try {
  if (process.argv.length > 2) throw new Error("Usage: node scripts/check-docs.mjs");
  const queue = new Set(["README.md", "CONTRIBUTING.md", "docs/README.md"]);
  for (const filename of queue) {
    try { checkDocument(filename, queue); } catch (error) { errors.push(`${filename}: ${error.message}`); }
  }
  if (errors.length) throw new Error(errors.join("\n"));
  console.log(`Documentation checks passed: ${queue.size} documents.`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
