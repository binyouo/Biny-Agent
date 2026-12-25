import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { AgentConfigStore } from "../src/config/store.js";
import { DesktopProjectService } from "../src/desktop/electron/main/DesktopProjectService.js";
import { DesktopStateStore } from "../src/desktop/electron/main/DesktopStateStore.js";
import { DesktopUserDataStore } from "../src/desktop/electron/main/DesktopUserDataStore.js";
import type { DesktopProject } from "../src/desktop/protocol.js";
import { WorktreeManager } from "../src/runtime/host/worktree.js";
import { gitUserEnvironment } from "../src/tools/git/environment.js";

const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "biny-project-git-")));
after(() => { rmSync(root, { recursive: true, force: true }); });

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}

function repository(name: string): string {
  const directory = path.join(root, name);
  mkdirSync(directory);
  git(directory, "init", "-b", "main");
  git(directory, "config", "user.name", "t");
  git(directory, "config", "user.email", "t@example.com");
  writeFileSync(path.join(directory, "kept.txt"), "一\n");
  writeFileSync(path.join(directory, "other.txt"), "一\n");
  git(directory, "add", ".");
  git(directory, "commit", "-m", "init");
  return directory;
}

async function service(name: string) {
  const state = new DesktopStateStore(path.join(root, `${name}-state.json`));
  await state.load();
  const storage = new DesktopUserDataStore(path.join(root, `${name}-data`));
  await storage.initialize();
  return { state, projects: new DesktopProjectService(state, storage, {} as AgentConfigStore) };
}

test("一个读不了的项目只把自己标为不可用", async () => {
  const { projects } = await service("broken");
  const healthy = await projects.createProject(repository("healthy"));
  const lost = path.join(root, "lost");
  mkdirSync(path.join(lost, "project"), { recursive: true });
  const broken = await projects.createProject(path.join(lost, "project"));
  // 上级目录变成了文件：读取时报的不是「不存在」。
  rmSync(lost, { recursive: true });
  writeFileSync(lost, "");
  const byId = new Map((await projects.refreshAllProjects()).map((project) => [project.id, project]));
  assert.deepEqual([byId.get(broken.id)?.missing, byId.get(healthy.id)?.missing, byId.get(healthy.id)?.branch], [true, false, "main"]);
  assert.deepEqual((await projects.remoteWorkspaces()).map((project) => project.id), [healthy.id]);
});

async function commit(projects: DesktopProjectService, project: DesktopProject, paths: string[]): Promise<void> {
  const { revision } = await projects.projectGitStatus(project.id);
  await projects.commitProjectFiles(project.id, { message: "change", paths, revision });
}

test("已暂存的删除、改名和取消跟踪都能按文件提交", async () => {
  const directory = repository("staged");
  const { projects } = await service("staged");
  const project = await projects.createProject(directory);

  git(directory, "rm", "other.txt");
  await commit(projects, project, ["other.txt"]);
  assert.equal(git(directory, "ls-files"), "kept.txt\n");

  git(directory, "mv", "kept.txt", "renamed.txt");
  writeFileSync(path.join(directory, "new.txt"), "新\n");
  await commit(projects, project, ["kept.txt", "renamed.txt", "new.txt"]);
  assert.equal(git(directory, "ls-files"), "new.txt\nrenamed.txt\n");

  // 取消跟踪后文件仍在磁盘上，提交不能把它重新加回去。
  git(directory, "rm", "--cached", "new.txt");
  writeFileSync(path.join(directory, "renamed.txt"), "改过\n");
  assert.deepEqual((await projects.projectGitStatus(project.id)).files, [{ path: "new.txt", status: "D " }, { path: "renamed.txt", status: " M" }]);
  await commit(projects, project, ["new.txt", "renamed.txt"]);
  assert.equal(git(directory, "ls-files"), "renamed.txt\n");
  assert.equal(git(directory, "show", "HEAD:renamed.txt"), "改过\n");
  assert.ok(existsSync(path.join(directory, "new.txt")));

  // 还有别的已暂存改动没选时，不能顺带提交它们。
  git(directory, "add", "new.txt");
  git(directory, "commit", "-m", "track again");
  git(directory, "rm", "--cached", "new.txt");
  writeFileSync(path.join(directory, "staged.txt"), "暂存\n");
  git(directory, "add", "staged.txt");
  await assert.rejects(commit(projects, project, ["new.txt"]), /一起提交/u);
  assert.equal(git(directory, "log", "-1", "--format=%s"), "track again\n");
});

