/**
 * 主对话一侧的跨项目调度：找项目、列会话、核实是不是主对话在交代、把请求转给项目自己的 Host，再看着它们的状态。
 *
 * 找哪个项目、续哪条会话由对话里的模型决定，这里不猜。会话由项目自己的 Host 建和跑（见 projectTaskService.ts），
 * 这里不读别的项目的会话内容，也不替它们批准任何操作。
 */
import { createHash } from "node:crypto";
import path from "node:path";
import { listSessionCatalog, readSessionCatalogRecord, type SessionCatalogItem } from "../session/catalog.js";
import { listSessionFiles } from "../session/store.js";
import { redactSecrets } from "../utils/secrets.js";
import { readPersonalMain, readPersonalMainPointer } from "./personalMain.js";
import { latestPersonalUserMessage } from "./personalRoutines.js";
import { readProjectRegistry, resolveRegisteredProject, type RegisteredProject } from "./projectRegistry.js";
import type { ProjectTaskMessage, ProjectTaskOrigin, ProjectTaskService, ProjectTaskStart } from "./projectTaskService.js";
import { isActiveProjectTask, listProjectTasks, settleInterruptedProjectTasks, type ProjectTask } from "./projectTasks.js";

export type ProjectSessionState = "running" | "waiting" | "idle";

/** 另一个项目的 Host。 */
export interface ProjectHostConnection {
  create(input: ProjectTaskStart): Promise<unknown>;
  message(input: ProjectTaskMessage): Promise<unknown>;
  cancel(sessionId: string, parentSessionId: string): Promise<unknown>;
  states(): Promise<Map<string, ProjectSessionState>>;
  close(): Promise<void>;
}

export interface PersonalProjectsOptions {
  persistenceRoot(): string;
  /** 主对话就在要去的项目里时直接用这个 Host 的服务。 */
  local: ProjectTaskService;
  localStates(): Map<string, ProjectSessionState>;
  /** spawn 为 false 时只连已经在跑的 Host，没在跑返回 undefined。 */
  connect(project: RegisteredProject, spawn: boolean): Promise<ProjectHostConnection | undefined>;
  /** 正在执行这个任务的 Host 还在不在。 */
  hostAlive(task: ProjectTask): Promise<boolean>;
  /** 核实请求来自主对话里正在进行的、用户引出的回合；不是时抛错。返回那一轮的 runId。 */
  authorize(sessionId: string, scope: string | undefined): Promise<string>;
  onNotice?(): void;
  intervalMs?: number;
}

/** 主对话发出的请求都带上会话和这一轮的命令凭证。 */
export interface PersonalProjectCaller {
  sessionId: string;
  scope?: string;
}

const sessionPageLimit = 20;

export class PersonalProjects {
  private timer: ReturnType<typeof setInterval> | undefined;
  private checking: Promise<void> | undefined;
  private stopped = true;
  /** 主对话在这里、交出去的任务还没完：这个 Host 要留着贴结果。 */
  private watching = false;

  constructor(private readonly options: PersonalProjectsOptions) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.timer = setInterval(() => { this.requestCheck(); }, this.options.intervalMs ?? 3_000);
    this.timer.unref?.();
    this.requestCheck();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  hasActiveWork(): boolean {
    return this.watching;
  }

  /** 一个项目最近的会话，带开头、最近的回复和现在的状态，够判断是不是同一件事；query 只把对得上的排到前面。 */
  async sessions(reference: string, options: { query?: string; limit?: number } = {}): Promise<unknown> {
    const project = resolveRegisteredProject(await this.available(), reference);
    const [catalog, tasks, states, main] = await Promise.all([listSessionCatalog(project.path, true), this.tasks(), this.states(project), readPersonalMain()]);
    const byId = new Map(tasks.filter(task => path.resolve(task.persistenceRoot) === path.resolve(project.path)).map(task => [task.sessionId, task]));
    const terms = options.query?.toLocaleLowerCase().split(/\s+/u).filter(Boolean) ?? [];
    const rank = (item: SessionCatalogItem): number => {
      const text = `${item.title ?? ""} ${item.summary.firstUserMessage} ${item.summary.lastAssistantMessage}`.toLocaleLowerCase();
      return terms.filter(term => text.includes(term)).length;
    };
    const visible = catalog.filter(item => !item.background && !item.archived && item.id !== main?.sessionId)
      .map(item => ({ item, rank: rank(item) }))
      .sort((left, right) => right.rank - left.rank || right.item.summary.updatedAt.localeCompare(left.item.summary.updatedAt));
    return {
      project: { id: project.id, name: project.name, path: project.path },
      sessions: visible.slice(0, options.limit ?? sessionPageLimit).map(({ item, rank: matched }) => {
        const task = byId.get(item.id);
        return {
          sessionId: item.id, title: item.title, matchesQuery: terms.length ? matched > 0 : undefined,
          state: task && isActiveProjectTask(task) ? task.status : states.get(item.id) ?? "idle",
          lastTask: task && !isActiveProjectTask(task) ? { status: task.status, endedAt: task.endedAt } : undefined,
          updatedAt: item.summary.updatedAt, isolation: item.isolation,
          firstMessage: excerpt(item.summary.firstUserMessage, 200), lastReply: excerpt(item.summary.lastAssistantMessage, 300)
        };
      }),
      more: Math.max(0, visible.length - (options.limit ?? sessionPageLimit))
    };
  }

