import { randomUUID } from "node:crypto";
import { existsSync, promises as fs } from "node:fs";
import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { gitUserEnvironment } from "../../tools/git/environment.js";
import { listSessionCatalog, readSessionCatalogRecord } from "../../session/catalog.js";
import { agentDir, listSessionFiles } from "../../session/store.js";
import type { RuntimeHostFactoryOptions } from "./types.js";
import { isAlreadyExists, isNotFound, moveIntoPlace } from "../../utils/fs.js";
import { programPath } from "../../utils/programs.js";

const execFileAsync = promisify(execFile);
const registryVersion = 1 as const;
const worktreeDirectoryName = "worktrees";
const worktreePrefix = "wt-";
const mutationTails = new Map<string, Promise<void>>();

export type WorktreeLifecycleStatus = "active" | "merged" | "conflicted" | "orphaned" | "kept";

export interface WorktreeRecord {
  version: typeof registryVersion;
  sessionId: string;
  worktreePath: string;
  branch: string;
  baseBranch: string;
  baseCommit: string;
  createdAt: string;
  status: WorktreeLifecycleStatus;
  mergeStrategy?: "merge" | "squash";
  mergedCommit?: string;
  mergedSourceCommit?: string;
  taskRunId?: string;
  sourceRoot?: string;
  cleanupError?: string;
}

export interface WorktreeMergeResult {
  record: WorktreeRecord;
  cleanup: {
    status: "not-requested" | "completed" | "failed";
    error?: string;
  };
}

/** 目录还在，但不能合并或清理：Git 读不了它，或者它已经不在登记的分支上。 */
export type WorktreeProblem = "unreadable" | "off-branch";

export interface WorktreeStatusView extends WorktreeRecord {
  exists: boolean;
  dirty: boolean;
  mergedIntoBase: boolean;
  /** 分支还停在创建时的提交。这时 mergedIntoBase 也为真，但没有内容合并过。 */
  unchanged: boolean;
  problem?: WorktreeProblem;
}

export interface WorktreeReconcileResult {
  available: boolean;
  records: WorktreeRecord[];
  removed: string[];
  orphaned: string[];
}

export class WorktreeUnavailableError extends Error {
  readonly code = "worktree_unavailable";

  constructor(message: string) {
    super(message);
    this.name = "WorktreeUnavailableError";
  }
}

export class WorktreeDirtyError extends Error {
  readonly code = "worktree_dirty";

  constructor(readonly worktreePath: string, reason: "uncommitted-changes" | "hidden-index-flags" = "uncommitted-changes") {
    super(reason === "hidden-index-flags"
      ? `Worktree ${worktreePath} has assume-unchanged or skip-worktree index flags that can hide local edits. The checkout was kept; inspect those files and clear the flags before retrying cleanup.`
      : `Worktree ${worktreePath} contains uncommitted changes; it was kept.`);
    this.name = "WorktreeDirtyError";
  }
}

export class WorktreeUnmergedError extends Error {
  readonly code = "worktree_unmerged";

  constructor(readonly sessionId: string, readonly branch: string) {
    super(`Worktree ${sessionId} has unmerged commits on ${branch}; merge it or remove it without deleting the branch.`);
    this.name = "WorktreeUnmergedError";
  }
}

export class WorktreeMergeConflictError extends Error {
  readonly code = "worktree_merge_conflict";

  constructor(readonly sessionId: string, readonly worktreePath: string) {
    super(`Worktree ${sessionId} could not be merged automatically; resolve the conflict in ${worktreePath}.`);
    this.name = "WorktreeMergeConflictError";
  }
}

export class WorktreeBaseBranchMismatchError extends Error {
  readonly code = "worktree_base_branch_mismatch";

  constructor(
    readonly sessionId: string,
    readonly expectedBranch: string,
    readonly actualBranch: string
  ) {
    super(`Worktree ${sessionId} was created from ${expectedBranch}, but the main checkout is now on ${actualBranch}; merge was not started.`);
    this.name = "WorktreeBaseBranchMismatchError";
  }
}

/**
 * 会话在独立工作树里跑命令时，当前目录是工作树，而例行任务、派出的事和会话都归项目的 Host。
 * 命令行按这里给出的项目目录连接；不是 Biny 登记的工作树就原样返回。
 */
