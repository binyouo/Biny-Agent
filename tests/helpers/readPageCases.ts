import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** 样例格式见 fixtures/go-contract/read-page/README.txt 第一节。 */
type PlainPart = { text: string } | { base64: string };
export type ContentPart = PlainPart | { repeat: PlainPart; count: number };
export type ReadPageFileKind = "regular" | "hard-link" | "symlink" | "parent-symlink" | "fifo" | "directory" | "missing";
export type ReadPageRequirement = "caseInsensitive" | "normalizationInsensitive" | "unprivileged";
export interface ReadPageParams { startLine: number; lineCount: number }
export interface ReadPageChange { atLine: number; action: "append" | "touch" | "delete" | "replace" }

export interface ReadPageCaseInput {
  file: { kind: ReadPageFileKind; name?: string; mode?: number; content?: ContentPart[] };
  path?: string;
  withoutBase?: true;
  params: ReadPageParams;
  change?: ReadPageChange;
  requires?: ReadPageRequirement[];
  goError?: string;
}

export interface ReadPageResult { content: string; lines: number; hasMore: boolean }
export type ReadPageExpected =
  | ReadPageResult
  | { contentBytes: number; contentSha256: string; lines: number; hasMore: boolean }
  | { error: { code?: string; message: string } };

export interface ReadPageCase extends ReadPageCaseInput {
  name: string;
  expected: ReadPageExpected;
  /** 同一个请求经过 Read 工具并打开 hashline 的结果。Go 不看这个字段。 */
  hashline?: ReadPageExpected;
}

export const text = (value: string): PlainPart => ({ text: value });
export const bytes = (...values: number[]): PlainPart => ({ base64: Buffer.from(values).toString("base64") });
export const repeat = (part: PlainPart, count: number): ContentPart => ({ repeat: part, count });
export const fill = (count: number, character = "x"): ContentPart => repeat(text(character), count);

const plainBytes = (part: PlainPart) => "text" in part ? Buffer.from(part.text, "utf8") : Buffer.from(part.base64, "base64");

export function contentBytes(parts: readonly ContentPart[]): Buffer {
  return Buffer.concat(parts.map(part => {
    if (!("repeat" in part)) return plainBytes(part);
    const unit = plainBytes(part.repeat);
    return Buffer.alloc(unit.length * part.count, unit);
  }));
}

export interface PreparedReadPageCase {
  /** 临时目录的规范路径。 */
  base: string;
  /** 请求里的 path。 */
  path: string;
  bytes: Buffer;
  /** 有 change 的样例：读到每一行时调用，到第 atLine 行动手。 */
  onLine?: (lineNumber: number) => void;
}

/** 在新的临时目录里建出样例的文件，run 结束后删除。 */
export async function withReadPageCase<T>(contract: ReadPageCaseInput, run: (prepared: PreparedReadPageCase) => Promise<T>): Promise<T> {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), "biny-read-page-")));
  try {
    const data = build(base, contract.file);
    const relative = contract.path ?? (contract.file.kind === "parent-symlink" ? "dir/file.txt" : "file.txt");
    // 原样拼接：样例要保留连续的斜杠、点段和结尾的斜杠。
    const requested = contract.withoutBase ? relative : `${base}/${relative}`;
    const { change } = contract;
    const onLine = change && ((lineNumber: number) => { if (lineNumber === change.atLine) applyChange(change.action, requested, data); });
    return await run({ base, path: requested, bytes: data, onLine });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

function build(base: string, { kind, name = "file.txt", mode, content = [] }: ReadPageCaseInput["file"]): Buffer {
  const at = (...segments: string[]) => path.join(base, ...segments);
  const data = contentBytes(content);
  if (kind === "regular") writeFileSync(at(name), data);
  if (kind === "hard-link") {
    writeFileSync(at("target.txt"), data);
    linkSync(at("target.txt"), at("file.txt"));
  }
  if (kind === "symlink") {
    writeFileSync(at("target.txt"), data);
    symlinkSync("target.txt", at("file.txt"));
  }
  if (kind === "parent-symlink") {
    mkdirSync(at("real"));
    writeFileSync(at("real/file.txt"), data);
    symlinkSync("real", at("dir"));
  }
  // Node 没有建命名管道的接口。
  if (kind === "fifo") execFileSync("mkfifo", [at("file.txt")]);
  if (kind === "directory") mkdirSync(at("file.txt"));
  if (mode !== undefined) chmodSync(at(name), mode);
  return data;
}

const changeTime = new Date("2001-09-09T01:46:40Z");

function applyChange(action: ReadPageChange["action"], file: string, data: Buffer): void {
  if (action === "append") appendFileSync(file, "z");
  else if (action === "touch") utimesSync(file, changeTime, changeTime);
  else if (action === "delete") unlinkSync(file);
  else {
    writeFileSync(`${file}.replacement`, data);
    renameSync(`${file}.replacement`, file);
  }
}

let environment: Record<ReadPageRequirement, boolean> | undefined;

/** 当前环境不满足的第一个条件，都满足时是 undefined。 */
export function unmetRequirement(requires: readonly ReadPageRequirement[] = []): ReadPageRequirement | undefined {
  const met = environment ??= probeEnvironment();
  return requires.find(requirement => !met[requirement]);
}

function probeEnvironment(): Record<ReadPageRequirement, boolean> {
  const directory = mkdtempSync(path.join(os.tmpdir(), "biny-read-page-env-"));
  try {
    writeFileSync(path.join(directory, "Case"), "");
    writeFileSync(path.join(directory, "\u00e9"), "");
    return {
      caseInsensitive: existsSync(path.join(directory, "case")),
      normalizationInsensitive: existsSync(path.join(directory, "e\u0301")),
      unprivileged: process.getuid?.() !== 0
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
