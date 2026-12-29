// 用现有 TypeScript 实现生成 workspace-scan 契约样例。在仓库根目录运行：
//   node --expose-internals --import tsx tests/fixtures/go-contract/workspace-scan/generate.ts
// 会重写本目录的全部 *.json。样例说明见 README.txt。
import { readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { scanWorkspace, type WorkspaceScanRequest, type WorkspaceScanResult } from "../../../../src/workspace/workspaceScan.js";
import { withWorkspaceTree, type TreeEntry } from "../../../helpers/workspaceTree.js";

// path.matchesGlob 是否忽略大小写由系统决定，不能传参。样例要覆盖两种情况，因此换成它内部的匹配器。
const { createMatcher } = createRequire(import.meta.url)("internal/fs/glob") as { createMatcher: (glob: string, options: { nocase: boolean; platform: string }) => { match: (file: string) => boolean } };
async function scan(request: WorkspaceScanRequest, nocase: boolean): Promise<WorkspaceScanResult> {
  path.matchesGlob = (file, pattern) => createMatcher(pattern, { nocase, platform: "posix" }).match(file);
  return await scanWorkspace(request);
}

interface Case {
  tree: TreeEntry[];
  params?: Partial<Omit<WorkspaceScanRequest, "root">> & { globIgnoreCase?: boolean };
  goError?: string;
}

const files = (...paths: string[]): TreeEntry[] => paths.map(file => ({ path: file, type: "file" }));
const directories = (...paths: string[]): TreeEntry[] => paths.map(directory => ({ path: directory, type: "directory" }));
const symlink = (from: string, target: string): TreeEntry => ({ path: from, type: "symlink", target });
const glob = (pattern: string, ...paths: string[]): Case => ({ tree: files(...paths), params: { glob: pattern } });
const refused = (pattern: string, ...paths: string[]): Case => ({ ...glob(pattern, ...paths), goError: "unsupported_glob" });

const credentialFiles = [".env", ".env.local", ".env.", "config.json", "config.json.bak", ".envrc", ".git-credentials", ".npmrc", ".pypirc", ".netrc"];
const credentialDirectories = [".biny", ".agent", ".ssh", ".aws", ".azure", ".direnv", ".gnupg"];
const pages = files("a.txt", "b/1.txt", "b/2.txt", "b/3/x.txt", "b/4.txt", "b.txt", "c/1.txt", "d.txt");
const projectTree = files(".editorconfig", ".github/workflows/ci.yml", "src/x/.eslintrc", "src/.prettierrc", "src/index.ts", "src/x/main.ts", "packages/ui/src/.eslintrc.json", "packages/ui/src/view/.keep", "packages/ui/src/view/list.ts", "packages/ui/.gitignore");

const cases: Record<string, Case> = {
  // 遍历、排序和软链
  "empty-root": { tree: [] },
  "empty-directories": { tree: directories("a", "b/c") },
  "dot-files-and-directories": { tree: files(".hidden", ".config/a.txt", "src/.b/c.txt", "src/a.txt", "...", "..a") },
  "directory-sorts-with-slash": { tree: files("a/x", "a.b", "a-b", "a0", "ab", "a b", "b.d/x", "b/x", "b0/x") },
  "utf16-order": { tree: files("\u{1f600}.txt", "\ue000.txt", "\uff01.txt", "\u4e2d.txt", "z.txt", "d/\u{1f600}/x", "d/\ue000/x") },
  "utf16-order-limit": { tree: files("\u{1f600}/x", "\ue000/x", "z"), params: { limit: 2 } },
  "unusual-names": { tree: files("line\nbreak", "tab\tname", " leading", "trailing ", "quote\"<&>", "\u2028", "\ufffd", "[a]", "{a,b}", "*") },
  "symlinks-are-skipped": { tree: [...files("real/a.txt", "b.txt"), symlink("inside-directory", "real"), symlink("inside-file", "b.txt"), symlink("outside-directory", "../outside"), symlink("outside-file", "../outside/secret.txt"), symlink("dangling", "missing"), symlink("real/loop", "..")] },
  "symlinks-do-not-count-toward-limit": { tree: [symlink("a", "c"), symlink("b", "../outside"), ...files("c", "d", "e")], params: { limit: 2 } },

  // 忽略规则和凭据规则
  "ignored-names": { tree: files("node_modules/a.js", "src/node_modules/b.js", "src/node_modules.txt", "src/xnode_modules/c.js", "src/a.js", "dist", "out/dist/a"), params: { ignore: ["node_modules", "dist"] } },
  "ignore-is-exact": { tree: files("src/a.js", "src/b.js", "Build/a", "x.log", "a b/c"), params: { ignore: ["src/a.js", "*.log", "build", "", "b", "./src", "src/"] } },
  "ignore-splits-backslash": { tree: files("keep\\dist", "dist\\a", "a\\distx", "d\\dist\\e/f", "ok\\name"), params: { ignore: ["dist"] } },
  "ignored-relative-names-do-not-count": { tree: files("a/skip", "b", "c", "skip"), params: { ignore: ["skip"], limit: 2 } },
  "credential-files": { tree: files(...credentialFiles, ...credentialFiles.map(name => `sub/${name}`), "sub/ok.txt") },
  "credential-directories": { tree: files(...credentialDirectories.map(name => `${name}/a.txt`), ...credentialDirectories.map(name => `sub/${name}/b/c.txt`), "sub/ok.txt") },
  "credential-names-swap-kind": { tree: [...files(...credentialFiles.map(name => `${name}/a.txt`)), ...files(...credentialDirectories.map(name => `sub/${name}`))] },
  "credential-near-misses": { tree: files(".environment", ".env-local", "a.env", "env", "config.jsonc", "xconfig.json", "config.json5/a", ".npmrc.bak", ".netrc2", ".sshx/a", "ssh/a", ".aws.d/a", ".envrc.local", ".agents/a", ".ENV", "Config.json", ".SSH/a") },
  "credential-names-split-backslash": { tree: files("a\\.env", ".ssh\\key", "a\\.aws\\b", ".env\\", ".env\\a", "config.json\\a", "a\\config.json.x", ".\\b") },
  "credential-glob-does-not-reveal": glob(".env", ".env", "a"),

  // limit
  "limit-exact": { tree: pages, params: { limit: 8 } },
  "limit-exceeded-by-one": { tree: pages, params: { limit: 7 } },
  "limit-one": { tree: pages, params: { limit: 1 } },
  "limit-inside-directory": { tree: pages, params: { limit: 4 } },
  "limit-counts-matches-only": { tree: files("a.md", "b.txt", "c.md", "d.txt", "e.md"), params: { limit: 2, glob: "*.md" } },

  // cursor
  "cursor-at-file": { tree: pages, params: { cursor: "b.txt" } },
  "cursor-inside-directory": { tree: pages, params: { cursor: "b/2.txt" } },
  "cursor-inside-nested-directory": { tree: pages, params: { cursor: "b/3/x.txt", limit: 2 } },
  "cursor-between-entries": { tree: pages, params: { cursor: "b/2.zzz" } },
  "cursor-is-directory-name": { tree: pages, params: { cursor: "b" } },
  "cursor-is-directory-with-slash": { tree: pages, params: { cursor: "b/" } },
  "cursor-before-everything": { tree: pages, params: { cursor: "!" } },
  "cursor-after-everything": { tree: pages, params: { cursor: "zzz" } },
  "cursor-utf16-order": { tree: files("\u{1f600}", "\ue000", "\uff01/x", "z"), params: { cursor: "\u{1f600}" } },
  "cursor-utf16-order-directory": { tree: files("\u{1f600}/x", "\ue000/x", "z"), params: { cursor: "\ue000/x" } },
  "cursor-with-glob-and-root": { tree: files("a/1.md", "b/1.md", "b/2.txt", "b/3.md", "b/c/4.md", "c/5.md"), params: { relativeRoot: "b", glob: "**/*.md", cursor: "b/1.md" } },
  "cursor-lone-surrogate": { tree: files("a", "\u{1f600}", "\ue000"), params: { cursor: "\ud83d" }, goError: "unsupported_lone_surrogate" },
  "ignore-lone-surrogate": { tree: files("\ufffd", "a"), params: { ignore: ["\ud800"] }, goError: "unsupported_lone_surrogate" },

  // relativeRoot
  "root-scoped": { tree: files("a/x", "scope/a/x", "scope/t/1", "scope/t/n/2", "scope/t-other/x", "scope/t.txt", "scope-other/x", "z/x"), params: { relativeRoot: "scope/t" } },
  "root-is-file": { tree: files("scope/a.txt", "scope/a.txt.bak", "scope/b.txt"), params: { relativeRoot: "scope/a.txt" } },
  "root-is-missing": { tree: files("scope/a.txt"), params: { relativeRoot: "scope/missing/deeper" } },
  "root-is-symlink": { tree: [...files("real/a.txt"), symlink("link", "real")], params: { relativeRoot: "link" } },
  "root-scoped-glob-stays-workspace-relative": { tree: files("scope/n/a.txt", "scope/a.txt", "n/a.txt"), params: { relativeRoot: "scope", glob: "n/*.txt" } },

  // glob 子集
  "glob-literal": glob("src/a.txt", "src/a.txt", "src/a.txtx", "src/b.txt", "a.txt", "x/src/a.txt"),
  "glob-literal-punctuation": glob("a (1)/b+c@d!e$f,g#h~i.txt", "a (1)/b+c@d!e$f,g#h~i.txt", "a (1)/bc.txt"),
  "glob-leading-bang-and-hash": glob("!a/#*", "!a/#b", "!a/b", "b/#b"),
  "glob-literal-unicode": glob("\u4e2d\u6587/\u{1f600}/*.md", "\u4e2d\u6587/\u{1f600}/a.md", "\u4e2d\u6587/a.md"),
  "glob-star": glob("*", "a", "b.txt", ".hidden", "d/e", "\u{1f600}", "line\nbreak"),
  "glob-star-suffix": glob("*.ts", "a.ts", ".ts", ".a.ts", "a.tsx", "a.d.ts", "d/a.ts", "line\nbreak.ts"),
  "glob-star-middle": glob("a*b*c", "abc", "a1b2c", "abcbc", "acb", "ab", "a/b/c"),
  "glob-star-dot-star": glob("*.*", "a.b", "a", ".a.b", "a."),
  "glob-dot-star": glob(".*", ".a", "..a", "a", ".b/c"),
  "glob-dot-directory": glob(".*/*", ".a/b", ".a/.b", "a/b"),
  "glob-star-is-one-segment": glob("src/*/a", "src/a", "src/b/a", "src/b/c/a", "src/.b/a"),
  "glob-question": glob("a?", "a", "ab", "a.", "abc", "a\u4e2d", "a\u{1f600}"),
  "glob-question-skips-leading-dot": glob("?a", ".a", "ba", "a"),
  "glob-question-emoji": glob("?", "\u{1f600}", "\u4e2d", "a"),
  "glob-two-questions-emoji": glob("??", "\u{1f600}", "\u4e2d", "ab", ".b"),
  "glob-globstar": glob("**", "a", "b/c", ".d", "b/.e", ".f/g"),
  "glob-globstar-suffix": glob("a/**", "a/b", "a/d/c", "a/.b", "b", "ab/c"),
  "glob-globstar-suffix-is-not-the-name": glob("a/**", "a"),
  "glob-globstar-prefix": glob("**/c", "c", "a/c", "a/b/c", "a/.b/c", ".c/c", "a/xc"),
  "glob-globstar-middle": glob("a/**/c", "a/c", "a/b/c", "a/b/d/c", "a/.b/c", "b/a/c"),
  "glob-globstar-twice": glob("**/b/**/d", "b/d", "a/b/c/d", "a/b/b/d", "a/d", "a/b/.c/d", "b/b/b"),
  "glob-globstar-both-ends": glob("**/b/**", "x/b", "b/c", "a/b/c/d", "a/b/.c", "c"),
  "glob-globstar-explicit-dot": glob("**/.h/**", ".h/a", "a/.h/b", "a/.h/.b", ".g/.h/a"),
  // 两个 ** 时，第二个之后的名字都不能以点开头；只有一个 ** 时可以。
  "glob-globstar-twice-dot-literal": glob("**/a/**/.a", "a/a/.a", "a/.a", "a/b/a/.a"),
  "glob-globstar-once-dot-literal": glob("a/**/.a", "a/a/.a", "a/.a", "a/b/a/.a", "a/.b/.a"),
  "glob-globstar-twice-dot-star": glob("**/*/**/.*", "a/a/.a", "a/.a", ".a"),
  "glob-globstar-once-dot-star": glob("*/**/.*", "a/a/.a", "a/.a", ".a"),
  "glob-globstar-twice-after-literal-dot": glob("a/**/a/**/.x", "a/a/a/a/.x", "a/a/.x"),
  "glob-globstar-once-after-literal-dot": glob("a/**/a/.x", "a/a/a/a/.x", "a/a/.x", "a/.x"),
  "glob-globstar-twice-dot-directory-after": glob("**/src/**/.github/*", "src/.github/w", "src/x/.github/w"),
  "glob-globstar-twice-dot-directory-before": glob("**/.github/**/*.yml", ".github/workflows/ci.yml", "pkg/.github/a.yml", "pkg/.github/x/.b.yml", "pkg/.github/.x/c.yml"),
  "glob-globstar-twice-dot-option": glob("**/a/**/{.c,d}", "a/.c", "a/d", "x/a/y/d", "x/a/y/.c"),
  "glob-globstar-twice-project-dot-files": { tree: projectTree, params: { glob: "**/src/**/.*" } },
  "glob-globstar-once-project-dot-files": { tree: projectTree, params: { glob: "packages/**/.*" } },
  "glob-globstar-twice-project-files": { tree: projectTree, params: { glob: "**/src/**/*.ts" } },
  "glob-globstar-star": glob("**/*.ts", "a.ts", "b/a.ts", "b/.a.ts", ".b/a.ts", "b/c/d.ts"),
  "glob-class": glob("[ab].txt", "a.txt", "b.txt", "c.txt", "ab.txt"),
  "glob-class-range": glob("f[a-c0-2_-]", "fa", "fc", "fd", "f0", "f3", "f_", "f-", "f"),
  "glob-class-negated": glob("[!ab]x", "ax", "cx", ".x", "\u4e2dx", "\u{1f600}x"),
  "glob-class-negated-caret": glob("a[^b-d]", "ab", "ae", "a.", "a\u4e2d"),
  "glob-class-single": glob("[a][b]c", "abc", "[a][b]c", "bbc"),
  "glob-class-crosses-case-gap": glob("x[Z-a]", "x_", "x^", "x0"),
  "glob-braces": glob("*.{ts,js}", "a.ts", "a.js", "a.tsx", "a.{ts,js}"),
  "glob-braces-empty-option": glob("a{,b,.c}", "a", "ab", "a.c", "a{,b,.c}"),
  "glob-braces-with-patterns": glob("{src,t?st}/{[ab]*,z}", "src/a1", "src/c", "test/z", "tst/z", "test/b"),
  "glob-braces-make-dot": glob("{.,a}b*", ".b1", "ab1", "b1"),
  "glob-braces-and-globstar": glob("{a,b}/**/*.{x,y}", "a/1.x", "b/c/2.y", "c/3.x", "a/.d/4.x"),
  "glob-braces-dots-are-not-a-range": glob("{1..3,a}", "1..3", "a", "2"),
  "glob-no-match": glob("*.none", "a.txt", "b/c.txt"),
  "glob-file-name-with-backslash": glob("a*", "a\\b", "a/b", "a1"),
  "glob-most-alternatives": glob("{a,b}".repeat(8), "abababab", "aaaaaaaa", "aaaaaaa", "aaaaaaac"),
  "glob-longest": glob("*".padEnd(1_024, "a"), "a", "aa"),
  "glob-many-stars": glob("a*a*a*a*b", "a".repeat(40), `${"a".repeat(40)}b`, "aaab", "aaaab"),

  // 大小写。同一棵树各生成一次。
  ...Object.fromEntries([true, false].flatMap(globIgnoreCase => Object.entries({
    "star-suffix": "*/*.ts", "literal": "src/a.ts", "literal-segment": "src/*", "class": "Lib/[c-d]?.ts", "negated-class": "Lib/[!c]*", "single-class": "Lib/[c]x.ts", "braces": "{src,lib}/{a,b}*"
  }).map(([name, pattern]): [string, Case] => [`glob-case-${globIgnoreCase ? "ignored" : "sensitive"}-${name}`, {
    tree: files("src/A.ts", "src/b.TS", "src/a1.ts", "Lib/Cx.ts", "Lib/dy.ts", "Lib/B.md"), params: { glob: pattern, globIgnoreCase }
  }]))),

  // Go 必须拒绝的 glob
  "refused-extglob-plus": refused("+(a)", "a", "aa", "+(a)"),
  "refused-extglob-star": refused("*(a)", "a", "aa"),
  "refused-extglob-question": refused("b?(a)", "b", "ba", "bca"),
  "refused-extglob-at": refused("@(a|b)", "a", "b", "c"),
  "refused-extglob-bang": refused("!(a)", "a", "b"),
  "refused-extglob-from-braces": refused("{+,@}(a)", "a", "aa"),
  "refused-backslash": refused("a\\b", "a/b", "a\\b"),
  "refused-backslash-escape": refused("\\*", "*", "a"),
  "refused-brace-number-range": refused("a{1..3}", "a1", "a2", "a4"),
  "refused-brace-letter-range": refused("{a..c}", "a", "b", "d"),
  "refused-brace-nested": refused("a{b,c{d,e}}", "ab", "acd", "ac"),
  "refused-brace-with-slash": refused("{a/b,c}", "a/b", "c", "b"),
  "refused-brace-with-globstar": refused("{**,b}/c", "a/c", "b/c", "c"),
  "refused-brace-without-comma": refused("{a}", "a", "{a}"),
  "refused-brace-unclosed": refused("{a,b", "a", "{a,b"),
  "refused-brace-unopened": refused("a}", "a", "a}"),
  "refused-brace-after-dollar": refused("${a,b}", "$a", "${a,b}"),
  "refused-brace-empty-segment": refused("{,a}/b", "b", "a/b"),
  "refused-posix-class": refused("[[:alpha:]]", "a", "1"),
  "refused-class-unclosed": refused("[a", "a", "[a"),
  "refused-class-unopened": refused("a]", "a", "a]"),
  "refused-class-empty": refused("[]", "a", "[]"),
  "refused-class-bracket-first": refused("[]a]", "]", "a"),
  "refused-class-reversed": refused("[z-a]", "a", "z"),
  "refused-class-punctuation": refused("[.]a", ".a", "a"),
  "refused-class-leading-dash": refused("[-a]", "-", "a"),
  "refused-class-double-range": refused("[a-c-e]", "b", "d", "e", "-"),
  "refused-class-spans-slash": refused("[a/b]", "a", "[a/b]"),
  "refused-unicode-with-question": refused("\u4e2d?", "\u4e2da", "\u4e2d"),
  "refused-unicode-in-class": refused("[\u4e2d]", "\u4e2d", "a"),
  "refused-unicode-with-star": refused("\u4e2d*", "\u4e2da", "a"),
  "refused-unicode-with-braces": refused("{\u4e2d,a}", "\u4e2d", "a"),
  "refused-control-character": refused("a\nb", "a\nb", "ab"),
  "refused-globstar-inside-segment": refused("a**b", "ab", "acb", "a/b"),
  "refused-three-stars": refused("a/***", "a/b", "a/d/c"),
  "refused-adjacent-globstars": refused("**/**/a", "a", "b/a"),
  "refused-leading-slash": refused("/a", "a"),
  "refused-trailing-slash": refused("a/", "a/b"),
  "refused-double-slash": refused("a//b", "a/b"),
  "refused-dot-segment": refused("./a", "a"),
  "refused-dot-segment-middle": refused("a/./b", "a/b"),
  "refused-parent-segment": refused("a/../b", "b", "a/b"),
  "refused-too-many-alternatives": refused("{a,b}".repeat(9), "ababababa", "a"),
  "refused-too-many-globstars": refused("**/a/**/a/**", "a/a/b", "a/b/a/c", "a/d"),
  "refused-three-globstars-miss-matches": refused("**/a/b/**/c/**/d", "a/b/c/d", "a/b/x/c/d", "a/b/x/y/c/d"),
  "refused-too-long": refused("*".padEnd(1_025, "a"), "a")
};

const directory = path.dirname(fileURLToPath(import.meta.url));
for (const file of readdirSync(directory)) if (file.endsWith(".json")) rmSync(path.join(directory, file));
for (const [name, { tree, params = {}, goError }] of Object.entries(cases)) {
  const names = tree.map(entry => entry.path.toLowerCase());
  if (new Set(names).size !== names.length) throw new Error(`${name}: paths differ only by case`);
  if (tree.some(entry => entry.path.normalize("NFC") !== entry.path || entry.path.normalize("NFD") !== entry.path)) throw new Error(`${name}: a path has several normalization forms`);
  const { globIgnoreCase = false, ...rest } = params;
  const request = { ignore: [], limit: 100, relativeRoot: ".", ...rest };
  const [expected, other] = await withWorkspaceTree(tree, async root => [await scan({ root, ...request }, globIgnoreCase), await scan({ root, ...request }, !globIgnoreCase)]);
  const contract = { name, tree, params: { ...request, globIgnoreCase }, expected, goError, caseMatters: isDeepStrictEqual(expected, other) ? undefined : true };
  writeFileSync(path.join(directory, `${name}.json`), `${JSON.stringify(contract, null, 2)}\n`);
}
console.log(`Wrote ${String(Object.keys(cases).length)} workspace-scan cases.`);
