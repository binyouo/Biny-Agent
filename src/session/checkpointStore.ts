import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { agentDir, ensureAgentDirs } from "./store.js";
import { gitUserEnvironment } from "../tools/git/environment.js";
import { moveIntoPlace } from "../utils/fs.js";
import { withLocalFileWriteLock } from "../utils/localFileLock.js";
import { programPath } from "../utils/programs.js";

const run = promisify(execFile);
const checkpointRefPrefix = "refs/biny/checkpoints";
const agentStatePaths = [".biny", ".agent"];
const maxCheckpoints = 50;

export interface Checkpoint {
  id: string;
  label: string;
  commit: string;
  createdAt: string;
}

export interface RestoreSummary {
  checkpoint: Checkpoint;
  restoredFiles: number;
  movedAside: string[];
  trashDirectory?: string;
}

export class CheckpointStore {
  private readonly workspaceRoot: string;
  private readonly gitDir: string;

  private constructor(workspaceRoot: string, gitDir: string) {
    this.workspaceRoot = workspaceRoot;
    this.gitDir = gitDir;
  }

  static async open(workspaceRoot: string): Promise<CheckpointStore | undefined> {
    try {
      const { stdout } = await run(programPath("git"), ["rev-parse", "--absolute-git-dir"], { cwd: workspaceRoot, env: gitUserEnvironment() });
      return new CheckpointStore(path.resolve(workspaceRoot), stdout.trim());
    } catch {
      return undefined;
    }
  }

  async create(label: string): Promise<Checkpoint> {
    const temporaryIndex = path.join(this.gitDir, `biny-checkpoint-index-${process.pid}-${Date.now().toString(36)}-${randomUUID()}`);
    const temporaryPaths = `${temporaryIndex}.paths`;
    try {
      const env = { ...gitUserEnvironment(), GIT_INDEX_FILE: temporaryIndex };
      const indexPath = (await this.git(["rev-parse", "--git-path", "index"])).trim();
      try {
        await fs.copyFile(path.resolve(this.workspaceRoot, indexPath), temporaryIndex);
      } catch (error) {
        if (!isMissingFile(error)) throw error;
        await this.git(["read-tree", "--empty"], env);
      }
      const assumed = (await this.gitPaths(["ls-files", "-v", "-z", "--", "."], env))
        .filter((entry) => /^[hsmrck] /u.test(entry)).map((entry) => entry.slice(2));
      if (assumed.length) await this.git(["update-index", "--no-assume-unchanged", "-z", "--stdin"], env, `${assumed.join("\0")}\0`);
      const files = await this.trackedFilesNow(env);
      const statePaths = await this.excludedStatePaths([...files]);
      await this.git(["rm", "-r", "--cached", "-f", "--ignore-unmatch", "--sparse", "--", ...statePaths], env);
      const skipped = new Set((await this.gitPaths(["ls-files", "-t", "-z", "--", "."], env))
        .filter((entry) => entry.startsWith("S ")).map((entry) => entry.slice(2)));
      const updatedFiles: string[] = [];
      const presentSkipped: string[] = [];
      for (const file of withoutStateFiles([...files], statePaths)) {
        if (skipped.has(file)) {
          try {
            await fs.lstat(path.join(this.workspaceRoot, file));
          } catch (error) {
            if (isMissingFile(error)) continue;
            throw error;
          }
          presentSkipped.push(file);
        }
        updatedFiles.push(file);
      }
      if (presentSkipped.length) await this.git(["update-index", "--no-skip-worktree", "-z", "--stdin"], env, `${presentSkipped.join("\0")}\0`);
      if (updatedFiles.length) {
        await fs.writeFile(temporaryPaths, `${updatedFiles.join("\0")}\0`, { mode: 0o600 });
        await this.git(["--literal-pathspecs", "-c", "core.safecrlf=false", "add", "-A", "--sparse", `--pathspec-from-file=${temporaryPaths}`, "--pathspec-file-nul"], env);
      }
      const tree = (await this.git(["write-tree"], env)).trim();
      const commit = (await this.git([
        "commit-tree", tree,
        "-m", `biny checkpoint: ${label}`
      ], {
        ...env,
        GIT_AUTHOR_NAME: "Biny", GIT_AUTHOR_EMAIL: "checkpoint@biny.local",
        GIT_COMMITTER_NAME: "Biny", GIT_COMMITTER_EMAIL: "checkpoint@biny.local"
      })).trim();
      const checkpoint: Checkpoint = { id: shortId(commit), label, commit, createdAt: new Date().toISOString() };
      await this.appendIndexEntry(checkpoint);
      return checkpoint;
    } finally {
      await fs.rm(temporaryIndex, { force: true });
      await fs.rm(temporaryPaths, { force: true });
    }
  }

