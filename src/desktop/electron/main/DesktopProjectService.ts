import { readToolOptimizationSnapshot, type StoredToolOptimizationOverview } from "../../../session/toolOptimizationStore.js";
import { refreshToolOptimizationSnapshot } from "../../../session/toolOptimizationWorkerClient.js";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promises as fs, type Dirent } from "node:fs";
import path from "node:path";
import os from "node:os";
import { promisify } from "node:util";
import { globalConfigDir } from "../../../config/paths.js";
import type { AgentConfigStore } from "../../../config/store.js";
import { listModelChoices, type ModelChoice } from "../../../llm/ModelManager.js";
import {
  activeRun,
  isTerminalRunEvent,
  pendingPermission,
  type AgentHostEvent,
  type InteractiveRuntimeSnapshot
} from "../../../runtime/agentEvents.js";
import { readPersonalMainPointer } from "../../../runtime/personalMain.js";
import { readProjectMainPointer } from "../../../runtime/projectMain.js";
import { readSessionHistoryPage, readStoredSessionEvents } from "../../../session/events.js";
import { isSessionNearLimit, maxSessionEvents, maxSessionFileBytes } from "../../../session/limits.js";
import {
  listSessionCatalog,
  querySessionCatalogItems,
  readSessionCatalogRecord,
  registerSessionBranch,
  sessionCatalogRecordRevision,
  updateSessionCatalogMetadata,
  type SessionCatalogItem,
  type SessionCatalogMetadataPatch,
  type SessionCatalogQuery,
  type SessionCatalogRecord
} from "../../../session/catalog.js";
import { deleteSessionArtifacts } from "../../../session/cleanup.js";
import { rebaseForkedSessionEvents } from "../../../session/fork.js";
import { createSessionId, type SessionTurnStatus } from "../../../session/recorder.js";
import { RuntimeEventAuthority, type RuntimeRunRecord } from "../../../runtime/RuntimeAuthority.js";
import { createSessionFile, ensureAgentDirs, isHeartbeatSessionId, SessionNotFoundError, sessionFilePath } from "../../../session/store.js";
import { TurnStore } from "../../../session/turnStore.js";
import { replaySessionEvents } from "../../../session/replay.js";
import { pausedTurnAvailable, resolveContinuationPlan } from "../../../session/recoveryPlan.js";
import {
  exportSessionBundle,
  exportSessionClaudeCode,
  importSessionFile,
  type ExportedSessionFile,
  type ImportedSession
} from "../../../session/transfer.js";
import { WorktreeManager } from "../../../runtime/host/worktree.js";
import { gitUserEnvironment } from "../../../tools/git/environment.js";
import { programPath } from "../../../utils/programs.js";
import { resolveWorkspaceDirectory, resolveWorkspacePath, toWorkspaceRelative } from "../../../workspace/resolvePath.js";
import { readDesktopWorkspaceFileIndex } from "../../workspaceFileIndex.js";
import { saveAttachmentContext, savePendingAttachmentContext, updatePendingAttachmentContext, attachmentFilePath, attachmentPathPrefix, saveAttachment as saveProjectAttachment } from "../../../attachments/store.js";
import { moveIntoPlace } from "../../../utils/fs.js";
import type {
  DesktopAttachment,
  DesktopGitBranch,
  DesktopGitStatus,
  DesktopGitCommitInput,
  DesktopProject,
  DesktopSessionDocument,
  DesktopSessionTreePage,
  DesktopSessionTreePageOptions,
  DesktopSessionStatus,
  DesktopWorkspaceDirectory,
  DesktopWorkspaceDirectoryEntry,
  DesktopSessionSummary,
  DesktopSessionSearchResult,
  DesktopWorkspaceFilePreview
} from "../../protocol.js";
import { DesktopStateStore } from "./DesktopStateStore.js";
import { DesktopUserDataStore } from "./DesktopUserDataStore.js";

const execFileAsync = promisify(execFile);
type GitDirectory = Pick<DesktopProject, "path" | "missing">;

/** 会话执行时所在的代码目录。独立工作树会话有自己的 id 和目录，附件与数据仍归原项目。 */
export interface DesktopCheckout extends GitDirectory {
  id: string;
  project: DesktopProject;
}

/** 用户在提交面板里等着看结果，大仓库也要读得完；侧栏的后台检查用 runGit 的默认时限。 */
const gitStatusTimeoutMs = 30_000;
const gitCommandTimeoutMs = 120_000;

export type RuntimeSnapshotsInput = InteractiveRuntimeSnapshot | readonly InteractiveRuntimeSnapshot[] | undefined;

function runtimeSnapshotList(input: RuntimeSnapshotsInput): readonly InteractiveRuntimeSnapshot[] {
  if (input === undefined) return [];
  return Array.isArray(input) ? input as readonly InteractiveRuntimeSnapshot[] : [input as InteractiveRuntimeSnapshot];
}
const filePreviewLimit = 512 * 1024;
const inlineImageLimit = 8 * 1024 * 1024;
const imageMediaTypes: Record<string, string> = {
  avif: "image/avif",
  bmp: "image/bmp",
  gif: "image/gif",
  ico: "image/x-icon",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  svg: "image/svg+xml",
  webp: "image/webp"
};

export class DesktopProjectService {
  private readonly gitMutations = new Set<string>();
  constructor(
    private readonly state: DesktopStateStore,
    private readonly storage: DesktopUserDataStore,
    private readonly configStore: AgentConfigStore
  ) {}

  async createProject(projectPath: string, iconDataUrl?: string, defaultName?: string): Promise<DesktopProject> {
    const resolvedPath = path.resolve(projectPath);
    const stat = await fs.stat(resolvedPath);
    if (!stat.isDirectory()) throw new Error("Selected project path is not a directory.");
    const existing = this.state.projects().find((project) => project.path === resolvedPath);
    const now = new Date().toISOString();
    const project = await this.inspectProject({
      id: existing?.id ?? projectId(resolvedPath),
      path: resolvedPath,
      name: existing?.name ?? defaultName ?? path.basename(resolvedPath),
      iconDataUrl: iconDataUrl ?? existing?.iconDataUrl,
      branch: existing?.branch,
      dirty: existing?.dirty ?? false,
      missing: false,
      pinned: existing?.pinned ?? false,
      addedAt: existing?.addedAt ?? now,
      lastOpenedAt: now
    });
    await this.storage.ensureProjectData(project);
    await this.state.upsertProject(project);
    return project;
  }

  async renameProject(projectId: string, name: string): Promise<DesktopProject> {
    await this.state.setProjectName(projectId, name);
    return this.requireProject(projectId);
  }

  async createEmptyProject(projectPath: string, iconDataUrl?: string): Promise<DesktopProject> {
    const resolvedPath = path.resolve(projectPath);
    try {
      await fs.mkdir(resolvedPath);
    } catch (error) {
      if (isAlreadyExists(error)) throw new Error("项目文件夹已存在，请选择其他名称。");
      throw error;
    }
    return await this.createProject(resolvedPath, iconDataUrl);
  }

  async inspectProject(project: DesktopProject, refreshGit = true): Promise<DesktopProject> {
    const missing = !await directoryExists(project.path);
    if (missing) return { ...project, branch: undefined, dirty: false, missing: true };
    if (!refreshGit) return { ...project, missing: false };
    try {
      const [branch, status] = await Promise.all([
        runGit(project.path, ["branch", "--show-current"]),
        runGit(project.path, ["status", "--porcelain", "--ignore-submodules=all"])
      ]);
      return { ...project, branch: branch.stdout.trim() || undefined, dirty: Boolean(status.stdout.trim()), missing: false };
    } catch (error) {
      // 大仓库读取超时不代表没有改动，沿用上次的结果。
      return isGitRepositoryMissing(error) ? { ...project, branch: undefined, dirty: false, missing: false } : { ...project, missing: false };
    }
  }

