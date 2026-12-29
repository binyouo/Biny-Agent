/** 固定种子的随机数（mulberry32）。不用线性同余：它的低位有规律，会让某些组合永远不出现。 */
export function seededRandom(seed: number): (limit: number) => number {
  let state = seed;
  return limit => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return Math.floor(((value ^ (value >>> 14)) >>> 0) / 2 ** 32 * limit);
  };
}

// 名字的种类少，随机的 glob 才经常匹配得上。U+212A 是开尔文符号，U+017F 是长 s，大小写折叠时容易出错。
const names = ["a", "b", "A", "k", "s\u212a", "\u212a", "ak", "a.k", "a.\u212a", "ka", "\u212aa", "\u017f", "ab", "aB", "a.b", "_", "a-1", "\u4e2d", "\u{1f600}", "a\nb", "a\\b", "(a)", ".a", ".b", ".k", ".\u212a", ".ab", "..a", ".A"];
const pieces = ["*", "*", "?", "a", "b", "k", "K", "A", "s", ".", "_", "-", "1", "(", ")", "[a]", "[k]", "[K]", "[ab]", "[a-k]", "[!a]", "[^k]", "[!A-K]", "[Z-a]", "[a_-]", "{a,b}", "{,k}", "{.,a}", "{*,.a}", "{?,[k]}", "{k,.}"];

export type Random = ReturnType<typeof seededRandom>;
const pick = <T>(random: Random, values: readonly T[]): T => values[random(values.length)]!;

export function randomPath(random: Random): string {
  return Array.from({ length: 1 + random(5) }, () => pick(random, names)).join("/");
}

/** 一半由已有路径变形得到，容易匹配；一半完全随机。结果不一定在 Go 支持的子集内。 */
export function randomGlob(random: Random, paths: readonly string[]): string {
  if (random(2)) return Array.from({ length: 1 + random(6) }, () => random(3) ? randomSegment(random) : "**").join("/");
  const segments = pick(random, paths).split("/").flatMap(name => {
    switch (random(8)) {
      case 0: case 1: return ["**"];
      case 2: return ["**", loosen(random, name)];
      case 3: return [name];
      default: return [loosen(random, name)];
    }
  });
  return segments.filter((segment, index) => segment !== "**" || segments[index - 1] !== "**").join("/");
}

function randomSegment(random: Random): string {
  return Array.from({ length: 1 + random(3) }, () => pick(random, pieces)).join("");
}

/** 把名字里的一部分字符换成能匹配它的写法。 */
function loosen(random: Random, name: string): string {
  return Array.from(name, (character, index) => {
    if (index === 0 && character === ".") return random(8) ? "." : pick(random, ["?", "*", "{.,a}"]);
    const letter = character === "\u212a" ? "k" : character;
    if (!/^[A-Za-z0-9_]$/u.test(letter)) return pick(random, ["*", "?", character]);
    return pick(random, [letter, letter, letter.toUpperCase(), "*", "?", `[${letter}]`, `[${letter}_]`, "[!z]", `{${letter},z}`, `{[${letter}],}`]);
  }).join("");
}