  /** 交出去的任务现在怎样；指定会话时带完整的最终回复，不是主对话交代的会话也能看。 */
  async status(sessionId?: string): Promise<unknown> {
    await this.settleInterrupted();
    const tasks = await this.tasks();
    if (sessionId === undefined) {
      const active = tasks.filter(isActiveProjectTask);
      return [...active, ...tasks.filter(task => !isActiveProjectTask(task)).slice(0, Math.max(0, sessionPageLimit - active.length))].map(task => view(task, 400));
    }
    const task = tasks.find(item => item.sessionId === sessionId);
    if (task && isActiveProjectTask(task)) return view(task);
    const project = await this.locate(sessionId);
    const [state, catalog] = await Promise.all([
      this.states(project).then(states => states.get(sessionId) ?? "idle"),
      listSessionCatalog(project.path, true).then(items => items.find(item => item.id === sessionId))
    ]);
    return {
      ...task ? view(task) : { project: project.name, sessionId, title: catalog?.title }, sessionState: state,
      lastReply: task?.result === undefined ? excerpt(catalog?.summary.lastAssistantMessage, 8_000) : undefined, updatedAt: catalog?.summary.updatedAt
    };
  }

  async create(caller: PersonalProjectCaller, input: { project: string; title: string; task: string; workspace?: "worktree" | "shared" }): Promise<unknown> {
    const runId = await this.options.authorize(caller.sessionId, caller.scope);
    const project = resolveRegisteredProject(await this.available(), input.project);
    const origin = await this.origin(caller.sessionId, runId, project, ["start", input.title]);
    const result = await this.withHost(project, async host => await host.create({ ...origin, title: input.title, task: input.task, workspace: input.workspace }));
    this.watching = true;
    return outcome(result);
  }

  async message(caller: PersonalProjectCaller, input: { sessionId: string; message: string; queue?: boolean; workspace?: "shared" }): Promise<unknown> {
    const runId = await this.options.authorize(caller.sessionId, caller.scope);
    const project = await this.locate(input.sessionId);
    const origin = await this.origin(caller.sessionId, runId, project, ["send", input.sessionId, input.message]);
    const result = await this.withHost(project, async host => await host.message({ ...origin, sessionId: input.sessionId, message: input.message, queue: input.queue, workspace: input.workspace }));
    this.watching = true;
    return outcome(result);
  }

  async cancel(caller: PersonalProjectCaller, sessionId: string): Promise<unknown> {
    await this.options.authorize(caller.sessionId, caller.scope);
    const project = await this.locate(sessionId);
    await this.settleInterrupted();
    const host = await this.host(project, false);
    if (!host) {
      const task = (await this.tasks()).find(item => item.sessionId === sessionId);
      return task ? view(task) : { project: project.name, sessionId, status: "idle" };
    }
    try {
      const result = await host.cancel(sessionId, caller.sessionId);
      return isTask(result) ? view(result) : result;
    } finally {
      await host.close();
    }
  }

  private async origin(parentSessionId: string, runId: string, project: RegisteredProject, request: readonly string[]): Promise<ProjectTaskOrigin> {
    const asked = await latestPersonalUserMessage(this.options.persistenceRoot(), parentSessionId);
    return {
      projectId: project.id, projectName: project.name, parentSessionId,
      replyTo: asked?.messageId ? { messageId: asked.messageId, text: asked.text } : undefined,
      requestKey: createHash("sha256").update(JSON.stringify([parentSessionId, asked?.messageId ?? runId, path.resolve(project.path), ...request.map(part => part.trim())])).digest("hex").slice(0, 40)
    };
  }