  async refreshStoredProject(projectIdValue: string, refreshGit = true): Promise<DesktopProject> {
    const refreshed = await this.state.refreshProjectInspection(
      projectIdValue,
      (project) => this.inspectProject(project, refreshGit),
      refreshGit
    );
    if (!refreshed) throw new Error(`Unknown project: ${projectIdValue}`);
    return refreshed;
  }

  async refreshAllProjects(refreshGit = true): Promise<DesktopProject[]> {
    await Promise.all(this.state.projects().map((project) => this.state.refreshProjectInspection(
      project.id,
      (current) => this.inspectProject(current, refreshGit),
      refreshGit
    )));
    return this.state.projects();
  }

  async listProjectBranches(projectIdValue: string): Promise<DesktopGitBranch[]> {
    const project = this.requireProject(projectIdValue);
    if (project.missing || !await directoryExists(project.path)) return [];
    try {
      const result = await runGit(project.path, ["for-each-ref", "--format=%(refname:strip=2)%00%(HEAD)", "refs/heads"]);
      return result.stdout
        .split(/\r?\n/u)
        .filter((line) => line.length > 0)
        .map((line) => {
          const [name, head] = line.split("\0");
          return { name: name ?? "", current: head === "*" } satisfies DesktopGitBranch;
        })
        .filter((branch) => branch.name.length > 0);
    } catch (error) {
      if (isGitRepositoryMissing(error) || isWorkspaceAccessDenied(error)) return [];
      throw new Error(`读取本地 Git 分支失败：${gitErrorText(error)}`);
    }
  }

  async switchProjectBranch(projectIdValue: string, branchName: string): Promise<void> {
    const project = this.requireProject(projectIdValue);
    const name = normalizeBranchName(branchName);
    await assertValidBranchName(name);
    await this.mutateGit(project, async () => {
      await assertGitRepository(project);
      await assertCleanGitWorkspace(project);
      const branches = await this.listProjectBranches(project.id);
      if (!branches.some((branch) => branch.name === name)) throw new Error(`本地分支不存在：${name}`);
      await switchGitBranch(project, [name], "切换分支");
    });
  }

  async createProjectBranch(projectIdValue: string, branchName: string): Promise<void> {
    const project = this.requireProject(projectIdValue);
    const name = normalizeBranchName(branchName);
    await assertValidBranchName(name);
    await this.mutateGit(project, async () => {
      await assertGitRepository(project);
      await assertCleanGitWorkspace(project);
      const branches = await this.listProjectBranches(project.id);
      if (branches.some((branch) => branch.name === name)) throw new Error(`本地分支已存在：${name}`);
      await switchGitBranch(project, ["-c", name], "创建并检出分支");
    });
  }

  /** 同一个仓库同时只做一件会改动它的事。 */
  private async mutateGit<T>(project: GitDirectory, work: () => Promise<T>): Promise<T> {
    if (this.gitMutations.has(project.path)) throw new Error("Git 操作进行中，请等待完成。");
    this.gitMutations.add(project.path);
    try {
      return await work();
    } finally {
      this.gitMutations.delete(project.path);
    }
  }

