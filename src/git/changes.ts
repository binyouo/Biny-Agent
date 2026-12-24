import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { gitUserEnvironment } from "../tools/git/environment.js";
import { programPath } from "../utils/programs.js";

const execFileAsync = promisify(execFile);
const untrackedFileLimit = 300;
const untrackedSizeLimit = 1024 * 1024;

export interface GitChanges {
  /** 分离 HEAD 时为空。 */
  branch: string;
  files: number;
  added: number;
  removed: number;
  /** 本地有、任何远端都没有的提交数。 */
  unpushed: number;
  /** 相对默认分支多出的提交数，默认分支未知时等于 unpushed。 */
  commits: number;
  hasRemote: boolean;
  /** 当前就在默认分支上，不能为它创建 PR。 */
  onDefault: boolean;
}

async function git(cwd: string, args: string[]): Promise<string> {
  return (await execFileAsync(programPath("git"), ["--no-pager", "--no-optional-locks", "-c", "core.fsmonitor=false", ...args],
    { cwd, env: gitUserEnvironment(), timeout: 10_000, maxBuffer: 16 * 1024 * 1024 })).stdout;
}

const count = async (cwd: string, args: string[]): Promise<number> => Number(await git(cwd, ["rev-list", "--count", ...args]).catch(() => "0")) || 0;

/** 读取一个检出目录的改动规模和推送情况，不修改仓库。目录不是 Git 仓库时返回 undefined。 */
export async function readGitChanges(cwd: string): Promise<GitChanges | undefined> {
  let status: string;
  try {
    status = await git(cwd, ["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all", "--no-renames", "--ignore-submodules=all"]);
  } catch (error) {
    if (/not a git repository/iu.test(String((error as { stderr?: unknown }).stderr))) return undefined;
    throw error;
  }
  const entries = status.split("\0").filter(Boolean);
  const head = entries.find((entry) => entry.startsWith("# branch.head "))?.slice("# branch.head ".length) ?? "";
  const branch = head === "(detached)" ? "" : head;
  const changed = entries.filter((entry) => !entry.startsWith("# "));
  const untracked = changed.filter((entry) => entry.startsWith("? ")).map((entry) => entry.slice(2));
  const [numstat, remotes, origin, lines] = await Promise.all([
    // 还没有提交的仓库没有 HEAD，只统计未跟踪文件。
    changed.length ? git(cwd, ["diff", "HEAD", "--numstat", "-z", "--no-renames", "--no-ext-diff", "--ignore-submodules=all"]).catch(() => "") : "",
    git(cwd, ["remote"]),
    git(cwd, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]).catch(() => ""),
    untrackedLines(cwd, untracked)
  ]);
  let added = lines, removed = 0;
  for (const row of numstat.split("\0")) {
    const [plus, minus] = row.split("\t", 2);
    // 二进制文件的行数是「-」。
    added += Number(plus) || 0;
    removed += Number(minus) || 0;
  }
  const hasRemote = remotes.trim() !== "";
  const unpushed = hasRemote ? await count(cwd, ["HEAD", "--not", "--remotes"]) : 0;
  const defaultRef = origin.trim();
  return {
    branch, files: changed.length, added, removed, unpushed, hasRemote,
    commits: defaultRef ? await count(cwd, [`${defaultRef}..HEAD`]) : unpushed,
    // 克隆时没有记下远端默认分支的仓库，按惯用名称判断。
    onDefault: defaultRef ? defaultRef === `origin/${branch}` : branch === "main" || branch === "master"
  };
}

/** 未跟踪文件不在 diff 里，按行数计入新增。数量和大小有上限，避免误加的产物目录拖慢界面。 */
async function untrackedLines(cwd: string, files: string[]): Promise<number> {
  let total = 0;
  for (const file of files.slice(0, untrackedFileLimit)) {
    const target = path.join(cwd, file);
    const stat = await fs.lstat(target).catch(() => undefined);
    if (!stat?.isFile() || stat.size === 0 || stat.size > untrackedSizeLimit) continue;
    const body = await fs.readFile(target).catch(() => undefined);
    if (!body || body.subarray(0, 8000).includes(0)) continue;
    for (const byte of body) if (byte === 10) total += 1;
    if (body.at(-1) !== 10) total += 1;
  }
  return total;
}
