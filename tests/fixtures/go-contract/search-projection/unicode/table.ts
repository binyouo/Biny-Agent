// 由当前 Node 的 JavaScript 行为算出 search-projection 用到的按码点判定的表。不手写任何码点。
// generate.ts 把它写成 table.json，tests/go-contract.test.ts 核对文件与当前 Node 一致。

export interface UnicodeTable {
  /** String.prototype.trim 去掉的码点，升序。 */
  trimWhitespace: number[];
  /** 正则 \s（带 u 标志和不带都一样）匹配的码点，升序。 */
  regexWhitespace: number[];
  /** [码点, 单独对它调用 toLowerCase 得到的码点序列]，只列结果与原码点不同的，升序。不含代理项。 */
  lowerCase: [number, number[]][];
  /** toLowerCase 的结果取决于前后文字的码点。 */
  contextDependentLowerCase: number[];
  /** [前面的码点, 后面的码点, 中间是 U+03A3 时整串 toLowerCase 的结果]，覆盖词尾 sigma 的各种前后文。 */
  finalSigmaSamples: [number[], number[], number[]][];
  /**
   * 分词用：[起始码点, 结束码点, 类别]，升序，只列类别里有 a 或 c 的码点。
   * 类别是单独对这个码点调用 toLowerCase 后，逐个 UTF-16 码元的归类：a 属于 [a-z0-9_$./-]，c 属于日文和汉字的范围，- 都不属于。
   */
  tokenKinds: [number, number, string][];
}

const asciiToken = /^[a-z0-9_$./-]$/;
const cjkToken = /^[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]$/;
const isSurrogate = (codePoint: number) => codePoint >= 0xd800 && codePoint <= 0xdfff;
const codePoints = (text: string) => [...text].map(character => character.codePointAt(0)!);
const kindOf = (text: string) => Array.from({ length: text.length }, (_value, index) => asciiToken.test(text[index]!) ? "a" : cjkToken.test(text[index]!) ? "c" : "-").join("");

export function buildUnicodeTable(): UnicodeTable {
  const table: UnicodeTable = { trimWhitespace: [], regexWhitespace: [], lowerCase: [], contextDependentLowerCase: [], finalSigmaSamples: [], tokenKinds: [] };
  // 前后文样本：字母、数字、标点、空白、组合符号、汉字、会被忽略的字符和 sigma 自己。
  const neighbours = ["", "a", "A", "1", ".", " ", "\u0307", "中", "\u00ad", "Σ", "a\u0307", "a.", ".a", "\u0307a", "a ", " a", "aΣ"];
  const plain = neighbours.filter(text => !text.includes("Σ"));
  const light = ["", "a", " ", "\u0307"];
  for (let codePoint = 0; codePoint <= 0x10ffff; codePoint += 1) {
    const character = String.fromCodePoint(codePoint);
    if (character.trim() === "") table.trimWhitespace.push(codePoint);
    const matches = /^\s$/u.test(character);
    if (codePoint <= 0xffff && /^\s$/.test(character) !== matches) throw new Error(`\\s differs with the u flag at ${String(codePoint)}`);
    if (matches) table.regexWhitespace.push(codePoint);
    if (isSurrogate(codePoint)) continue;
    const lower = character.toLowerCase();
    if (lower !== character) table.lowerCase.push([codePoint, codePoints(lower)]);
    const kind = kindOf(lower);
    if (cjkToken.test(character) && lower !== character) throw new Error(`Lowercasing changes a CJK token character: ${String(codePoint)}`);
    if (/[ac]/.test(kind)) {
      const last = table.tokenKinds.at(-1);
      if (last && last[1] === codePoint - 1 && last[2] === kind) last[1] = codePoint;
      else table.tokenKinds.push([codePoint, codePoint, kind]);
    }
    // 邻居里不能有 sigma：那样变化的是邻居自己，不是被测的码点。
    // 有小写映射的码点试全部前后文，其余码点只试几种，否则生成一次要二十多秒。
    const around = lower === character ? light : plain;
    if (around.some(before => around.some(after => `${before}${character}${after}`.toLowerCase() !== `${before.toLowerCase()}${lower}${after.toLowerCase()}`))) {
      table.contextDependentLowerCase.push(codePoint);
    }
  }
  for (const before of neighbours) for (const after of neighbours) table.finalSigmaSamples.push([codePoints(before), codePoints(after), codePoints(`${before}Σ${after}`.toLowerCase())]);
  // 分词只看码元属于哪一类。词尾 sigma 无论变成哪个字母都不属于任何一类，所以分词可以逐码点查表，不需要前后文。
  for (const [before, after, lower] of table.finalSigmaSamples) {
    const whole = kindOf(String.fromCodePoint(...lower));
    const separate = kindOf(`${String.fromCodePoint(...before).toLowerCase()}σ${String.fromCodePoint(...after).toLowerCase()}`);
    if (whole !== separate) throw new Error("A context-dependent lowercase result changes token classes.");
  }
  return table;
}

/** 每个条目一行，便于看差异。 */
export function serializeUnicodeTable(table: UnicodeTable): string {
  const list = (items: unknown[]) => items.length ? `[\n${items.map(item => `    ${JSON.stringify(item)}`).join(",\n")}\n  ]` : "[]";
  return `{\n${(Object.keys(table) as (keyof UnicodeTable)[]).map(key => `  ${JSON.stringify(key)}: ${key.endsWith("Whitespace") || key === "contextDependentLowerCase" ? JSON.stringify(table[key]) : list(table[key])}`).join(",\n")}\n}\n`;
}