  async projectGitStatus(projectIdValue: string, sessionId?: string): Promise<DesktopGitStatus> {
    const project = await this.checkout(projectIdValue, sessionId);
    // 一次 rev-parse --show-toplevel 同时校验仓库存在与顶层路径，省去独立的 rev-parse --git-dir 子进程。
    const top = await assertGitRepositoryTopLevel(project);
    const [realTop, realProject] = await Promise.all([fs.realpath(top), fs.realpath(project.path)]);
    if (realTop !== realProject) throw new Error("请打开 Git 仓库根目录后操作提交。");
    const [status, branch, head] = await Promise.all([
      runGit(project.path, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames", "--ignore-submodules=all"], gitStatusTimeoutMs),
      runGit(project.path, ["branch", "--show-current"]),
      gitOutput(project.path, ["rev-parse", "--verify", "HEAD"])
    ]);
    const files = new Map<string, DesktopGitStatus["files"][number]>();
    for (const entry of status.stdout.split("\0").filter(Boolean)) {
      const file = { path: entry.slice(3), status: entry.slice(0, 2) };
      // 取消跟踪后仍留在磁盘上的文件会再列一次未跟踪，以已暂存的删除为准。
      if (!files.has(file.path)) files.set(file.path, file);
    }
    return { branch: branch.stdout.trim() || "分离 HEAD", revision: createHash("sha256").update(`${head ?? "unborn"}\0${branch.stdout}\0${status.stdout}`).digest("hex"),
      files: [...files.values()] };
  }

  async initializeProjectGit(projectIdValue: string): Promise<DesktopGitStatus> {
    const project = this.requireProject(projectIdValue);
    if (project.missing || !await directoryExists(project.path)) throw new Error("项目目录不可用，无法初始化 Git 仓库。");
    return await this.mutateGit(project, async () => {
      try {
        await runGit(project.path, ["rev-parse", "--git-dir"]);
        throw new Error("当前项目已经是 Git 仓库。");
      } catch (error) {
        if (!isGitRepositoryMissing(error)) throw error;
      }
      await runGit(project.path, ["init"], 10_000);
      return await this.projectGitStatus(project.id);
    });
  }

  async commitProjectFiles(projectIdValue: string, input: DesktopGitCommitInput, sessionId?: string): Promise<DesktopGitStatus> {
    const project = await this.checkout(projectIdValue, sessionId);
    return await this.mutateGit(project, async () => {
      const message = input.message.trim();
      if (!message || input.message.length > 10_000 || !input.paths.length || input.paths.length > 10_000) throw new Error("请选择文件并填写提交说明。");
      const snapshot = await this.projectGitStatus(projectIdValue, sessionId);
      if (snapshot.revision !== input.revision) throw new Error("Git 状态已变化，请刷新后重新选择文件。");
      const files = new Map(snapshot.files.map((file) => [file.path, file]));
      const paths = [...new Set(input.paths)];
      // 已从仓库移除、但仍留在磁盘上的文件：按文件提交会读取磁盘内容，把它重新加回去。
      const untracked = new Set<string>();
      for (const file of paths) {
        const status = files.get(file)?.status;
        if (!status || file.includes("\0") || path.isAbsolute(file) || file.split("/").includes("..")) throw new Error("选择的文件路径无效，请刷新。");
        if (/U|AA|DD/u.test(status)) throw new Error("请先解决合并冲突再提交。");
        const current = await fs.lstat(path.join(project.path, file)).catch((error: unknown) => {
          if (isNotFound(error)) return undefined;
          throw error;
        });
        if (current?.isDirectory()) throw new Error("所选文件已变为目录，无法安全地按单文件提交；请在终端核对处理，尚未修改暂存区。");
        if (current && status.startsWith("D")) untracked.add(file);
      }
      const chosen = new Set(paths);
      if (untracked.size && snapshot.files.some((file) => !/^[ ?]/u.test(file.status) && !chosen.has(file.path))) {
        throw new Error("取消跟踪的文件要和其他已暂存的改动一起提交，请全部选中，或在终端处理。");
      }
      const temp = await fs.mkdtemp(path.join(os.tmpdir(), "biny-git-paths-"));
      try {
        const git = async (args: string[], selected: string[], timeout: number): Promise<void> => {
          const list = path.join(temp, "paths");
          await fs.writeFile(list, `${selected.join("\0")}\0`, { mode: 0o600 });
          await runGit(project.path, ["--literal-pathspecs", ...args, `--pathspec-from-file=${list}`, "--pathspec-file-nul"], timeout);
        };
        // 按文件提交时只有新文件需要先登记；已暂存的删除在暂存区里已经没有这个路径，再登记会报错。
        const added = paths.filter((file) => untracked.size ? files.get(file)!.status[1] !== " " : files.get(file)!.status === "??");
        if (added.length) await git(["add"], added, gitStatusTimeoutMs);
        try {
          if (untracked.size) await runGit(project.path, ["commit", "-m", message], gitCommandTimeoutMs);
          else await git(["commit", "--only", "-m", message], paths, gitCommandTimeoutMs);
        } catch (error) {
          throw new Error(`提交失败或未确认完成，请检查 Git 状态；不自动重试，所选文件的暂存内容予以保留。${gitErrorText(error)}`);
        }
      } finally {
        await fs.rm(temp, { recursive: true, force: true });
      }
      return await this.projectGitStatus(projectIdValue, sessionId);
    });
  }

  async projectGitRemote(projectIdValue: string, action: "pull" | "push", sessionId?: string): Promise<DesktopGitStatus> {
    const project = await this.checkout(projectIdValue, sessionId);
    return await this.mutateGit(project, async () => {
      await this.projectGitStatus(projectIdValue, sessionId);
      if (action === "pull") await assertCleanGitWorkspace(project);
      const args = action === "pull" ? ["pull", "--ff-only"] : await pushArguments(project.path);
      try { await runGit(project.path, args, gitCommandTimeoutMs); }
      catch (error) { throw new Error(`Git ${action} 未确认成功，请检查状态后决定是否重试：${gitErrorText(error)}`); }
      return await this.projectGitStatus(projectIdValue, sessionId);
    });
  }

  async projectPreviewAvailability(projectIdValue: string, sessionId?: string): Promise<{ available: true; command: string } | { available: true; kind: "static"; entry: string; entries: string[] } | { available: false; reason: string }> {
    const { project, path: root } = await this.checkout(projectIdValue, sessionId);
    if (project.missing || !await directoryExists(root)) throw new Error("项目目录不可用，无法检查开发服务器。");
    const staticEntry = async (): Promise<{ available: true; kind: "static"; entry: string; entries: string[] } | undefined> => {
      const files: string[] = [];
      const pending = [""];
      let scanned = 0;
      while (pending.length && files.length < 100 && scanned < 500) {
        const relative = pending.shift()!;
        scanned++;
        const entries = await fs.readdir(path.join(root, relative), { withFileTypes: true });
        for (const item of entries) {
          if (files.length >= 100 || pending.length >= 500) break;
          const next = relative ? `${relative}/${item.name}` : item.name;
          if (item.isDirectory() && !item.name.startsWith(".") && !["node_modules", "dist", "build", "coverage"].includes(item.name)) pending.push(next);
          else if (item.isFile() && /\.html?$/iu.test(item.name)) files.push(next);
        }
      }
      files.sort((a, b) => a.localeCompare(b));
      const entry = files.includes("index.html") ? "index.html" : files[0];
      return entry ? { available: true, kind: "static", entry, entries: files } : undefined;
    };
    let file: DesktopWorkspaceFilePreview;
    try { file = await this.readWorkspaceFile(project, "package.json", root); }
    catch (error) {
      if (isNotFound(error)) return await staticEntry() ?? { available: false, reason: "项目没有 package.json 或 HTML 页面，无法自动运行预览。" };
      throw error;
    }
    if (file.truncated || !file.content) return await staticEntry() ?? { available: false, reason: "无法读取 package.json。" };
    let manifest: { packageManager?: unknown; scripts?: Record<string, unknown> };
    try { manifest = JSON.parse(file.content) as typeof manifest; }
    catch { return await staticEntry() ?? { available: false, reason: "package.json 格式有误，无法识别开发脚本。" }; }
    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) return await staticEntry() ?? { available: false, reason: "package.json 格式有误，无法识别开发脚本。" };
    const script = ["dev", "start", "serve"].find((name) => typeof manifest.scripts?.[name] === "string");
    if (!script) return await staticEntry() ?? { available: false, reason: "项目没有 dev、start 或 serve 脚本，也没有 HTML 页面。" };
    let manager = typeof manifest.packageManager === "string" ? /^(npm|pnpm|yarn|bun)@/u.exec(manifest.packageManager)?.[1] : undefined;
    if (!manager) {
      for (const [lockfile, candidate] of [["pnpm-lock.yaml", "pnpm"], ["yarn.lock", "yarn"], ["bun.lock", "bun"], ["bun.lockb", "bun"]] as const) {
        try { await fs.access(path.join(root, lockfile)); manager = candidate; break; }
        catch (error) { if (!isNotFound(error)) throw error; }
      }
    }
    return { available: true, command: `${manager ?? "npm"} run ${script}` };
  }

  async projectPreviewCommand(projectIdValue: string): Promise<string> {
    const availability = await this.projectPreviewAvailability(projectIdValue);
    if (!availability.available) throw new Error(`${availability.reason}请在终端手动启动服务后输入本地地址。`);
    if ("kind" in availability) throw new Error("当前项目使用静态预览，无需开发脚本。");
    return availability.command;
  }

  private readonly optimizationRefreshes = new Map<string, Promise<StoredToolOptimizationOverview>>();

  async toolOptimizationOverview(days: number | "all", projectId?: string, sessionId?: string, refresh = false): Promise<StoredToolOptimizationOverview & { stale?: boolean }> {
    const projects = projectId ? [this.requireProject(projectId)] : this.state.projects();
    const scope = { days, sessionId, projects: projects.map(project => ({ id: project.id, path: project.path, missing: project.missing })) };
    const file = path.join(this.storage.root, "tool-optimization-v1.sqlite");
    const key = JSON.stringify(scope);
    if (!refresh) {
      const cached = readToolOptimizationSnapshot(file, scope);
      if (cached) return { ...cached, stale: true };
    }
    const inflight = this.optimizationRefreshes.get(key);
    if (inflight) return await inflight;
    const pending = refreshToolOptimizationSnapshot(file, scope).finally(() => { this.optimizationRefreshes.delete(key); });
    this.optimizationRefreshes.set(key, pending);
    return await pending;
  }

  async toolOptimizationDetail(projectId: string, sessionId: string, toolCallId: string): Promise<{ events: import("../../../session/recorder.js").SessionEvent[] }> {
    const project = this.requireProject(projectId);
    const root = await this.storage.ensureProjectData(project);
    const stored = await readStoredSessionEvents(root, sessionId);
    const result = stored.events.find(event => event.type === "tool_result" && event.toolCallId === toolCallId && event.optimization);
    if (!result) throw new Error("对应工具调用已不存在，或没有统计记录。");
    return { events: stored.events.filter(event => (event.type === "tool_call" || event.type === "tool_result" || event.type === "tool_execution") && event.toolCallId === toolCallId) };
  }

  async listModels(project: DesktopProject): Promise<ModelChoice[]> {
    return listModelChoices(await this.configStore.load(project.path));
  }

  async listSessions(
    project: DesktopProject,
    runtime: RuntimeSnapshotsInput,
    liveEvents: ReadonlyMap<string, AgentHostEvent[]>
  ): Promise<DesktopSessionSummary[]> {
    if (project.missing) return [];
    const dataRoot = await this.storage.ensureProjectData(project);
    await ensureAgentDirs(dataRoot);
    const catalog = await listSessionCatalog(dataRoot);
    const latestRunBySession = await RuntimeEventAuthority.readLatestSessionRuns(dataRoot, [...catalog.map((item) => item.id), ...runtimeSnapshotList(runtime).map(item => item.info.sessionId)]);
    return await this.buildSessionSummaries(project, catalog, runtime, liveEvents, latestRunBySession);
  }

