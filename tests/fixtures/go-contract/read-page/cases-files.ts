// read-page 样例输入：文件形态、路径写法、读的途中文件被改。说明见 README.txt 第一、六、八节。
import { fill, text, type ContentPart, type ReadPageCaseInput, type ReadPageChange, type ReadPageFileKind } from "../../../helpers/readPageCases.js";

const access = "unsupported_file_access";
const binding = "unsupported_file_binding";
const unsupportedPath = "unsupported_path";
const loneSurrogate = "unsupported_lone_surrogate";
const abc: ContentPart[] = [text("a\nb\nc\n")];
const withContent: ReadPageFileKind[] = ["regular", "hard-link", "symlink", "parent-symlink"];

/** 内容是 a、b、c 三行的文件（没有内容的形态除外），读前 5 行。 */
function file(kind: ReadPageFileKind, extra: Partial<ReadPageCaseInput> & { name?: string; mode?: number } = {}): ReadPageCaseInput {
  const { name, mode, ...rest } = extra;
  return { file: { kind, name, mode, content: withContent.includes(kind) ? abc : undefined }, params: { startLine: 1, lineCount: 5 }, ...rest };
}

/** 名字是 name 的普通文件，请求的 path 默认就是这个名字。 */
const named = (name: string, extra: Partial<ReadPageCaseInput> = {}) => file("regular", { name, path: name, ...extra });

export const fileCases: Record<string, ReadPageCaseInput> = {
  // 文件形态
  "file-hard-link": file("hard-link"),
  "file-hard-link-first-line": file("hard-link", { params: { startLine: 1, lineCount: 1 } }),
  "file-hard-link-target": file("hard-link", { path: "target.txt" }),
  "file-symlink": file("symlink", { goError: access }),
  "file-symlink-target": file("symlink", { path: "target.txt" }),
  "file-parent-symlink": file("parent-symlink", { goError: binding }),
  "file-parent-symlink-real-path": file("parent-symlink", { path: "real/file.txt" }),
  "file-fifo": file("fifo", { goError: binding }),
  "file-directory": file("directory", { goError: binding }),
  "file-missing": file("missing", { goError: access }),
  "file-missing-parent": file("missing", { path: "nodir/file.txt", goError: access }),
  "file-under-regular-file": file("regular", { path: "file.txt/x", goError: access }),
  "file-without-read-permission": file("regular", { mode: 0, requires: ["unprivileged"], goError: access }),
  "file-device": file("missing", { path: "/dev/null", withoutBase: true, goError: binding }),
  "file-root-directory": file("missing", { path: "/", withoutBase: true, goError: binding }),
  "file-name-with-spaces-and-unicode": named("\u540d \u5b57 \u{1f600} (1).txt"),
  "file-name-with-replacement-character": named("a\ufffd.txt"),
  "file-name-with-backslash-and-quote": named("a\\b\"c.txt"),

  // 路径写法：不是规范化的绝对路径，Go 不碰文件系统就拒绝。TypeScript 的结果各不相同。
  "path-trailing-slash": file("regular", { path: "file.txt/", goError: unsupportedPath }),
  "path-base-with-trailing-slash": file("missing", { path: "", goError: unsupportedPath }),
  "path-double-slash": file("regular", { path: "/file.txt", goError: unsupportedPath }),
  "path-dot-segment": file("regular", { path: "./file.txt", goError: unsupportedPath }),
  "path-dot-segment-at-end": file("regular", { path: "file.txt/.", goError: unsupportedPath }),
  "path-parent-segment": file("parent-symlink", { path: "real/../real/file.txt", goError: unsupportedPath }),
  "path-parent-segment-through-symlink": file("parent-symlink", { path: "dir/../real/file.txt", goError: unsupportedPath }),
  "path-parent-segment-of-missing-directory": file("regular", { path: "x/../file.txt", goError: unsupportedPath }),
  "path-parent-segment-at-end": file("parent-symlink", { path: "real/file.txt/..", goError: unsupportedPath }),
  "path-relative": file("missing", { path: "biny-read-page-relative.txt", withoutBase: true, goError: unsupportedPath }),
  "path-empty": file("missing", { path: "", withoutBase: true, goError: unsupportedPath }),
  "path-nul": file("missing", { path: "a\u0000b", goError: unsupportedPath }),

  // 单独的代理项：Node 把它编码成 U+FFFD 的字节去打开，Go 字符串保存不了它。
  "path-lone-high-surrogate": named("a\ufffd.txt", { path: "a\ud800.txt", goError: loneSurrogate }),
  "path-lone-low-surrogate-missing": file("missing", { path: "b\udc00.txt", goError: loneSurrogate }),
  "path-reversed-surrogate-pair": file("missing", { path: "\ude00\ud83d.txt", goError: loneSurrogate }),
  "path-surrogate-pair-is-not-lone": named("\u{1f600}.txt"),
  "refusal-order-lone-surrogate-before-path": file("missing", { path: "./a\ud800.txt", goError: loneSurrogate }),

  // 名字的写法与磁盘上不同：系统的 realpath 返回磁盘上的名字，TypeScript 因此报错。
  "path-other-case": named("Case.txt", { path: "case.txt", requires: ["caseInsensitive"], goError: binding }),
  "path-other-normalization": named("\u00e9.txt", { path: "e\u0301.txt", requires: ["normalizationInsensitive"], goError: binding })
};

const fileChange = "unsupported_file_change";
/** a、b、c 三行，读前两行，在第 atLine 行动手。 */
function changed(action: ReadPageChange["action"], atLine: number, goError: string): ReadPageCaseInput {
  return { file: { kind: "regular", content: abc }, params: { startLine: 1, lineCount: 2 }, change: { atLine, action }, goError };
}

export const changeCases: Record<string, ReadPageCaseInput> = {
  // 页还没取满时被改
  "change-append-during-page": changed("append", 1, fileChange),
  "change-touch-during-page": changed("touch", 1, fileChange),
  "change-delete-during-page": changed("delete", 1, access),
  "change-replace-during-page": changed("replace", 1, binding),
  // 页取满的那一行被改：之后不再读，只剩最后一次核对
  "change-append-at-last-line-of-page": changed("append", 2, fileChange),
  "change-touch-at-last-line-of-page": changed("touch", 2, fileChange),
  "change-delete-at-last-line-of-page": changed("delete", 2, access),
  "change-replace-at-last-line-of-page": changed("replace", 2, binding),
  // 改动落在页之后、不在访问范围内的字节上，也算
  "change-append-far-after-page": {
    file: { kind: "regular", content: [text("a\n"), fill(3 * 64 * 1024)] }, params: { startLine: 1, lineCount: 1 }, change: { atLine: 1, action: "append" }, goError: fileChange
  },
  // 在跳过的行上被改
  "change-touch-in-skipped-line": {
    file: { kind: "regular", content: abc }, params: { startLine: 3, lineCount: 1 }, change: { atLine: 1, action: "touch" }, goError: fileChange
  },
  // 读到文件末尾、页没取满时被改
  "change-append-at-last-line-of-file": {
    file: { kind: "regular", content: abc }, params: { startLine: 1, lineCount: 5 }, change: { atLine: 3, action: "append" }, goError: fileChange
  }
};