export function worktreeProjectRoot(directory: string): string {
  const current = path.resolve(directory), parent = path.dirname(current), root = path.dirname(path.dirname(parent));
  if (path.relative(root, parent) !== path.join(".biny", worktreeDirectoryName) || !path.basename(current).startsWith(worktreePrefix)) return directory;
  return existsSync(path.join(agentDir(root), "runs", "worktrees.json")) ? root : directory;
}

export class WorktreeManager {
  readonly worktreeDirectory: string;
  readonly registryPath: string;

  constructor(
    readonly repoRoot: string,
    readonly persistenceRoot: string
  ) {
    this.repoRoot = path.resolve(repoRoot);
    this.persistenceRoot = path.resolve(persistenceRoot);
    this.worktreeDirectory = path.join(this.repoRoot, ".biny", worktreeDirectoryName);
    this.registryPath = path.join(agentDir(this.persistenceRoot), "runs", "worktrees.json");
  }

  async ensure(sessionId: string, task?: { taskRunId: string; sourceRoot: string }): Promise<WorktreeRecord> {
    return await this.enqueue(async () => {
      const records = await this.readRecords();
      const existing = records.find((record) => record.sessionId === sessionId);
      if (existing) {
        if (existing.taskRunId !== task?.taskRunId) throw new WorktreeUnavailableError("The registered worktree belongs to a different execution owner.");
        if (!(await pathExists(existing.worktreePath))) throw new WorktreeUnavailableError(`Worktree path is missing: ${existing.worktreePath}. Restore the registered checkout before resuming this session.`);
        return existing;
      }

      const sourceRoot = task?.sourceRoot ?? this.repoRoot;
      const baseBranch = await this.currentBranch(sourceRoot);
      const baseCommit = (await this.git(["rev-parse", "HEAD"], sourceRoot)).trim();
      await this.ensureWorktreeDirectory();
      const prefix = `${worktreePrefix}${sessionId.slice(0, 8)}`;
      let suffix = 0;
      let branch = `biny/${prefix}`;
      let worktreePath = path.join(this.worktreeDirectory, prefix);
      while (records.some((record) => record.branch === branch || record.worktreePath === worktreePath) || await this.branchExists(branch) || await pathExists(worktreePath)) {
        suffix += 1;
        branch = `biny/${prefix}-${String(suffix)}`;
        worktreePath = path.join(this.worktreeDirectory, `${prefix}-${String(suffix)}`);
      }
      await this.git(["worktree", "add", "-b", branch, worktreePath, baseCommit], this.repoRoot, 30_000);
      const record: WorktreeRecord = {
        version: registryVersion,
        sessionId,
        worktreePath,
        branch,
        baseBranch,
        baseCommit,
        createdAt: new Date().toISOString(),
        status: "active"
      };
      if (task) {
        record.taskRunId = task.taskRunId;
        record.sourceRoot = task.sourceRoot;
      }
      records.push(record);
      await this.writeRecords(records);
      return record;
    });
  }

  async get(sessionId: string): Promise<WorktreeRecord | undefined> {
    return (await this.readRecords()).find((record) => record.sessionId === sessionId);
  }

  async list(): Promise<WorktreeRecord[]> {
    return await this.readRecords();
  }

  async isAvailable(): Promise<boolean> {
    try {
      await this.currentBranch();
      return true;
    } catch (error) {
      if (error instanceof WorktreeUnavailableError) return false;
      throw error;
    }
  }