  async listSidebarSessions(
    project: DesktopProject,
    runtime: RuntimeSnapshotsInput,
    liveEvents: ReadonlyMap<string, AgentHostEvent[]>
  ): Promise<DesktopSessionSummary[]> {
    if (project.missing) return [];
    const dataRoot = await this.storage.ensureProjectData(project);
    const catalog = await listSessionCatalog(dataRoot, true);
    const pageIds = new Set(querySessionCatalogItems(catalog).items.map((item) => item.id));
    const visible = catalog.filter((item) => item.pinned || pageIds.has(item.id));
    const latestRuns = await RuntimeEventAuthority.readLatestSessionRuns(dataRoot, visible.map((item) => item.id));
    return visible.map((item) => desktopSessionSummary(project.id, item, runtime, liveEvents, latestRuns.get(item.id)));
  }

  private readonly sessionCatalogReads = new Map<string, Promise<SessionCatalogItem[]>>();

  async searchSessions(query: string): Promise<DesktopSessionSearchResult> {
    const normalized = query.trim().toLocaleLowerCase();
    if (!normalized) return { sessions: [], incomplete: false };
    const terms = normalized.split(/\s+/u);
    const groups = await Promise.allSettled(this.state.projects().filter(project => !project.missing).map(async project => {
      let read = this.sessionCatalogReads.get(project.path);
      if (!read) {
        read = this.dataRoot(project).then((dataRoot) => listSessionCatalog(dataRoot, true)).finally(() => { this.sessionCatalogReads.delete(project.path); });
        this.sessionCatalogReads.set(project.path, read);
      }
      const projectKeywords = `${project.name} ${project.path}`.toLocaleLowerCase();
      return (await read).flatMap(item => {
        const { firstUserMessage, updatedAt } = item.summary;
        const title = item.title ?? sessionTitle(firstUserMessage);
        const label = title.toLocaleLowerCase();
        const searchable = `${label} ${projectKeywords} ${firstUserMessage.toLocaleLowerCase()}`;
        if (!terms.every(term => searchable.includes(term))) return [];
        const rank = label === normalized ? 0 : label.startsWith(normalized) ? 1 : terms.every(term => label.includes(term)) ? 2 : 3;
        return [{ match: { id: item.id, projectId: project.id, title, firstUserMessage }, rank, updatedAt }];
      });
    }));
    const matches = groups.flatMap(group => group.status === "fulfilled" ? group.value : []);
    matches.sort((a, b) => a.rank - b.rank || b.updatedAt.localeCompare(a.updatedAt));
    return {
      sessions: matches.slice(0, 20).map(({ match }) => match),
      incomplete: groups.some(group => group.status === "rejected")
    };
  }

  async listWorkspaceSessions(
    project: DesktopProject,
    runtime: RuntimeSnapshotsInput,
    liveEvents: ReadonlyMap<string, AgentHostEvent[]>
  ): Promise<{ sessions: DesktopSessionSummary[]; sessionPage: DesktopSessionTreePage }> {
    if (project.missing) {
      return {
        sessions: [],
        sessionPage: {
          projectId: project.id,
          parentSessionId: undefined,
          revision: "sha256:empty",
          sessions: [],
          nextCursor: undefined,
          revisionChanged: false
        }
      };
    }
    const dataRoot = await this.storage.ensureProjectData(project);
    await ensureAgentDirs(dataRoot);
    const catalog = await listSessionCatalog(dataRoot, true);
    const page = querySessionCatalogItems(catalog);
    const latestRunBySession = await RuntimeEventAuthority.readLatestSessionRuns(dataRoot, [
      ...catalog.map(item => item.id), ...runtimeSnapshotList(runtime).map(item => item.info.sessionId)
    ]);
    const sessions = await this.buildSessionSummaries(project, catalog, runtime, liveEvents, latestRunBySession);
    const pageSessions = page.items.map((item) => desktopSessionSummary(
      project.id,
      item,
      runtime,
      liveEvents,
      latestRunBySession.get(item.id)
    ));
    return {
      sessions,
      sessionPage: {
        projectId: project.id,
        parentSessionId: undefined,
        revision: page.revision,
        sessions: pageSessions,
        nextCursor: page.nextCursor,
        revisionChanged: page.revisionChanged
      }
    };
  }

  async listSessionTreePage(
    project: DesktopProject,
    runtime: RuntimeSnapshotsInput,
    liveEvents: ReadonlyMap<string, AgentHostEvent[]>,
    options: DesktopSessionTreePageOptions = {}
  ): Promise<DesktopSessionTreePage> {
    if (project.missing) {
      return {
        projectId: project.id,
        parentSessionId: options.parentSessionId,
        revision: "sha256:empty",
        sessions: [],
        supplementalSessions: options.sessionIds === undefined ? undefined : [],
        nextCursor: undefined,
        revisionChanged: false
      };
    }
    const dataRoot = await this.storage.ensureProjectData(project);
    await ensureAgentDirs(dataRoot);
    const catalog = await listSessionCatalog(dataRoot, true);
    const page = querySessionCatalogItems(catalog, options satisfies SessionCatalogQuery);
    const pinnedItems = options.includePinnedSessions && !page.revisionChanged
      ? catalog.filter((item) => item.pinned)
      : undefined;
    const requestedSessionIds = options.sessionIds === undefined ? undefined : new Set(options.sessionIds);
    const supplementalItems = requestedSessionIds && !page.revisionChanged
      ? catalog.filter(item => requestedSessionIds.has(item.id))
      : undefined;
    const visible = new Map([...page.items, ...(pinnedItems ?? []), ...(supplementalItems ?? [])].map((item) => [item.id, item]));
    const latestRuns = await RuntimeEventAuthority.readLatestSessionRuns(dataRoot, [...visible.keys()]);
    const summaries = new Map([...visible].map(([id, item]) => [id, desktopSessionSummary(
      project.id, item, runtime, liveEvents, latestRuns.get(id)
    )]));
    const sessions = page.items.map((item) => summaries.get(item.id)!);
    const pinnedSessions = pinnedItems?.map((item) => summaries.get(item.id)!);
    return {
      projectId: project.id,
      parentSessionId: options.parentSessionId,
      revision: page.revision,
      sessions,
      pinnedSessions,
      supplementalSessions: supplementalItems?.map(item => summaries.get(item.id)!),
      nextCursor: page.nextCursor,
      revisionChanged: page.revisionChanged
    };
  }

  private async buildSessionSummaries(
    project: DesktopProject,
    catalog: SessionCatalogItem[],
    runtime: RuntimeSnapshotsInput,
    liveEvents: ReadonlyMap<string, AgentHostEvent[]>,
    latestRunBySession: ReadonlyMap<string, RuntimeRunRecord>
  ): Promise<DesktopSessionSummary[]> {
    const runtimes = runtimeSnapshotList(runtime);
    const sessions = catalog.map((item) => desktopSessionSummary(
      project.id,
      item,
      runtimes,
      liveEvents,
      latestRunBySession.get(item.id)
    ));
    for (const snapshot of runtimes) {
      const runtimeInfo = snapshot.info;
      if (isHeartbeatSessionId(runtimeInfo.sessionId)) continue;
      const runtimeEvents = liveEvents.get(runtimeInfo.sessionId);
      if (!runtimeEvents?.some((event) => event.type === "message.user") || sessions.some((session) => session.id === runtimeInfo.sessionId)) continue;
      const runtimeLatestRun = latestRunBySession.get(runtimeInfo.sessionId);
      const now = new Date().toISOString();
      sessions.push({
        id: runtimeInfo.sessionId,
        projectId: project.id,
        fileName: path.basename(runtimeInfo.sessionFile),
        title: "新任务",
        firstUserMessage: "",
        lastAssistantMessage: "",
        eventCount: 0,
        createdAt: now,
        updatedAt: now,
        pinned: false,
        archived: false,
        unread: false,
        labels: undefined,
        metadataRevision: undefined,
        personalization: undefined,
        hasChildren: false,
        rootSessionId: runtimeInfo.sessionId,
        parentSessionId: undefined,
        branchPoint: undefined,
        latestRun: runtimeLatestRun ? desktopRunSummary(runtimeLatestRun) : undefined,
        status: sessionStatus(runtimeInfo.sessionId, "", undefined, runtimes, liveEvents.get(runtimeInfo.sessionId), runtimeLatestRun?.status),
        resumable: undefined
      });
    }
    return [...sessions].sort((left, right) => {
      if (left.pinned !== right.pinned) return left.pinned ? -1 : 1;
      return Date.parse(right.updatedAt) - Date.parse(left.updatedAt);
    });
  }