test("系统里的 Git 配置和身份照常生效，外层 Git 进程的变量不带进来", () => {
  const before = { ...process.env };
  try {
    Object.assign(process.env, { GIT_DIR: "/elsewhere/.git", GIT_INDEX_FILE: "/elsewhere/index", GIT_SSH_COMMAND: "ssh -i key", GIT_AUTHOR_NAME: "作者" });
    delete process.env.GIT_CONFIG_NOSYSTEM;
    const environment = gitUserEnvironment();
    assert.deepEqual([environment.GIT_DIR, environment.GIT_INDEX_FILE, environment.GIT_CONFIG_NOSYSTEM], [undefined, undefined, undefined]);
    assert.deepEqual([environment.GIT_SSH_COMMAND, environment.GIT_AUTHOR_NAME, environment.GIT_TERMINAL_PROMPT], ["ssh -i key", "作者", "0"]);
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
    Object.assign(process.env, before);
  }
});

test("独立工作树不会让主检出显示有改动", async () => {
  const directory = repository("worktree");
  const { projects } = await service("worktree");
  const project = await projects.createProject(directory);
  const manager = new WorktreeManager(directory, await projects.dataRoot(project));
  await manager.ensure("session-one");
  assert.equal(git(directory, "status", "--porcelain"), "");
  assert.equal((await projects.inspectProject(project)).dirty, false);
  await projects.createProjectBranch(project.id, "feature");
  assert.equal(git(directory, "branch", "--show-current"), "feature\n");
  // 之前建好的工作树在下次启动时补上。
  const ignore = path.join(directory, ".biny", "worktrees", ".gitignore");
  rmSync(ignore);
  await manager.reconcile();
  assert.equal(readFileSync(ignore, "utf8"), "*\n");
});

test("独立工作树会话的文件、提交和推送都针对它自己的检出", async () => {
  const directory = repository("checkout");
  const remote = path.join(root, "checkout-remote.git");
  git(root, "init", "--bare", "-b", "main", remote);
  git(directory, "remote", "add", "origin", remote);
  const { projects } = await service("checkout");
  const project = await projects.createProject(directory);
  const { worktreePath, branch } = await new WorktreeManager(directory, await projects.dataRoot(project)).ensure("session-one");
  writeFileSync(path.join(worktreePath, "kept.txt"), "工作树\n");

  const checkout = await projects.checkout(project.id, "session-one");
  assert.deepEqual([checkout.id, checkout.path], [`${project.id}:session-one`, worktreePath]);
  assert.equal((await projects.readWorkspaceFile(project, "kept.txt", checkout.path)).content, "工作树\n");
  assert.equal((await projects.readWorkspaceFile(project, "kept.txt")).content, "一\n");

  assert.deepEqual((await projects.projectGitStatus(project.id)).files, []);
  const { files, revision } = await projects.projectGitStatus(project.id, "session-one");
  assert.deepEqual(files, [{ path: "kept.txt", status: " M" }]);
  const committed = await projects.commitProjectFiles(project.id, { message: "change", paths: ["kept.txt"], revision }, "session-one");
  assert.deepEqual([committed.branch, committed.files], [branch, []]);
  assert.equal(git(directory, "log", "-1", "--format=%s", "main"), "init\n");

  // 新分支还没有上游，第一次推送时建立，之后照常推送。
  await projects.projectGitRemote(project.id, "push", "session-one");
  assert.equal(git(remote, "log", "-1", "--format=%s", branch), "change\n");
  assert.equal(git(worktreePath, "rev-parse", "--abbrev-ref", "@{upstream}"), `origin/${branch}\n`);
  await projects.projectGitRemote(project.id, "push", "session-one");

  // 没有工作树的会话，以及工作树已经清理的会话，都回到项目目录。
  await new WorktreeManager(directory, await projects.dataRoot(project)).remove("session-one");
  for (const session of [undefined, "session-one", "session-two"]) {
    assert.deepEqual([(await projects.checkout(project.id, session)).id, (await projects.checkout(project.id, session)).path], [project.id, directory]);
  }
});