  private async withHost<T>(project: RegisteredProject, use: (host: ProjectHostConnection) => Promise<T>): Promise<T> {
    const host = await this.host(project, true);
    if (!host) throw new Error(`${project.name} could not be started.`);
    try { return await use(host); }
    finally { await host.close(); }
  }

  private async host(project: RegisteredProject, spawn: boolean): Promise<ProjectHostConnection | undefined> {
    if (path.resolve(project.path) !== path.resolve(this.options.persistenceRoot())) return await this.options.connect(project, spawn);
    const { local, localStates } = this.options;
    return {
      create: async input => await local.create(input), message: async input => await local.message(input),
      cancel: async (sessionId, parent) => await local.cancel(sessionId, parent), states: async () => localStates(), close: async () => undefined
    };
  }

  /** 会话现在在不在跑；项目的 Host 没开着就是都没在跑，读不到时不猜。 */
  private async states(project: RegisteredProject): Promise<Map<string, ProjectSessionState>> {
    const host = await this.host(project, false).catch(() => undefined);
    if (!host) return new Map();
    try { return await host.states(); }
    finally { await host.close(); }
  }

  /** 用户的项目，不含个人助手自己的文件夹。 */
  private async available(): Promise<RegisteredProject[]> {
    const home = (await readPersonalMain())?.homeRoot;
    return (await readProjectRegistry()).filter(project => home === undefined || path.resolve(project.path) !== path.resolve(home));
  }

  private async locate(sessionId: string): Promise<RegisteredProject> {
    const projects = await this.available();
    const task = (await this.tasks()).find(item => item.sessionId === sessionId);
    const known = task && projects.find(project => path.resolve(project.path) === path.resolve(task.persistenceRoot));
    if (known) return known;
    for (const project of projects) {
      if (!(await listSessionFiles(project.path).catch((): string[] => [])).includes(`${sessionId}.jsonl`)) continue;
      if ((await readSessionCatalogRecord(project.path, sessionId))?.background) break;
      return project;
    }
    throw new Error(`No project has a session ${sessionId}. List a project's sessions with \`biny project sessions <project> --json\`.`);
  }

  private async tasks(): Promise<ProjectTask[]> {
    return await listProjectTasks();
  }

  private async settleInterrupted(): Promise<boolean> {
    const settled = await settleInterruptedProjectTasks(async task => !await this.options.hostAlive(task));
    if (settled) this.options.onNotice?.();
    return settled;
  }

  private requestCheck(): void {
    if (this.stopped || this.checking) return;
    this.checking = this.checkTasks().catch((error: unknown) => {
      console.warn(`[biny] 查看项目任务失败：${redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 300)}`);
    }).finally(() => { this.checking = undefined; });
  }

  /** 只有主对话所在的 Host 看着：有没有做完的要贴，执行的 Host 有没有意外退出。 */
  private async checkTasks(): Promise<void> {
    if (await readPersonalMainPointer(this.options.persistenceRoot()) === undefined) {
      this.watching = false;
      return;
    }
    let active = (await this.tasks()).some(isActiveProjectTask);
    if (active && await this.settleInterrupted()) {
      active = (await this.tasks()).some(isActiveProjectTask);
    }
    // 结果由项目的 Host 写进队列，这边看到任务结束就去取，不等投递的低频轮询。
    if (active || this.watching) this.options.onNotice?.();
    this.watching = active;
  }
}

/** 返回值里写明这只是开始：主对话里有之前贴回的结果，模型容易照着样子替还没做完的任务编一条。 */
function outcome(result: unknown): unknown {
  const { task, delivery } = result as { task: ProjectTask; delivery: string };
  const { result: _previous, ...current } = view(task);
  return { delivery, ...current, next: isActiveProjectTask(task) ? "The work has only started and its result is not known yet. Tell the user it is under way and stop there; the result is posted here when it is ready." : undefined };
}

/** 给模型看的任务状态；去掉只供程序用的字段。 */
function view(task: ProjectTask, resultLimit = 8_001): Record<string, unknown> {
  return {
    sessionId: task.sessionId, project: task.projectName, title: task.title, status: task.status,
    startedAt: task.startedAt, endedAt: task.endedAt, question: task.question, reason: task.reason, result: excerpt(task.result, resultLimit)
  };
}

function isTask(value: unknown): value is ProjectTask {
  return typeof value === "object" && value !== null && "taskId" in value;
}

function excerpt(text: string | undefined, limit: number): string | undefined {
  const value = text === undefined ? "" : redactSecrets(text).trim();
  if (!value) return undefined;
  return value.length > limit ? `${value.slice(0, limit)}…` : value;
}