  async readEarlierHistory(project: DesktopProject, sessionId: string, before: string) {
    if (project.missing) throw new Error(`Session not found: ${sessionId}`);
    const { events, earlierCursor } = await readSessionHistoryPage(await this.dataRoot(project), sessionId, before);
    return { events, earlierCursor };
  }

  async openSession(
    project: DesktopProject,
    sessionId: string,
    runtime: RuntimeSnapshotsInput,
    liveEvents: ReadonlyMap<string, AgentHostEvent[]>,
    browse = false
  ): Promise<DesktopSessionDocument> {
    if (project.missing) throw new Error(`Session not found: ${sessionId}`);
    const dataRoot = await this.storage.ensureProjectData(project);
    await ensureAgentDirs(dataRoot);
    // 恢复判断和执行轨迹必须基于完整历史。分页仅服务于主对话的浏览。
    const checkpoint = await new TurnStore(dataRoot, sessionId).load().then(turn => ({ turn }), (error: unknown) => ({ error }));
    const paged = browse && "turn" in checkpoint && !checkpoint.turn
      && (await readPersonalMainPointer(dataRoot) === sessionId || await readProjectMainPointer(dataRoot) === sessionId);
    // 新会话的第一条消息被接受后才落盘。这时打开先给出空的历史，内容由运行事件补上。
    const starting = runtimeSnapshotList(runtime).map(activeRun).find((run) => run?.sessionId === sessionId);
    const stored = await (paged ? readSessionHistoryPage(dataRoot, sessionId) : readStoredSessionEvents(dataRoot, sessionId)).catch((error: unknown) => {
      if (starting && (isNotFound(error) || error instanceof SessionNotFoundError)) return { events: [], sizeBytes: 0, summary: undefined };
      if (isNotFound(error)) return undefined;
      throw error;
    });
    if (!stored) throw new Error(`Session not found: ${sessionId}`);
    const catalogRecord = await readSessionCatalogRecord(dataRoot, sessionId);
    // 主对话和刚设好目标的会话先有目录记录，第一条用户消息写入前还没有事件摘要。
    const created = catalogRecord ?? (starting && { createdAt: starting.startedAt, updatedAt: starting.startedAt });
    const summary = stored.summary ?? (created ? {
      fileName: `${sessionId}.jsonl`, firstUserMessage: "", lastAssistantMessage: "", eventCount: stored.events.length,
      createdAt: created.createdAt, updatedAt: created.updatedAt
    } : undefined);
    if (!summary) throw new Error(`Session not found: ${sessionId}`);
    const item: SessionCatalogItem = {
      id: sessionId,
      fileName: summary.fileName,
      summary,
      rootSessionId: catalogRecord?.rootSessionId ?? sessionId,
      parentSessionId: catalogRecord?.parentSessionId,
      branchPoint: catalogRecord?.branchPoint,
      title: catalogRecord?.title,
      pinned: catalogRecord?.pinned,
      archived: catalogRecord?.archived,
      unread: catalogRecord?.unread,
      labels: catalogRecord?.labels,
      personalization: catalogRecord?.personalization,
      fastMode: catalogRecord?.fastMode,
      toolSelection: catalogRecord?.toolSelection,
      background: catalogRecord?.background,
      metadataRevision: catalogRecord === undefined ? undefined : sessionCatalogRecordRevision(catalogRecord),
      hasChildren: false
    };
    const session = {
      ...desktopSessionSummary(project.id, item, runtime, liveEvents, undefined),
      hasChildren: undefined
    };
    const sizeBytes = stored.sizeBytes;
    const eventCount = summary.eventCount;
    let recovery: DesktopSessionDocument["recovery"];
    try {
      if ("error" in checkpoint) throw checkpoint.error;
      const turn = checkpoint.turn;
      if (turn) {
        const replay = replaySessionEvents(stored.events, { sessionId, expectedRuntimeHighWater: turn.runtimeHighWater });
        const plan = resolveContinuationPlan(turn, replay, Number.MAX_SAFE_INTEGER);
        if (plan.action !== "finished") {
          const turnId = turn.turnId ?? turn.runtimeHighWater?.turnId;
          const paused = pausedTurnAvailable(turn, replay);
          const emptyFollowupStarted = replay.events.some((event) => event.type === "user_message"
            && event.auditOnly && event.metadata?.turnTrigger === "resume_interrupted_task"
            && event.runtime?.turnId === turnId);
          recovery = emptyFollowupStarted
            ? { canContinue: false, message: "上次继续过程已中断，请输入消息继续。", paused: false }
            : paused
            ? { canContinue: true, message: "上次任务已暂停，可以根据会话历史继续。", paused: true }
            : plan.action === "continue"
              ? { canContinue: true, message: "上次任务已中断，已保存的进度可以继续。", paused: false }
              : { canContinue: false, message: plan.message, paused: false };
        }
      }
    } catch (error) {
      recovery = { canContinue: false, message: `无法安全恢复：${error instanceof Error ? error.message : String(error)}`, paused: false };
    }
    return {
      session,
      recovery,
      earlierCursor: "earlierCursor" in stored ? stored.earlierCursor : undefined,
      events: stored.events,
      liveEvents: [...(liveEvents.get(sessionId) ?? [])],
      limits: {
        nearSizeLimit: isSessionNearLimit(sizeBytes, eventCount),
        sizeBytes,
        eventCount,
        maxSizeBytes: maxSessionFileBytes,
        maxEvents: maxSessionEvents
      }
    };
  }

  async updateSessionMetadata(
    project: DesktopProject,
    sessionId: string,
    patch: SessionCatalogMetadataPatch,
    expectedRevision?: string,
    draft = false
  ): Promise<SessionCatalogRecord> {
    return await updateSessionCatalogMetadata(this.projectRoot(project), sessionId, patch, expectedRevision, { draft });
  }

  async markSessionRead(
    project: DesktopProject,
    sessionId: string,
    expectedRevision?: string,
    onIndexRefresh?: (completion: Promise<void>) => void
  ): Promise<SessionCatalogRecord> {
    const dataRoot = await this.storage.ensureProjectData(project);
    return await updateSessionCatalogMetadata(dataRoot, sessionId, { unread: false }, expectedRevision, { onIndexRefresh });
  }