  async runtimeFactoryOptions(sessionId: string): Promise<RuntimeHostFactoryOptions | undefined> {
    const record = await this.get(sessionId);
    if (record === undefined) return undefined;
    if (record.taskRunId) throw new WorktreeUnavailableError("A task worktree cannot be opened as an interactive session.");
    if (!(await pathExists(record.worktreePath))) throw new WorktreeUnavailableError(`Worktree path is missing: ${record.worktreePath}. Restore the registered checkout before resuming this session.`);
    let sessionFileExists = false;
    try {
      sessionFileExists = (await listSessionFiles(this.persistenceRoot)).includes(`${sessionId}.jsonl`);
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
    return { workspaceRoot: record.worktreePath, sessionId, fresh: !sessionFileExists, isolation: "worktree" };
  }

  async status(sessionId?: string): Promise<WorktreeStatusView[]> {
    const records = await this.readRecords();
    const selected = sessionId === undefined ? records : records.filter((record) => record.sessionId === sessionId);
    return await Promise.all(selected.map(async (record): Promise<WorktreeStatusView> => {
      const view = { ...record, exists: true, dirty: false, mergedIntoBase: false, unchanged: false };
      try {
        if (!(await pathExists(record.worktreePath))) return { ...view, exists: false };
        const dirty = !(await this.isClean(record.worktreePath));
        if (!(await this.hasRegisteredBranch(record))) return { ...view, dirty, problem: "off-branch" };
        const mergedIntoBase = await this.isMergedIntoBase(record);
        const unchanged = mergedIntoBase && (await this.git(["rev-parse", `refs/heads/${record.branch}`])).trim() === record.baseCommit;
        return { ...view, dirty, mergedIntoBase, unchanged };
      } catch {
        // 一个读不了的工作树只标记它自己，不能让其他会话和后台任务的状态也读不出来。
        return { ...view, problem: "unreadable" };
      }
    }));
  }

  async merge(
    sessionId: string,
    options: { strategy?: "merge" | "squash"; deleteAfter?: boolean } = {}
  ): Promise<WorktreeMergeResult> {
    return await this.enqueue(async () => {
      const records = await this.readRecords();
      const record = records.find((candidate) => candidate.sessionId === sessionId);
      if (!record) throw new Error(`No worktree is registered for session ${sessionId}.`);
      if (!(await pathExists(record.worktreePath))) throw new WorktreeUnavailableError(`Worktree path is missing: ${record.worktreePath}`);
      await this.assertRegisteredBranch(record);
      if ((await this.git(["status", "--porcelain", "--ignore-submodules=all"], record.worktreePath)).trim()) {
        throw new WorktreeDirtyError(record.worktreePath);
      }
      const targetRoot = record.sourceRoot ?? this.repoRoot;
      if ((await this.git(["status", "--porcelain", "--ignore-submodules=all"], targetRoot)).trim()) {
        throw new Error("The target checkout has uncommitted changes; merge was not started.");
      }
      const currentBranch = await this.currentBranch(targetRoot);
      if (currentBranch !== record.baseBranch) {
        throw new WorktreeBaseBranchMismatchError(sessionId, record.baseBranch, currentBranch);
      }
      const strategy = options.strategy ?? "merge";
      const sourceCommit = (await this.git(["rev-parse", record.branch])).trim();
      try {
        if (strategy === "squash") {
          await this.git(["merge", "--squash", sourceCommit], targetRoot, 30_000);
          await this.git(["commit", "-m", `Merge ${record.branch}`], targetRoot, 30_000);
        } else {
          await this.git(["merge", "--no-ff", sourceCommit, "-m", `Merge ${record.branch}`], targetRoot, 30_000);
        }
      } catch (error) {
        // 没有冲突文件时是别的原因（例如 Git 没设置名字和邮箱），照实报出来，不当成冲突。
        const conflicted = await this.git(["ls-files", "--unmerged"], targetRoot).then((files) => files.trim() !== "", () => true);
        await this.git(["merge", "--abort"], targetRoot, 10_000).catch(() => undefined);
        if (!conflicted) throw error;
        record.status = "conflicted";
        await this.writeRecords(records);
        throw new WorktreeMergeConflictError(sessionId, record.worktreePath);
      }
      record.status = "merged";
      record.mergeStrategy = strategy;
      record.mergedCommit = (await this.git(["rev-parse", "HEAD"], targetRoot)).trim();
      record.mergedSourceCommit = sourceCommit;
      await this.writeRecords(records);
      const mergedRecord = { ...record };
      if (options.deleteAfter !== true) {
        return { record: mergedRecord, cleanup: { status: "not-requested" } };
      }
      try {
        await this.removeRecord(records, record, true);
        return { record: mergedRecord, cleanup: { status: "completed" } };
      } catch (error) {
        return {
          record: mergedRecord,
          cleanup: {
            status: "failed",
            error: error instanceof Error ? error.message : String(error)
          }
        };
      }
    });
  }

  async remove(sessionId: string, deleteBranch = false): Promise<void> {
    await this.enqueue(async () => {
      const records = await this.readRecords();
      const record = records.find((candidate) => candidate.sessionId === sessionId);
      if (!record) return;
      await this.removeRecord(records, record, deleteBranch);
    });
  }

  async releaseUnchangedTask(sessionId: string): Promise<void> {
    await this.enqueue(async () => {
      const records = await this.readRecords();
      const record = records.find(candidate => candidate.sessionId === sessionId);
      if (!record?.taskRunId) return;
      try {
        if (!(await this.isClean(record.worktreePath))) return;
        if ((await this.git(["rev-parse", "HEAD"], record.worktreePath)).trim() !== record.baseCommit) return;
        await this.removeRecord(records, record, true);
      }
      catch (error) {
        record.status = "kept";
        record.cleanupError = error instanceof Error ? error.message : String(error);
        if (!records.includes(record)) records.push(record);
        await this.writeRecords(records);
      }
    });
  }

  async reconcile(): Promise<WorktreeReconcileResult> {
    return await this.enqueue(async () => {
      const records = await this.readRecords();
      if (!(await this.isRepository())) return { available: false, records, removed: [], orphaned: [] };
      await this.ignoreWorktreeDirectory();
      const gitWorktrees = await this.listGitWorktrees();
      const removed: string[] = [];
      const orphaned: string[] = [];
      const present = new Map(gitWorktrees.map((worktree) => [worktree.path, worktree]));
      for (const record of [...records]) {
        if (!present.has(path.resolve(record.worktreePath))) {
          record.status = "orphaned";
          orphaned.push(record.sessionId);
        }
      }

      const knownPaths = new Set(records.map((record) => path.resolve(record.worktreePath)));
      for (const worktree of gitWorktrees) {
        if (worktree.path === path.resolve(this.repoRoot) || knownPaths.has(worktree.path) || !isWithin(this.worktreeDirectory, worktree.path)) continue;
        const sessionId = `orphan:${path.basename(worktree.path)}`;
        records.push({
          version: registryVersion,
          sessionId,
          worktreePath: worktree.path,
          branch: worktree.branch,
          baseBranch: await this.currentBranch(),
          baseCommit: worktree.head,
          createdAt: new Date().toISOString(),
          status: "orphaned"
        });
        orphaned.push(sessionId);
      }

      const catalogIds = await this.catalogSessionIds();
      for (const record of [...records]) {
        if (record.taskRunId || record.status === "kept" || record.sessionId.startsWith("orphan:") || !present.has(path.resolve(record.worktreePath))) continue;
        if (catalogIds.has(record.sessionId) || await this.catalogRecordExists(record.sessionId)) continue;
        const clean = await this.isClean(record.worktreePath) && !(await this.hasHiddenIndexEntries(record.worktreePath));
        const merged = clean && await this.hasRegisteredBranch(record) && await this.isMergedIntoBase(record);
        if (merged) {
          await this.removeRecord(records, record, true);
          removed.push(record.sessionId);
        } else {
          record.status = "orphaned";
          orphaned.push(record.sessionId);
        }
      }
      await this.writeRecords(records);
      return { available: true, records, removed, orphaned };
    });
  }

  private async removeRecord(records: WorktreeRecord[], record: WorktreeRecord, deleteBranch: boolean): Promise<void> {
    if (await pathExists(record.worktreePath)) await this.assertRegisteredBranch(record);
    const branchExists = deleteBranch && await this.branchExists(record.branch);
    const squashMerged = branchExists && record.mergeStrategy === "squash" && await this.hasSquashMergeEvidence(record);
    if (branchExists && !squashMerged && !(await this.isBranchAncestor(record.branch, record.baseBranch))) {
      throw new WorktreeUnmergedError(record.sessionId, record.branch);
    }
    if (await pathExists(record.worktreePath)) {
      if (!(await this.isClean(record.worktreePath))) {
        record.status = "kept";
        await this.writeRecords(records);
        throw new WorktreeDirtyError(record.worktreePath);
      }
      if (await this.hasHiddenIndexEntries(record.worktreePath)) {
        record.status = "kept";
        await this.writeRecords(records);
        throw new WorktreeDirtyError(record.worktreePath, "hidden-index-flags");
      }
      await this.git(["worktree", "remove", record.worktreePath], this.repoRoot, 30_000);
    }
    if (branchExists) {
      await this.git(["branch", squashMerged ? "-D" : "-d", record.branch], this.repoRoot, 10_000);
    }
    records.splice(records.indexOf(record), 1);
    await this.writeRecords(records);
  }

  private async currentBranch(cwd = this.repoRoot): Promise<string> {
    if (!(await this.isRepository(cwd))) throw new WorktreeUnavailableError("The workspace is not a git repository.");
    const branch = (await this.git(["symbolic-ref", "--quiet", "--short", "HEAD"], cwd)).trim();
    if (!branch) throw new WorktreeUnavailableError("Worktree isolation requires a named base branch; the main checkout is detached.");
    return branch;
  }

  private async branchExists(branch: string): Promise<boolean> {
    try {
      await this.git(["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
      return true;
    } catch {
      return false;
    }
  }

  private async isBranchAncestor(branch: string, baseBranch: string): Promise<boolean> {
    try {
      await this.git(["merge-base", "--is-ancestor", branch, baseBranch]);
      return true;
    } catch {
      return false;
    }
  }

  private async isMergedIntoBase(record: WorktreeRecord): Promise<boolean> {
    return await this.isBranchAncestor(record.branch, record.baseBranch) || await this.hasSquashMergeEvidence(record);
  }

  private async hasRegisteredBranch(record: WorktreeRecord): Promise<boolean> {
    try {
      return (await this.git(["symbolic-ref", "--quiet", "HEAD"], record.worktreePath)).trim() === `refs/heads/${record.branch}`;
    } catch { return false; }
  }

  private async assertRegisteredBranch(record: WorktreeRecord): Promise<void> {
    if (!(await this.hasRegisteredBranch(record))) {
      throw new WorktreeUnavailableError(`Worktree ${record.sessionId} is detached or no longer on its registered branch ${record.branch}; restore that branch before merging or removing it. The checkout was kept.`);
    }
  }

  private async hasSquashMergeEvidence(record: WorktreeRecord): Promise<boolean> {
    return record.status === "merged"
      && record.mergeStrategy === "squash"
      && record.mergedCommit !== undefined
      && record.mergedSourceCommit !== undefined
      && (await this.git(["rev-parse", record.branch])).trim() === record.mergedSourceCommit
      && await this.isBranchAncestor(record.mergedCommit, record.baseBranch);
  }

  private async hasHiddenIndexEntries(directory: string): Promise<boolean> {
    const entries = await this.git(["ls-files", "-v", "-z"], directory);
    return entries.split("\0").some(entry => entry[0] === "S" || /^[a-z]/u.test(entry));
  }

  private async isClean(directory: string): Promise<boolean> {
    if (!(await pathExists(directory))) return false;
    return !(await this.git(["status", "--porcelain", "--ignore-submodules=all"], directory)).trim();
  }

  private async ensureWorktreeDirectory(): Promise<void> {
    await fs.mkdir(this.worktreeDirectory, { recursive: true, mode: 0o700 });
    const stat = await fs.lstat(this.worktreeDirectory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new WorktreeUnavailableError("The worktree directory must be a real directory.");
    await fs.chmod(this.worktreeDirectory, 0o700);
    await this.ignoreWorktreeDirectory();
  }

  /** 工作树放在项目目录里，不忽略的话主检出会一直显示有改动，也就没法切换分支或合并。 */
  private async ignoreWorktreeDirectory(): Promise<void> {
    await fs.writeFile(path.join(this.worktreeDirectory, ".gitignore"), "*\n", { flag: "wx" }).catch((error: unknown) => {
      // 目录还没建过，或已经写过。
      if (!isNotFound(error) && !isAlreadyExists(error)) throw error;
    });
  }

  private async listGitWorktrees(): Promise<Array<{ path: string; head: string; branch: string }>> {
    const output = await this.git(["worktree", "list", "--porcelain"]);
    const result: Array<{ path: string; head: string; branch: string }> = [];
    for (const block of output.split(/\n\n+/u)) {
      const lines = block.split("\n");
      const worktreePath = lines.find((line) => line.startsWith("worktree "))?.slice("worktree ".length);
      const head = lines.find((line) => line.startsWith("HEAD "))?.slice("HEAD ".length);
      const branchRef = lines.find((line) => line.startsWith("branch "))?.slice("branch ".length);
      if (worktreePath && head) result.push({ path: path.resolve(worktreePath), head, branch: branchRef?.replace(/^refs\/heads\//u, "") ?? "HEAD" });
    }
    return result;
  }

  private async catalogSessionIds(): Promise<Set<string>> {
    try {
      return new Set((await listSessionCatalog(this.persistenceRoot)).map((item) => item.id));
    } catch (error) {
      if (isNotFound(error)) return new Set();
      throw error;
    }
  }

  private async catalogRecordExists(sessionId: string): Promise<boolean> {
    return (await readSessionCatalogRecord(this.persistenceRoot, sessionId)) !== undefined;
  }

  private async isRepository(cwd = this.repoRoot): Promise<boolean> {
    try {
      await this.git(["rev-parse", "--is-inside-work-tree"], cwd);
      return true;
    } catch {
      return false;
    }
  }

  private async readRecords(): Promise<WorktreeRecord[]> {
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(this.registryPath, "utf8"));
      const records = Array.isArray(parsed)
        ? parsed
        : typeof parsed === "object" && parsed !== null && "records" in parsed && Array.isArray(parsed.records)
          ? parsed.records
          : [];
      return records.filter(isWorktreeRecord).map((record) => ({ ...record }));
    } catch (error) {
      if (isNotFound(error)) return [];
      throw error;
    }
  }

  private async writeRecords(records: readonly WorktreeRecord[]): Promise<void> {
    await fs.mkdir(path.dirname(this.registryPath), { recursive: true, mode: 0o700 });
    const temporary = `${this.registryPath}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporary, `${JSON.stringify({ version: registryVersion, records }, null, 2)}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
      await fs.chmod(temporary, 0o600);
      await moveIntoPlace(temporary, this.registryPath);
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => undefined);
    }
  }

  private async git(args: readonly string[], cwd = this.repoRoot, timeout = 10_000): Promise<string> {
    try {
      const result = await execFileAsync(programPath("git"), [...args], { cwd, env: gitUserEnvironment(), timeout, maxBuffer: 4 * 1024 * 1024 });
      return result.stdout;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      if (args[0] === "rev-parse" || args[0] === "worktree") throw new WorktreeUnavailableError(`Git worktree operation failed: ${detail}`);
      throw new Error(`Git command failed (${args.join(" ")}): ${detail}`);
    }
  }

  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const result = (mutationTails.get(this.registryPath) ?? Promise.resolve()).then(work, work);
    const tail = result.then(() => undefined, () => undefined);
    mutationTails.set(this.registryPath, tail);
    void tail.then(() => { if (mutationTails.get(this.registryPath) === tail) mutationTails.delete(this.registryPath); });
    return result;
  }
}

function isWorktreeRecord(value: unknown): value is WorktreeRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return record.version === registryVersion
    && typeof record.sessionId === "string"
    && typeof record.worktreePath === "string"
    && typeof record.branch === "string"
    && typeof record.baseBranch === "string"
    && typeof record.baseCommit === "string"
    && typeof record.createdAt === "string"
    && record.status !== undefined
    && ["active", "merged", "conflicted", "orphaned", "kept"].includes(String(record.status))
    && (record.mergeStrategy === undefined || record.mergeStrategy === "merge" || record.mergeStrategy === "squash")
    && (record.mergedCommit === undefined || typeof record.mergedCommit === "string")
    && (record.mergedSourceCommit === undefined || typeof record.mergedSourceCommit === "string")
    && (record.taskRunId === undefined || typeof record.taskRunId === "string")
    && (record.sourceRoot === undefined || typeof record.sourceRoot === "string")
    && (record.cleanupError === undefined || typeof record.cleanupError === "string");
}

function isWithin(parent: string, target: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(target));
  return relative !== "" && !relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative);
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.lstat(target);
    return true;
  } catch (error) {
    if (isNotFound(error)) return false;
    throw error;
  }
}
