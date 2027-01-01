import { execFileSync } from "node:child_process";
import { chmodSync, linkSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { projectSessionsDir } from "../../src/config/paths.js";
import { contentBytes, type ContentPart } from "./readPageCases.js";

/** 样例格式见 fixtures/go-contract/session-summary/README.txt 第一节。 */
export type SummaryFileKind = "regular" | "hard-link" | "symlink" | "fifo" | "directory" | "missing" | "sessions-symlink";
export type SummaryText = string | { bytes: number; sha256: string };
export interface SummaryPosition { line: number; offset: number; length: number }

/** session.summary 的 result，没有 file；很长的文字换成字节数和 SHA-256。 */
export interface SummaryFacts<Text = SummaryText> {
  hasUserMessage: boolean;
  firstUserMessage: Text;
  lastAssistantMessage: Text;
  lastTurnStatus: SummaryPosition | null;
  eventCount: number;
  firstTime: string | null;
  lastTime: string | null;
}

export interface SummaryExpected {
  /** TypeScript 读得出摘要时的结果。Go 接受时必须返回同样的值。 */
  expected?: SummaryFacts;
  /** TypeScript 的摘要里 lastTurnStatus 的 JSON 原文。Go 不看。 */
  turnStatus?: string;
  /** TypeScript 报错时的文字，只到行号为止。 */
  error?: string;
  goError?: string;
}

export interface SummaryVariant extends SummaryExpected { line: string }
export interface SummaryParams { path: string; size: number; directories: Record<SummaryDirectory, { path: string; dev: string; ino: string }> }
export type SummaryDirectory = "workspace" | "global" | "globalSessions" | "sessions";
export interface SummaryChange { afterLine: number; action: "append" | "touch" | "truncate" | "delete" | "replace" | "hard-link" | "symlink" | "replace-sessions" }

export interface SummaryCaseInput {
  file?: { kind: SummaryFileKind; mode?: number };
  content?: ContentPart[];
  variants?: { before: string; after: string; lines: { line: string }[] };
  /** 覆盖请求里的字段，值是 JSON。字符串里的 {base} 换成样例目录。键可以是 directories.sessions.ino 这样的路径。 */
  params?: Record<string, unknown>;
  change?: SummaryChange;
  requires?: "unprivileged"[];
  goError?: string;
}

export interface SummaryCase extends Omit<SummaryCaseInput, "variants">, SummaryExpected {
  name: string;
  variants?: { before: string; after: string; lines: SummaryVariant[] };
}

/** macOS 的 dev_t 是 32 位，按无符号数写，与 read.page 的 Go 实现相同。 */
export const deviceText = (dev: bigint) => String(BigInt.asUintN(process.platform === "darwin" ? 32 : 64, dev));

export interface SummaryStorage {
  base: string;
  workspace: string;
  /** 在会话目录里建出一个新的会话文件，run 结束后删除。 */
  withFile: <T>(contract: Pick<SummaryCaseInput, "file" | "params">, bytes: Buffer, run: (prepared: { session: string; file: string; params: unknown }) => Promise<T>) => Promise<T>;
}

/**
 * 一个临时的工作区和全局目录，期间 BINY_AGENT_DIR 指向它：样例走真正的会话存储。
 * 目录名由 projectSessionsDir 决定，Go 的测试可以用别的名字。
 */
export async function withSummaryStorage<T>(run: (storage: SummaryStorage) => Promise<T>): Promise<T> {
  const base = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "biny-session-summary-")));
  const previous = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = path.join(base, "agent");
  const workspace = path.join(base, "workspace");
  mkdirSync(workspace);
  mkdirSync(path.join(base, "agent"));
  const sessions = projectSessionsDir(workspace);
  mkdirSync(sessions, { recursive: true });
  const moved = `${sessions}-real`;
  let count = 0;
  const identity = (directory: string) => {
    const { dev, ino } = lstatSync(directory, { bigint: true });
    return { path: directory, dev: deviceText(dev), ino: String(ino) };
  };
  try {
    return await run({
      base, workspace,
      withFile: async ({ file: { kind, mode } = { kind: "regular" }, params }, bytes, use) => {
        const session = `s-${String(count += 1)}`;
        const file = path.join(sessions, `${session}.jsonl`);
        const target = path.join(base, "target.jsonl");
        const directories = { workspace: identity(workspace), global: identity(path.join(base, "agent")), globalSessions: identity(path.dirname(sessions)), sessions: identity(sessions) };
        try {
          if (kind === "regular" || kind === "sessions-symlink") writeFileSync(file, bytes);
          if (kind === "hard-link") { writeFileSync(target, bytes); linkSync(target, file); }
          if (kind === "symlink") { writeFileSync(target, bytes); symlinkSync(target, file); }
          if (kind === "fifo") execFileSync("mkfifo", [file]);
          if (kind === "directory") mkdirSync(file);
          if (kind === "sessions-symlink") { renameSync(sessions, moved); symlinkSync(moved, sessions); }
          if (mode !== undefined) chmodSync(file, mode);
          const request: SummaryParams = { path: file, size: bytes.length, directories };
          return await use({ session, file, params: patched(request, params ?? {}, base) });
        } finally {
          if (kind === "sessions-symlink") { rmSync(sessions, { force: true }); renameSync(moved, sessions); }
          rmSync(file, { recursive: true, force: true });
          rmSync(target, { force: true });
        }
      }
    });
  } finally {
    if (previous === undefined) delete process.env.BINY_AGENT_DIR; else process.env.BINY_AGENT_DIR = previous;
    rmSync(base, { recursive: true, force: true });
  }
}

function patched(request: SummaryParams, patch: Record<string, unknown>, base: string): unknown {
  const result = structuredClone(request) as unknown as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch)) {
    const segments = key.split(".");
    const last = segments.pop()!;
    let target = result;
    for (const segment of segments) target = target[segment] as Record<string, unknown>;
    // {file} 和 {sessions} 是没有覆盖时的请求路径和会话目录。
    target[last] = typeof value === "string"
      ? value.replaceAll("{base}", () => base).replaceAll("{file}", () => request.path).replaceAll("{sessions}", () => request.directories.sessions.path)
      : value;
  }
  return result;
}

/** 样例里的每一份会话文件：没有 variants 时就是它自己，否则每一行一份。 */
export function summaryFiles(contract: SummaryCaseInput | SummaryCase): { bytes: Buffer; variant?: number }[] {
  const { variants } = contract;
  if (!variants) return [{ bytes: contentBytes(contract.content ?? []) }];
  return variants.lines.map(({ line }, variant) => ({ bytes: Buffer.from(`${variants.before}${line}\n${variants.after}`, "utf8"), variant }));
}

/** 第 variant 份的预期。variant 自己没有写 expected 时用样例共用的。 */
export function expectedOf(contract: SummaryCase, variant?: number): SummaryExpected {
  if (variant === undefined) return contract;
  const own = contract.variants!.lines[variant]!;
  return { expected: own.error === undefined ? own.expected ?? contract.expected : undefined, turnStatus: own.turnStatus, error: own.error, goError: own.goError };
}