  async duplicateSession(project: DesktopProject, sessionId: string): Promise<string> {
    const targetSessionId = createSessionId();
    const dataRoot = await this.storage.ensureProjectData(project);
    const source = await readStoredSessionEvents(dataRoot, sessionId);
    const sourceEvents = source.events;
    const duplicatedEvents = rebaseForkedSessionEvents(sourceEvents);
    const content = duplicatedEvents.length ? `${duplicatedEvents.map((event) => JSON.stringify(event)).join("\n")}\n` : "";
    const sourceCatalog = await readSessionCatalogRecord(dataRoot, sessionId);
    await createSessionFile(dataRoot, targetSessionId, Buffer.from(content, "utf8"), {
      beforeWrite: async () => {
        await registerSessionBranch(dataRoot, {
          sessionId: targetSessionId,
          parentSessionId: sessionId,
          branchPoint: { kind: "event", index: source.summary?.eventCount ?? 0 }
        });
        await this.copyCatalogMetadata(dataRoot, sourceCatalog, targetSessionId);
      }
    });
    return targetSessionId;
  }

  /** 会话是否收到过这条消息，包括还在排队的。读不到内容时报错，不能当成没有收到。 */
  async hasUserMessage(projectId: string, sessionId: string, messageId: string): Promise<boolean> {
    const project = this.requireProject(projectId);
    if (project.missing) throw new Error(`Session not found: ${sessionId}`);
    try {
      const { events } = await readStoredSessionEvents(await this.storage.ensureProjectData(project), sessionId);
      return events.some((event) => event.type === "user_message" && event.messageId === messageId);
    } catch (error) {
      if (isNotFound(error)) return false;
      throw error;
    }
  }

  /** 分页时用消息 ID 定位；未分页的旧调用仍按整段历史里的序号解析。 */
  async sessionUserMessageIdAtIndex(project: DesktopProject, sessionId: string, userMessageIndex: number | string): Promise<string> {
    const dataRoot = await this.storage.ensureProjectData(project);
    const stored = await readStoredSessionEvents(dataRoot, sessionId);
    let seen = 0;
    for (const event of stored.events) {
      if (event.type !== "user_message" || event.auditOnly || event.metadata?.source === "subagent") continue;
      if (seen === userMessageIndex || event.messageId === userMessageIndex) {
        if (event.messageId === undefined) throw new Error("这条历史消息缺少版本 ID，无法在原会话中编辑。");
        return event.messageId;
      }
      seen += 1;
    }
    throw new Error("要编辑的消息已不在当前会话中。");
  }

  /** 会话记录是否还在。数据目录暂时读不到时报错，不当作已删除。 */
  async hasSession(projectId: string, sessionId: string): Promise<boolean> {
    const project = this.state.projects().find((item) => item.id === projectId);
    if (!project) return false;
    const file = sessionFilePath(await this.dataRoot(project), sessionId);
    try {
      await fs.access(file);
      return true;
    } catch (error) {
      if (isNotFound(error)) return false;
      throw error;
    }
  }

  async deleteSession(project: DesktopProject, sessionId: string): Promise<void> {
    const dataRoot = await this.storage.ensureProjectData(project);
    await deleteSessionArtifacts(dataRoot, sessionId);
    if (this.state.selectedSessionId(project.id) === sessionId) {
      await this.state.setSelectedSession(project.id, undefined);
    }
  }

  async buildSessionExport(project: DesktopProject, sessionId: string, format: "biny" | "claude"): Promise<ExportedSessionFile> {
    const dataRoot = await this.storage.ensureProjectData(project);
    return format === "claude"
      ? await exportSessionClaudeCode(dataRoot, sessionId)
      : await exportSessionBundle(dataRoot, sessionId);
  }

  async writeSessionExport(filePath: string, exported: ExportedSessionFile): Promise<void> {
    const temporary = path.join(path.dirname(filePath), `.biny-export-${randomUUID()}.tmp`);
    let created = false;
    try {
      const handle = await fs.open(temporary, "wx", 0o600);
      created = true;
      try {
        await handle.chmod(0o600);
        await fs.writeFile(handle, exported.content, { encoding: "utf8" });
        await handle.sync();
      } finally {
        await handle.close();
      }
      await moveIntoPlace(temporary, filePath);
      created = false;
    } finally {
      if (created) await fs.unlink(temporary).catch(() => undefined);
    }
  }

  async importSessionFromFile(project: DesktopProject, sourcePath: string): Promise<ImportedSession> {
    const dataRoot = await this.storage.ensureProjectData(project);
    return await importSessionFile(dataRoot, sourcePath);
  }

  private async copyCatalogMetadata(
    dataRoot: string,
    source: Pick<SessionCatalogItem, "title" | "labels" | "fastMode" | "toolSelection"> | undefined,
    targetSessionId: string
  ): Promise<void> {
    await updateSessionCatalogMetadata(dataRoot, targetSessionId, {
      title: branchSessionTitle(source?.title),
      pinned: false,
      archived: false,
      unread: false,
      labels: source?.labels === undefined ? undefined : [...source.labels],
      fastMode: source?.fastMode,
      toolSelection: source?.toolSelection
    });
  }

  async saveAttachment(project: DesktopProject, name: string, mimeType: string, bytes: Uint8Array, hiddenContext?: string, contextPending = false): Promise<DesktopAttachment> {
    const dataRoot = await this.storage.ensureProjectData(project);
    const attachment = await saveProjectAttachment(dataRoot, name, mimeType, bytes);
    if (hiddenContext) {
      try { await (contextPending ? savePendingAttachmentContext : saveAttachmentContext)(this.attachmentsRoot(project), attachment.path, hiddenContext); }
      catch (error) { const file = attachmentFilePath(this.attachmentsRoot(project), attachment.path); if (file) await fs.unlink(file); throw error; }
    }
    return { ...attachment, size: attachment.size ?? bytes.byteLength };
  }

  async updateAppshotAttachmentContext(project: DesktopProject, attachmentPath: string, context: string): Promise<boolean> {
    return await updatePendingAttachmentContext(this.attachmentsRoot(project), attachmentPath, context);
  }

  async listWorkspaceDirectory(project: DesktopProject, relativePath: string, root = project.path): Promise<DesktopWorkspaceDirectory> {
    const directoryPath = this.workspaceDirectory(project, relativePath, root);
    const stat = await fs.stat(directoryPath);
    if (!stat.isDirectory()) throw new Error(`Path is not a directory: ${relativePath}`);
    // 路径沿用请求里的写法：经符号链接进入的目录，条目留在链接名下，不会和原目录里的重复。
    const directory = slashed(path.relative(path.resolve(root), path.resolve(root, relativePath))) || ".";
    const child = (name: string): string => directory === "." ? name : `${directory}/${name}`;
    const isDirectory = async (entry: Dirent): Promise<boolean> => {
      if (!entry.isSymbolicLink()) return entry.isDirectory();
      // 指向工作区外的链接打不开，仍按文件列出。
      try { return (await fs.stat(this.workspaceDirectory(project, child(entry.name), root))).isDirectory(); }
      catch { return false; }
    };
    const entries = await Promise.all((await fs.readdir(directoryPath, { withFileTypes: true }))
      .map(async (entry): Promise<DesktopWorkspaceDirectoryEntry> => ({
        name: entry.name, path: child(entry.name), kind: await isDirectory(entry) ? "directory" : "file"
      })));
    entries.sort((left, right) => {
      if (left.kind !== right.kind) return left.kind === "directory" ? -1 : 1;
      return left.name.localeCompare(right.name);
    });
    return { path: directory, entries };
  }

  async workspaceFileIndex(project: DesktopProject, root = project.path): Promise<Awaited<ReturnType<typeof readDesktopWorkspaceFileIndex>>> {
    if (project.missing || !await directoryExists(root)) return { files: [], incomplete: true };
    const config = await this.configStore.load(project.path);
    return await readDesktopWorkspaceFileIndex(root, config.workspace.ignore);
  }