  async list(): Promise<Checkpoint[]> {
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(this.indexPath(), "utf8"));
      const entries = (parsed as { checkpoints?: unknown }).checkpoints;
      return Array.isArray(entries) ? entries.filter(isCheckpoint) : [];
    } catch {
      return [];
    }
  }

  async restore(id: string): Promise<RestoreSummary> {
    const checkpoints = await this.list();
    const checkpoint = checkpoints.find((entry) => entry.id === id)
      ?? (id === "latest" ? checkpoints[checkpoints.length - 1] : undefined);
    if (!checkpoint) throw new Error(`No such checkpoint: ${id}`);

    const snapshot = await this.filesInCommit(checkpoint.commit);
    const current = await this.trackedFilesNow();
    const statePaths = await this.excludedStatePaths([...snapshot, ...current]);
    const snapshotFiles = new Set(withoutStateFiles(snapshot, statePaths));
    const currentFiles = new Set(withoutStateFiles([...current], statePaths));
    const addedSinceCheckpoint = [...currentFiles].filter((file) => !snapshotFiles.has(file)).sort();

    let trashDirectory: string | undefined;
    const movedAside: string[] = [];
    if (addedSinceCheckpoint.length) {
      trashDirectory = path.join(".biny", "undo-trash", `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID()}`);
      await ensureAgentDirs(this.workspaceRoot);
      for (const file of addedSinceCheckpoint) {
        const destination = path.join(this.workspaceRoot, trashDirectory, file);
        await fs.mkdir(path.dirname(destination), { recursive: true });
        try {
          await moveIntoPlace(path.join(this.workspaceRoot, file), destination);
          movedAside.push(file);
        } catch (error) {
          if (isMissingFile(error)) continue;
          throw new Error(`Cannot move ${file} to undo trash at ${trashDirectory}`, { cause: error });
        }
      }
    }

    const restoreIndex = path.join(os.tmpdir(), `biny-restore-index-${process.pid}-${Date.now().toString(36)}-${randomUUID()}`);
    try {
      const env = { ...gitUserEnvironment(), GIT_INDEX_FILE: restoreIndex };
      await this.git(["read-tree", checkpoint.commit], env);
      await this.git(["rm", "-r", "--cached", "-f", "--ignore-unmatch", "--sparse", "--", ...statePaths], env);
      // 先对一遍内容，检查点之后没变过的文件就不会被重写，修改时间和换行符保持原样。
      await this.git(["update-index", "-q", "--refresh"], env);
      await this.git(["checkout-index", "-a", "-f"], env);
    } finally {
      await fs.rm(restoreIndex, { force: true });
    }

    return {
      checkpoint,
      restoredFiles: snapshotFiles.size,
      movedAside,
      trashDirectory: movedAside.length ? trashDirectory : undefined
    };
  }

  private async filesInCommit(commit: string): Promise<string[]> {
    return await this.gitPaths(["ls-tree", "-r", "-z", "--name-only", commit]);
  }

  private async trackedFilesNow(env?: NodeJS.ProcessEnv): Promise<Set<string>> {
    return new Set(await this.gitPaths(["ls-files", "-co", "-z", "--exclude-standard", "--", "."], env));
  }

  private async excludedStatePaths(files: readonly string[]): Promise<string[]> {
    const excluded = new Set(agentStatePaths);
    let caseInsensitive: boolean | undefined;
    for (const directory of new Set(files.map((file) => file.split("/")[0] ?? ""))) {
      const canonical = agentStatePaths.find((state) => state !== directory && state.toLowerCase() === directory.toLowerCase());
      if (!canonical) continue;
      const [state, alias] = await Promise.all([canonical, directory].map(async (name) => {
        try {
          return await fs.lstat(path.join(this.workspaceRoot, name), { bigint: true });
        } catch (error) {
          if (isMissingFile(error)) return undefined;
          throw error;
        }
      }));
      if (state && alias && state.dev === alias.dev && state.ino === alias.ino
        || !state && !alias && (caseInsensitive ??= await this.caseInsensitiveRoot())) {
        excluded.add(directory);
      }
    }
    return [...excluded];
  }

  private async caseInsensitiveRoot(): Promise<boolean> {
    const probe = await fs.mkdtemp(path.join(this.workspaceRoot, ".biny-checkpoint-case-"));
    try {
      const original = await fs.stat(probe, { bigint: true });
      try {
        const alias = await fs.stat(path.join(path.dirname(probe), path.basename(probe).toUpperCase()), { bigint: true });
        return original.dev === alias.dev && original.ino === alias.ino;
      } catch (error) {
        if (isMissingFile(error)) return false;
        throw error;
      }
    } finally {
      await fs.rmdir(probe);
    }
  }

  private async gitPaths(args: string[], env?: NodeJS.ProcessEnv): Promise<string[]> {
    const { stdout } = await run(programPath("git"), args, { cwd: this.workspaceRoot, env: env ?? gitUserEnvironment(), encoding: "buffer", maxBuffer: 64 * 1024 * 1024 });
    return stdout.toString("utf8").split("\0").filter(Boolean);
  }

  private indexPath(): string {
    return path.join(agentDir(this.workspaceRoot), "checkpoints.json");
  }

  private async appendIndexEntry(checkpoint: Checkpoint): Promise<void> {
    await ensureAgentDirs(this.workspaceRoot);
    await withLocalFileWriteLock(agentDir(this.workspaceRoot), "checkpoints.json.lock", async () => {
      const checkpoints = [...await this.readIndex(), checkpoint];
      const dropped = checkpoints.slice(0, Math.max(0, checkpoints.length - maxCheckpoints));
      const retained = checkpoints.slice(-maxCheckpoints);
      const retainedIds = new Set(retained.map((entry) => entry.id));
      await this.git(["update-ref", `${checkpointRefPrefix}/${checkpoint.id}`, checkpoint.commit]);
      const target = this.indexPath();
      const temporary = `${target}.${randomUUID()}.tmp`;
      try {
        await fs.writeFile(temporary, `${JSON.stringify({ version: 1, checkpoints: retained })}\n`, { encoding: "utf8", mode: 0o600, flag: "wx" });
        await moveIntoPlace(temporary, target);
      } finally {
        await fs.rm(temporary, { force: true }).catch(() => undefined);
      }
      for (const entry of dropped) {
        if (retainedIds.has(entry.id)) continue;
        await this.git(["update-ref", "-d", `${checkpointRefPrefix}/${entry.id}`]).catch(() => undefined);
      }
    });
  }

  private async readIndex(): Promise<Checkpoint[]> {
    let raw: string;
    try {
      raw = await fs.readFile(this.indexPath(), "utf8");
    } catch (error) {
      if (isMissingFile(error)) return [];
      throw error;
    }
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || !Array.isArray((parsed as { checkpoints?: unknown }).checkpoints)) {
      throw new Error("Invalid checkpoint index.");
    }
    const entries = (parsed as { checkpoints: unknown[] }).checkpoints;
    if (!entries.every(isCheckpoint)) throw new Error("Invalid checkpoint index entry.");
    return entries;
  }

  private async git(args: string[], env?: NodeJS.ProcessEnv, input?: string): Promise<string> {
    const invocation = run(programPath("git"), args, {
      cwd: this.workspaceRoot,
      env: env ?? gitUserEnvironment(),
      maxBuffer: 64 * 1024 * 1024
    });
    let inputError: Error | undefined;
    if (input !== undefined) {
      invocation.child.stdin?.on("error", (error: Error) => { inputError = error; });
      invocation.child.stdin?.end(input);
    }
    const { stdout } = await invocation;
    if (inputError) throw inputError;
    return stdout;
  }
}

function withoutStateFiles(files: readonly string[], directories: readonly string[]): string[] {
  return files.filter((file) => !directories.some((directory) => file === directory || file.startsWith(`${directory}/`)));
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function shortId(commit: string): string {
  return commit.slice(0, 12);
}

function isCheckpoint(value: unknown): value is Checkpoint {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<Checkpoint>;
  return typeof candidate.id === "string"
    && typeof candidate.label === "string"
    && typeof candidate.commit === "string"
    && typeof candidate.createdAt === "string";
}
