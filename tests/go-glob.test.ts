import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { isGoGlob } from "../src/runtime/goBackend/goGlob.js";
import { randomGlob, randomPath, seededRandom } from "./helpers/globCases.js";

const ignoreCase = path.matchesGlob("A", "a*");

// Go 按这些规则实现，依据是 path.matchesGlob 的实际行为。Node 升级后行为改变时，这里先失败。
test("两个 ** 时，第二个之后的名字都不能以点开头；一个 ** 时可以", () => {
  for (const [glob, file, expected] of [
    ["**/a/**/.a", "a/a/.a", false], ["**/a/**/.a", "a/.a", false], ["a/**/.a", "a/a/.a", true], ["**/a/.a", "a/a/.a", true],
    ["**/*/**/.*", "a/a/.a", false], ["*/**/.*", "a/a/.a", true], ["**/.*", "a/a/.a", true],
    ["a/**/a/**/.x", "a/a/a/a/.x", false], ["a/**/a/.x", "a/a/a/a/.x", true],
    ["**/src/**/.*", "src/x/.eslintrc", false], ["src/**/.*", "src/x/.eslintrc", true],
    ["**/src/**/.github/w", "src/.github/w", false], ["src/**/.github/w", "src/.github/w", true],
    ["**/.github/**/w", "x/.github/y/w", true], ["**/.github/**", ".github/w", true], [".a/**/b/**/c", ".a/b/c", true],
    ["**/a/**/{.c,d}", "a/.c", false], ["**/a/**/{.c,d}", "a/d", true]
  ] as const) {
    assert.equal(isGoGlob(glob), true, glob);
    assert.equal(path.matchesGlob(file, glob), expected, `${glob} ${file}`);
  }
});

test("三个以上 ** 时 Node 会漏掉路径，不交给 Go", () => {
  assert.equal(path.matchesGlob("a/b/c/d", "**/a/b/**/c/**/d"), false, "Node 修好之后可以重新考虑放宽上限");
  assert.equal(path.matchesGlob("a/b/x/c/d", "**/a/b/**/c/**/d"), true);
  assert.deepEqual(["**/a/**", "**/a/**/b/**", "**/a/b/**/c/**/d"].map(isGoGlob), [true, false, false]);
});

test("忽略大小写时，只有 * 或 ? 后面全是普通字符的段把开尔文符号当作 k", () => {
  const kelvin = "\u212a";
  for (const [glob, file, folds] of [
    ["*k", `s${kelvin}`, true], ["?k", `s${kelvin}`, true], ["*ka", `${kelvin}a`, true], ["?{k,z}", `s${kelvin}`, true],
    ["?[k]", `s${kelvin}`, false], ["*[k]", `s${kelvin}`, false], ["*k[a]", `${kelvin}a`, false], ["?{[k],z}", `s${kelvin}`, false],
    ["a*k", `a${kelvin}`, false], ["?k?", `s${kelvin}a`, false], ["[k]*", `${kelvin}a`, false], ["k", kelvin, false]
  ] as const) {
    assert.equal(isGoGlob(glob), true, glob);
    assert.equal(path.matchesGlob(file, glob), folds && ignoreCase, `${glob} ${file}`);
  }
  // 对照：普通的大写 K 在这些写法里都按系统的大小写规则处理。
  for (const [glob, file] of [["?[k]", "sK"], ["*[k]", "sK"], ["*k[a]", "Ka"], ["a*k", "aK"]] as const) assert.equal(path.matchesGlob(file, glob), ignoreCase, `${glob} ${file}`);
  assert.equal(path.matchesGlob(kelvin, "[!k]"), true);
});

// 契约测试用同一个生成器核对真实的 Go。这里不需要 Go，只保证它确实生成了容易出错的组合。
test("随机 glob 生成器覆盖容易出错的组合，并且可以重现", () => {
  const generate = () => {
    const random = seededRandom(1);
    const paths = Array.from({ length: 150 }, () => randomPath(random));
    return { paths, globs: Array.from({ length: 6_000 }, () => randomGlob(random, paths)) };
  };
  const { paths, globs } = generate();
  assert.deepEqual(generate().globs, globs);
  const supported = globs.filter(isGoGlob);
  const twice = (glob: string) => glob.split("/").filter(segment => segment === "**").length === 2;
  for (const [name, covers] of Object.entries({
    "两个 **": twice,
    "两个 ** 之后有点开头的段": (glob: string) => twice(glob) && /\*\*\/(?!.*\*\*)(?:.*\/)?\./u.test(glob),
    "点开头的段": (glob: string) => /(?:^|\/)\./u.test(glob),
    "字符类": (glob: string) => glob.includes("["),
    "通配后面的单字符类": (glob: string) => /[*?]\[k\]/iu.test(glob),
    "花括号": (glob: string) => glob.includes("{"),
    "匹配到带开尔文符号的路径": (glob: string) => paths.some(file => file.includes("\u212a") && path.matchesGlob(file, glob))
  })) {
    const count = supported.filter(covers).length;
    assert.ok(count >= 20, `${name}：${String(count)}`);
  }
  assert.ok(globs.length - supported.length >= 20, "也要生成子集之外的写法");
});