  async readWorkspaceFile(project: DesktopProject, relativePath: string, root = project.path): Promise<DesktopWorkspaceFilePreview> {
    const filePath = this.workspaceFile(project, relativePath, root);
    const isDailyNote = path.isAbsolute(relativePath) && path.dirname(relativePath) === path.join(globalConfigDir(), "memory");
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) throw new Error(`Path is not a file: ${relativePath}`);
    const previewBytes = Math.min(stat.size, filePreviewLimit);
    const buffer = Buffer.alloc(previewBytes);
    let bytesRead = 0;
    if (previewBytes) {
      const handle = await fs.open(filePath, "r");
      try {
        while (bytesRead < previewBytes) {
          const result = await handle.read(buffer, bytesRead, previewBytes - bytesRead, bytesRead);
          if (!result.bytesRead) break;
          bytesRead += result.bytesRead;
        }
      } finally {
        await handle.close();
      }
    }
    const content = buffer.subarray(0, bytesRead);
    const binary = content.includes(0);
    const truncated = stat.size > bytesRead;
    return {
      path: isDailyNote || relativePath.startsWith(attachmentPathPrefix) ? relativePath : slashed(toWorkspaceRelative(root, filePath)),
      content: binary ? undefined : truncated && bytesRead === filePreviewLimit
        ? new TextDecoder("utf-8", { ignoreBOM: true }).decode(content, { stream: true })
        : content.toString("utf8"),
      bytes: stat.size,
      binary,
      truncated
    };
  }

  async readInlineImage(project: DesktopProject, relativePath: string, thumbnail = false, root = project.path): Promise<string | undefined> {
    const mediaType = imageMediaTypes[relativePath.toLowerCase().split(".").at(-1) ?? ""];
    if (!mediaType) return undefined;
    try {
      const filePath = this.workspaceFile(project, relativePath, root);
      const stat = await fs.stat(filePath);
      if (!stat.isFile() || stat.size > inlineImageLimit) return undefined;
      if (thumbnail) {
        const { default: sharp } = await import("sharp");
        const resized = await sharp(filePath).rotate().resize(320, 320, { fit: "inside", withoutEnlargement: true }).webp({ quality: 72 }).toBuffer();
        return `data:image/webp;base64,${resized.toString("base64")}`;
      }
      return `data:${mediaType};base64,${(await fs.readFile(filePath)).toString("base64")}`;
    } catch {
      return undefined;
    }
  }

  workspaceFile(project: DesktopProject, relativePath: string, root = project.path): string {
    const configRoot = globalConfigDir();
    const globalRelative = path.relative(configRoot, relativePath);
    if (path.isAbsolute(relativePath) && /^memory[/\\]\d{4}-\d{2}-\d{2}\.md$/u.test(globalRelative)) {
      return resolveWorkspacePath(configRoot, globalRelative, []);
    }
    if (relativePath.startsWith(attachmentPathPrefix)) {
      const attachments = this.storage.attachmentsRoot(project);
      const target = attachmentFilePath(attachments, relativePath);
      if (!target) throw new Error("Invalid attachment path.");
      return resolveWorkspacePath(attachments, path.relative(attachments, target), []);
    }
    return resolveWorkspacePath(root, relativePath, ["node_modules", ".git"]);
  }

  workspaceDirectory(project: DesktopProject, relativePath: string, root = project.path): string {
    return resolveWorkspaceDirectory(root, relativePath, ["node_modules", ".git"]);
  }

  requireProject(projectIdValue: string): DesktopProject {
    const project = this.state.project(projectIdValue);
    if (!project) throw new Error(`Unknown project: ${projectIdValue}`);
    return project;
  }

  /** 会话实际使用的代码目录。会话的工作树已经合并或清理时回到项目目录。 */
  async checkout(projectIdValue: string, sessionId?: string): Promise<DesktopCheckout> {
    const project = this.requireProject(projectIdValue);
    const worktree = sessionId === undefined ? undefined
      : await new WorktreeManager(project.path, this.projectRoot(project)).get(sessionId);
    return worktree
      ? { id: `${project.id}:${worktree.sessionId}`, path: worktree.worktreePath, missing: false, project }
      : { id: project.id, path: project.path, missing: project.missing, project };
  }

  projectRoot(project: DesktopProject): string {
    return this.storage.projectRoot(project);
  }

  async dataRoot(project: DesktopProject): Promise<string> {
    return await this.storage.ensureProjectData(project);
  }

  async remoteWorkspaces(): Promise<{ id: string; name: string; path: string; workspaceRoot: string }[]> {
    const entries = await Promise.all(this.state.projects()
      .filter(project => !project.missing)
      .map(async project => await directoryExists(project.path)
        ? await this.dataRoot(project).then(workspaceRoot => ({ id: project.id, name: project.name, path: project.path, workspaceRoot }), () => undefined)
        : undefined));
    return entries.filter((entry): entry is { id: string; name: string; path: string; workspaceRoot: string } => entry !== undefined);
  }

  async globalDataRoot(): Promise<string> {
    return await this.storage.ensureGlobalData();
  }

  attachmentsRoot(project: DesktopProject): string {
    return this.storage.attachmentsRoot(project);
  }
}

/** 界面统一用斜杠写项目内的路径，Windows 也一样。 */
function slashed(value: string): string {
  return value.split(path.sep).join("/");
}

function branchSessionTitle(title: string | undefined): string | undefined {
  if (title === undefined) return undefined;
  const suffix = " 分支";
  let end = Math.min(title.length, 120 - suffix.length);
  const before = title.charCodeAt(end - 1);
  const after = title.charCodeAt(end);
  if (before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff) end -= 1;
  return `${title.slice(0, end)}${suffix}`;
}

function isAlreadyExists(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST";
}

function projectId(projectPath: string): string {
  return createHash("sha256").update(projectPath).digest("hex").slice(0, 20);
}

const directoryChecks = new Map<string, Promise<boolean>>();

/**
 * 读不到的目录一律当作不可用，一个项目出问题不能连累其他项目。
 * 失联的网络卷会让检查一直没有答复：到时间先按不可用处理，答复之前不再重复检查同一路径。
 */
async function directoryExists(directory: string): Promise<boolean> {
  let check = directoryChecks.get(directory);
  if (!check) {
    check = fs.stat(directory).then((stat) => stat.isDirectory(), () => false).finally(() => { directoryChecks.delete(directory); });
    directoryChecks.set(directory, check);
  }
  let timer: NodeJS.Timeout | undefined;
  const expired = new Promise<boolean>((resolve) => { timer = setTimeout(resolve, 3_000, false); });
  try {
    return await Promise.race([check, expired]);
  } finally {
    clearTimeout(timer);
  }
}

function desktopSessionSummary(
  projectId: string,
  item: SessionCatalogItem,
  runtime: RuntimeSnapshotsInput,
  liveEvents: ReadonlyMap<string, AgentHostEvent[]>,
  latestRun: RuntimeRunRecord | undefined
): DesktopSessionSummary {
  const summary = item.summary;
  return {
    id: item.id,
    projectId,
    fileName: summary.fileName,
    title: item.title ?? sessionTitle(summary.firstUserMessage),
    firstUserMessage: summary.firstUserMessage,
    lastAssistantMessage: summary.lastAssistantMessage,
    eventCount: summary.eventCount,
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
    pinned: item.pinned ?? false,
    archived: item.archived ?? false,
    unread: item.unread ?? false,
    labels: item.labels,
    isolation: item.isolation,
    metadataRevision: item.metadataRevision,
    personalization: item.personalization,
    fastMode: item.fastMode,
    toolSelection: item.toolSelection,
    background: item.background,
    hasChildren: item.hasChildren,
    rootSessionId: item.rootSessionId,
    parentSessionId: item.parentSessionId,
    branchPoint: item.branchPoint,
    latestRun: latestRun ? desktopRunSummary(latestRun) : undefined,
    status: sessionStatus(
      item.id,
      summary.lastAssistantMessage,
      summary.lastTurnStatus?.status,
      runtime,
      liveEvents.get(item.id),
      latestRun?.status
    ),
    resumable: sessionResumable(summary.lastTurnStatus?.resumable, liveEvents.get(item.id), latestRun ? desktopRunSummary(latestRun).resumable : undefined)
  } satisfies DesktopSessionSummary;
}

