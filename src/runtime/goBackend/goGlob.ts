/** 与 Go 一侧相同的上限：整个写法的长度、花括号展开后的数量、双星号段的数量。 */
const maxGlobLength = 1_024;
const maxGlobAlternatives = 256;
/** 三个以上时 Node 会漏掉一部分本该匹配的路径，见 README.txt 第六节。 */
const maxGlobstars = 2;

/**
 * Go 只实现 glob 的一个封闭子集，文法见 tests/fixtures/go-contract/workspace-scan/README.txt。
 * 子集之外的写法由 path.matchesGlob 处理，不发给 Go。
 */
export function isGoGlob(pattern: string): boolean {
  // 控制字符、反斜杠和单独的代理项。
  if (pattern.length > maxGlobLength || /[\u0000-\u001f\u007f\\\p{Surrogate}]/u.test(pattern)) return false;
  // 可能构成扩展 glob 的左括号。前面是花括号或逗号时，展开后也可能接在 +、@、! 等字符之后。
  if (/[?*+@!{},]\(/u.test(pattern)) return false;
  const segments = pattern.split("/");
  if (segments.filter(segment => segment === "**").length > maxGlobstars) return false;
  let alternatives = 1;
  for (const [index, segment] of segments.entries()) {
    if (segment === "**") {
      if (segments[index - 1] === "**") return false;
      continue;
    }
    if (/[*?[\]{}]/u.test(segment) && /[^\u0020-\u007e]/u.test(segment)) return false;
    const expanded = expandSegment(segment);
    if (!expanded) return false;
    alternatives *= expanded.length;
    if (alternatives > maxGlobAlternatives) return false;
    if (expanded.some(text => text === "" || text === "." || text === ".." || text.includes("**"))) return false;
  }
  return true;
}

/** 展开一段里的花括号并列。写法不在子集内时返回 undefined。 */
function expandSegment(segment: string): string[] | undefined {
  let expanded = [""];
  let rest = segment;
  while (rest) {
    const token = /^(?:\{(?<options>[^{}]*,[^{}]*)\}|\[[!^]?(?:[A-Za-z0-9_](?:-[A-Za-z0-9_])?)+-?\]|[^{}[\]])/u.exec(rest);
    if (!token) return undefined;
    const options = token.groups?.options;
    if (options !== undefined && segment.at(-rest.length - 1) === "$") return undefined;
    const values = options === undefined ? [token[0]] : options.split(",");
    if (options === undefined ? !validClass(token[0]) : values.some(value => expandSegment(value) === undefined)) return undefined;
    if (expanded.length * values.length > maxGlobAlternatives) return undefined;
    expanded = expanded.flatMap(prefix => values.map(value => prefix + value));
    rest = rest.slice(token[0].length);
  }
  return expanded;
}

function validClass(token: string): boolean {
  return !token.startsWith("[") || [...token.matchAll(/([A-Za-z0-9_])-([A-Za-z0-9_])/gu)].every(([, low, high]) => low! <= high!);
}
