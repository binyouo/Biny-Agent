import assert from "node:assert/strict";
import { test } from "node:test";
import vm from "node:vm";
import { unified } from "unified";
import remarkParse from "remark-parse";
const context = vm.createContext({}, { codeGeneration: { strings: false, wasm: false } });
function localPath(href?: string): string | undefined {
  context.href = href;
  return vm.runInContext("localPathFromHref(href)", context, { timeout: 1_000 }) as string | undefined;
}

const parser = unified().use(remarkParse).freeze();
interface ParsedNode { type: string; url?: string; children?: ParsedNode[] }
function destination(markdown: string, tag: "a" | "img"): string {
  const root = parser.parse(markdown) as ParsedNode;
  const matches: ParsedNode[] = [];
  const visit = (node: ParsedNode): void => {
    if (node.type === (tag === "a" ? "link" : "image")) matches.push(node);
    node.children?.forEach(visit);
  };
  visit(root);
  assert.equal(matches.length, 1);
  assert.equal(typeof matches[0]!.url, "string");
  return matches[0]!.url!;
}

for (const [name, syntax, encoded, expected] of [
  ["encoded image space", "./images/team%20photo.png", "./images/team%20photo.png", "./images/team photo.png"],
  ["Unicode directory and space", "./图片/团队%20合照.png", "./%E5%9B%BE%E7%89%87/%E5%9B%A2%E9%98%9F%20%E5%90%88%E7%85%A7.png", "./图片/团队 合照.png"],
  ["angle-bracket literal space", "<./reports/quarter one.pdf>", "./reports/quarter%20one.pdf", "./reports/quarter one.pdf"],
  ["space in directory", "./team%20photos/cover.png", "./team%20photos/cover.png", "./team photos/cover.png"],
  ["ordinary explicit relative", "./images/photo.png", "./images/photo.png", "./images/photo.png"],
  ["Unicode without space", "./图片/合照.png", "./%E5%9B%BE%E7%89%87/%E5%90%88%E7%85%A7.png", "./图片/合照.png"],
  ["ordinary implicit relative", "images/photo.png", "images/photo.png", "images/photo.png"],
  ["existing file URL space", "file:///workspace/team%20photo.png", "file:///workspace/team%20photo.png", "/workspace/team photo.png"],
  ["web destination", "https://example.com/team%20photo.png", "https://example.com/team%20photo.png", undefined],
  ["fragment", "#team", "#team", undefined],
  ["data image", "data:image/png;base64,AAAA", "data:image/png;base64,AAAA", undefined],
  ["ambiguous bare space", "team%20photo.png", "team%20photo.png", undefined],
  ["existing malformed percent fallback", "./photo%ZZ.png", "./photo%ZZ.png", "./photo%ZZ.png"],
  ["existing line suffix", "./notes.md:12:3", "./notes.md:12:3", "./notes.md"],
  ["parent-relative ordinary control", "../images/photo.png", "../images/photo.png", "../images/photo.png"],
  ["parent-relative space control", "../images/team%20photo.png", "../images/team%20photo.png", undefined],
  ["Windows file URI drive path", "file:///C:/Users/Alice/photo.png", "file:///C:/Users/Alice/photo.png", "C:/Users/Alice/photo.png"],
  ["localhost file URI absolute path", "file://localhost/Users/alice/photo.png", "file://localhost/Users/alice/photo.png", "/Users/alice/photo.png"],
  ["space plus existing line suffix", "./notes%20draft.md:12:3", "./notes%20draft.md:12:3", "./notes draft.md"]
] as const) {
  test(name, () => {
    for (const tag of ["a", "img"] as const) {
      const href = destination(`${tag === "img" ? "!" : ""}[Example](${syntax})`, tag);
      assert.equal(href, syntax.startsWith("<") ? syntax.slice(1, -1) : syntax);
      assert.equal(localPath(href), expected);
      assert.equal(localPath(encoded), expected);
    }
  });
}