async function gitOutput(cwd: string, args: string[]): Promise<string | undefined> {
  try {
    return (await runGit(cwd, args)).stdout;
  } catch {
    return undefined;
  }
}

async function runGit(cwd: string, args: string[], timeout = 4_000): Promise<{ stdout: string; stderr: string }> {
  return await execFileAsync(programPath("git"), [
    "--no-pager",
    "--no-optional-locks",
    "-c",
    "core.fsmonitor=false",
    ...args
  ], { cwd, env: gitUserEnvironment(), timeout, maxBuffer: 16 * 1024 * 1024 });
}

/** 中途终止会留下一半新一半旧的文件，时限按大仓库和 LFS 下载给足。 */
async function switchGitBranch(project: GitDirectory, args: string[], action: string): Promise<void> {
  try {
    await runGit(project.path, ["switch", ...args], 10 * 60_000);
  } catch (error) {
    throw new Error(`${action}失败，请检查 Git 状态：${gitErrorText(error)}`);
  }
}

async function assertGitRepository(project: GitDirectory): Promise<void> {
  if (project.missing || !await directoryExists(project.path)) throw new Error("项目目录不可用，无法操作 Git 分支。");
  try {
    await runGit(project.path, ["rev-parse", "--git-dir"]);
  } catch (error) {
    if (isGitRepositoryMissing(error)) throw new Error("当前项目不是 Git 仓库。");
    throw new Error(`检查 Git 仓库失败：${gitErrorText(error)}`);
  }
}

async function assertGitRepositoryTopLevel(project: GitDirectory): Promise<string> {
  if (project.missing || !await directoryExists(project.path)) throw new Error("项目目录不可用，无法操作 Git 分支。");
  try {
    // Git appends one LF; any other trailing whitespace belongs to the path.
    return (await runGit(project.path, ["rev-parse", "--show-toplevel"])).stdout.replace(/\n$/u, "");
  } catch (error) {
    if (isGitRepositoryMissing(error)) throw new Error("当前项目不是 Git 仓库。");
    throw new Error(`检查 Git 仓库失败：${gitErrorText(error)}`);
  }
}

/** 新建的分支还没有上游，直接推送会被拒绝，第一次推送时顺便建立。 */
async function pushArguments(cwd: string): Promise<string[]> {
  if (await gitOutput(cwd, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"])) return ["push"];
  const remotes = (await gitOutput(cwd, ["remote"]) ?? "").split(/\r?\n/u).filter(Boolean);
  const remote = remotes.includes("origin") ? "origin" : remotes.length === 1 ? remotes[0] : undefined;
  return remote ? ["push", "--set-upstream", remote, "HEAD"] : ["push"];
}

async function assertCleanGitWorkspace(project: GitDirectory): Promise<void> {
  try {
    const status = await runGit(project.path, ["status", "--porcelain", "--ignore-submodules=all"], gitStatusTimeoutMs);
    if (status.stdout.trim()) throw new Error("工作区有未提交改动，不能切换分支。请先提交或清理改动。");
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("工作区有未提交改动")) throw error;
    throw new Error(`检查工作区状态失败：${gitErrorText(error)}`);
  }
}

async function assertValidBranchName(branchName: string): Promise<void> {
  try {
    await runGit(process.cwd(), ["check-ref-format", "--branch", branchName]);
  } catch {
    throw new Error(`分支名称不合法：${branchName}`);
  }
}

function normalizeBranchName(branchName: string): string {
  const normalized = branchName.trim();
  if (!normalized) throw new Error("分支名称不能为空。");
  return normalized;
}

function isGitRepositoryMissing(error: unknown): boolean {
  return /not a git repository|不是 git 仓库/iu.test(gitErrorText(error));
}

function isWorkspaceAccessDenied(error: unknown): boolean {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (code === "EACCES" || code === "EPERM") return true;
  }
  return /operation not permitted|permission denied/iu.test(gitErrorText(error));
}

function gitErrorText(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const candidate = error as { stderr?: unknown; stdout?: unknown; message?: unknown };
    const output = [candidate.stderr, candidate.stdout, candidate.message]
      .filter((value): value is string => typeof value === "string")
      .map((value) => value.trim())
      .find((value) => value.length > 0);
    if (output) return output;
  }
  return String(error);
}

function sessionTitle(firstUserMessage: string): string {
  const normalized = firstUserMessage.replace(/\s+/g, " ").trim();
  return normalized ? normalized.slice(0, 64) : "新任务";
}

function sessionStatus(
  sessionId: string,
  lastAssistantMessage: string,
  persistedStatus: SessionTurnStatus | undefined,
  runtime: RuntimeSnapshotsInput,
  events: AgentHostEvent[] | undefined,
  latestRunStatus: RuntimeRunRecord["status"] | undefined
): DesktopSessionStatus {
  const runtimes = runtimeSnapshotList(runtime);
  if (runtimes.some((snapshot) => pendingPermission(snapshot)?.sessionId === sessionId)) return "waiting_permission";
  if (runtimes.some((snapshot) => activeRun(snapshot)?.sessionId === sessionId)) return "running";
  const finalEvent = events ? [...events].reverse().find(isTerminalRunEvent) : undefined;
  if (finalEvent?.type === "run.failed") return "failed";
  if (finalEvent?.type === "run.blocked") return "blocked";
  if (finalEvent?.type === "run.incomplete") return "incomplete";
  if (finalEvent?.type === "run.cancelled") return "cancelled";
  if (finalEvent?.type === "run.aborted") return "aborted";
  if (finalEvent?.type === "run.completed") return "completed";
  if (persistedStatus) return persistedStatus;
  if (latestRunStatus === "admitted") return "running";
  if (latestRunStatus === "unknown") return "aborted";
  if (latestRunStatus) return latestRunStatus;
  return lastAssistantMessage ? "completed" : "idle";
}

function sessionResumable(
  persisted: boolean | undefined,
  events: AgentHostEvent[] | undefined,
  runResumable: boolean | undefined
): boolean | undefined {
  const finalEvent = events ? [...events].reverse().find(isTerminalRunEvent) : undefined;
  if (!finalEvent) return persisted ?? runResumable;
  return finalEvent.type === "run.blocked" || finalEvent.type === "run.incomplete"
    ? finalEvent.resumable
    : undefined;
}

function desktopRunSummary(run: RuntimeRunRecord): NonNullable<DesktopSessionSummary["latestRun"]> {
  const terminal = run.terminalPayload && typeof run.terminalPayload === "object"
    ? run.terminalPayload as Record<string, unknown> : {};
  const projection = terminal.projection && typeof terminal.projection === "object"
    ? terminal.projection as Record<string, unknown> : terminal;
  return {
    runId: run.runId,
    status: run.status,
    startedAt: run.createdAt,
    updatedAt: run.updatedAt,
    endedAt: run.terminalStatus ? run.updatedAt : undefined,
    durationMs: typeof projection.durationMs === "number" ? projection.durationMs : undefined,
    stopReason: typeof projection.stopReason === "string" ? projection.stopReason : undefined,
    resumable: typeof projection.resumable === "boolean" ? projection.resumable : undefined
  };
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
