/**
 * 在项目自己的 Host 里执行主对话交来的任务。
 *
 * 会话是这个项目的普通会话：用项目的目录、配置、AGENTS.md 和权限设置，侧栏里看得到，用户随时能打开接手。
 * 它不带后台标记，也不按个人助手的五类档位执行；Host 自己提交回合，不占用会话的写入权，桌面端照常可以接管。
 *
 * 一次交代从提交开始，到会话闲下来为止（期间插入和排队的消息都算在内），最后一轮的回复就是交回主对话的结果。
 * 之后用户自己在项目里继续聊的回合与主对话无关，不再回报。
 */
import path from "node:path";
import { readSessionCatalogRecord, deleteSessionCatalogRecord, writeSessionCatalogRecord } from "../session/catalog.js";
import { readSessionSummary } from "../session/events.js";
import { createSessionId } from "../session/recorder.js";
import { listSessionFiles } from "../session/store.js";
import { redactSecrets } from "../utils/secrets.js";
import { activeRun, pendingPermission, runtimeIsBusy, type AgentRuntimeUpdate } from "./agentEvents.js";
import type { CommandRuntime } from "./CommandRuntime.js";
import type { InteractiveRuntimeHandle } from "./InteractiveAgentRuntime.js";
import { readPersonalMain } from "./personalMain.js";
import {
  listProjectTasks, projectTaskId, pruneProjectTasks, reportProjectTask, settleInterruptedProjectTasks, writeProjectTask,
  type ProjectTask, type ProjectTaskStatus
} from "./projectTasks.js";

export interface ProjectSessionRuntime {
  runtime: InteractiveRuntimeHandle;
  commands: Pick<CommandRuntime, "userInput">;
}

export interface ProjectTaskServiceOptions {
  persistenceRoot(): string;
  /** 项目的主检出目录；独立检出的会话不在这里改文件。 */
  sharedRoot(): string;
  hostEpoch: string;
  /** 取这个项目里的会话；还没有会话文件时按目录记录新建。 */
  session(sessionId: string): Promise<ProjectSessionRuntime>;
  residentSessions(): ReadonlyArray<{ sessionId: string; runtime: InteractiveRuntimeHandle }>;
  admit<T>(sessionId: string, execute: () => Promise<T>): Promise<T>;
  canStart(): boolean;
  /** 有结果入队；主对话也在这个 Host 时尽快贴出。 */
  onNotice?(): void;
  onActivity?(): void;
  intervalMs?: number;
}

/** 主对话这次交代的来历，由主对话所在的 Host 核实后填写。 */
export interface ProjectTaskOrigin {
  projectId: string;
  projectName: string;
  parentSessionId: string;
  replyTo?: { messageId: string; text: string };
  /** 同一句话里的同一个请求得到同一个键。 */
  requestKey: string;
}

export interface ProjectTaskStart extends ProjectTaskOrigin {
  title: string;
  task: string;
  /** worktree：独立检出；shared：知道会和正在跑的任务共用目录，仍然开始。 */
  workspace?: "worktree" | "shared";
}

export interface ProjectTaskMessage extends ProjectTaskOrigin {
  sessionId: string;
  message: string;
  /** 不插进正在进行的回合，等它结束再处理。 */
  queue?: boolean;
  workspace?: "shared";
}

export type ProjectTaskDelivery = "started" | "steered" | "queued" | "answered" | "duplicate";

interface RoundResult {
  runId: string;
  status: "completed" | "failed" | "cancelled";
  reason?: string;
  /** 用户点了「立即发送」：这一轮被停下，排着的消息马上接着跑。 */
  continues?: boolean;
}

interface TrackedTask extends ProjectSessionRuntime {
  record: ProjectTask;
  currentRunId?: string;
  /** 排在用户自己那一轮后面、还没开始的消息。 */
  queuedMessageId?: string;
  outputs: Map<string, string>;
  last?: RoundResult;
  costUsd?: number;
  stopped?: boolean;
  settling?: Promise<void>;
  /** 同一条记录按顺序落盘，每次写当时最新的状态。 */
  saving: Promise<void>;
  unsubscribe(): void;
}

const taskLimit = 8_000;

/** 随这一轮交给模型的说明，不写成用户消息。只说结果会被谁看到，不改变会话的角色和规则。 */
const handoverContext = "HANDED OVER — This message was passed on from the user's main conversation with their assistant. Work in this project as usual. Your final reply is also shown there, so open with the outcome in a sentence or two.";

export class ProjectTaskService {
  private readonly tracked = new Map<string, TrackedTask>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private stopped = true;
  private recovered: Promise<void> | undefined;
  /** 查重、看目录有没有被占用和提交要连着做，这个 Host 里一次只处理一个请求。 */
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: ProjectTaskServiceOptions) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.recovered ??= this.recover().catch((error: unknown) => warn("项目任务恢复失败", error));
    // 等你回答问题没有单独的运行时事件，低频查看；没有任务时什么也不做。
    this.timer = setInterval(() => { for (const entry of this.tracked.values()) this.check(entry); }, this.options.intervalMs ?? 1_000);
    this.timer.unref?.();
  }

  /** Host 退出：不再改记录，没做完的由下次启动或主对话所在的 Host 记为中断。 */
  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    for (const entry of this.tracked.values()) entry.unsubscribe();
  }

  hasActiveWork(): boolean {
    return this.tracked.size > 0;
  }

  /** 新建一条项目会话并开始做。 */
  async create(input: ProjectTaskStart): Promise<{ task: ProjectTask; delivery: ProjectTaskDelivery }> {
    return await this.serialize(async () => {
      const root = await this.admitOrigin(input);
      const duplicate = await this.findRequest(input.requestKey);
      if (duplicate) return { task: duplicate, delivery: "duplicate" };
      const title = redactSecrets(input.title).replace(/\s+/gu, " ").trim().slice(0, 120);
      const task = requiredText(input.task, "task");
      if (!title) throw new Error("A project task needs a short title.");
      if (input.workspace === undefined) await this.assertWorkspaceFree();
      const sessionId = createSessionId();
      const now = new Date().toISOString();
      // 目录记录先写好：会话一出现就有标题，独立检出也由它决定。
      await writeSessionCatalogRecord(root, {
        version: 1, sessionId, rootSessionId: sessionId, title, isolation: input.workspace === "worktree" ? "worktree" : undefined, createdAt: now, updatedAt: now
      });
      let session: ProjectSessionRuntime;
      try {
        session = await this.options.session(sessionId);
      } catch (error) {
        await deleteSessionCatalogRecord(root, sessionId).catch(() => undefined);
        throw error;
      }
      const entry = this.track(session, {
        taskId: projectTaskId(root, sessionId), title, status: "running", projectId: input.projectId, projectName: input.projectName,
        persistenceRoot: root, sessionId, parentSessionId: input.parentSessionId, hostEpoch: this.options.hostEpoch, turn: 1,
        createdAt: now, startedAt: now, updatedAt: now, replyTo: input.replyTo,
        messageIds: input.replyTo ? [input.replyTo.messageId] : [], requests: [input.requestKey]
      });
      await this.submit(entry, task);
      return { task: entry.record, delivery: "started" };
    });
  }

  /**
   * 把话带给一条已有的会话，包括已经做完的和用户自己建的。
   * 会话在等回答时作为回答；主对话交代的那一轮正在跑时插进去；用户自己在跑的不打断，排在后面；闲着就接着原来的上下文再开一轮。
   */
  async message(input: ProjectTaskMessage): Promise<{ task: ProjectTask; delivery: ProjectTaskDelivery }> {
    return await this.serialize(async () => {
      const root = await this.admitOrigin(input);
      const message = requiredText(input.message, "message");
      if (input.sessionId === input.parentSessionId) throw new Error("That is this conversation; just answer here.");
      if (!(await listSessionFiles(root)).includes(`${input.sessionId}.jsonl`)) throw new Error(`Session ${input.sessionId} does not exist in ${input.projectName}.`);
      const catalog = await readSessionCatalogRecord(root, input.sessionId);
      if (catalog?.background) throw new Error("That is a hidden background session; use `biny background message` for it.");
      const duplicate = await this.findRequest(input.requestKey);
      if (duplicate) return { task: duplicate, delivery: "duplicate" };
      await this.tracked.get(input.sessionId)?.settling;

      const session = this.tracked.get(input.sessionId) ?? await this.options.session(input.sessionId);
      const prior = (await listProjectTasks()).find(task => task.taskId === projectTaskId(root, input.sessionId));
      const now = new Date().toISOString();
      const title = catalog?.title ?? prior?.title ?? await sessionHeadline(root, input.sessionId);
      const handed = {
        title: redactSecrets(title).replace(/\s+/gu, " ").trim().slice(0, 120) || "未命名会话",
        projectId: input.projectId, projectName: input.projectName, parentSessionId: input.parentSessionId, updatedAt: now,
        replyTo: input.replyTo, messageIds: appendUnique(prior?.messageIds, input.replyTo?.messageId), requests: appendUnique(prior?.requests, input.requestKey)
      };
      const begin = (): TrackedTask => this.track(session, {
        ...handed, taskId: projectTaskId(root, input.sessionId), status: "running", persistenceRoot: root, sessionId: input.sessionId,
        hostEpoch: this.options.hostEpoch, turn: (prior?.turn ?? 0) + 1, createdAt: prior?.createdAt ?? now, startedAt: now
      });

      const current = this.tracked.get(input.sessionId);
      const question = input.queue ? undefined : session.commands.userInput?.list()[0];
      if (question) {
        const entry = current ?? begin();
        entry.record = { ...entry.record, ...handed };
        session.commands.userInput!.answer(question.sessionId, question.runId, question.toolCallId, {
          status: "answered", answers: question.questions.map(item => ({ id: item.id, selected: [], text: message.slice(0, 4_000) }))
        });
        entry.currentRunId ??= question.runId;
        await this.save(entry);
        return { task: entry.record, delivery: "answered" };
      }
      if (runtimeIsBusy(session.runtime.getSnapshot())) {
        const steer = current !== undefined && current.queuedMessageId === undefined && !input.queue;
        const entry = current ?? begin();
        entry.record = { ...entry.record, ...handed };
        try {
          const ids = { allowUserInput: true };
          const queued = await (steer ? session.runtime.steer(message, [], ids) : session.runtime.enqueue(message, [], ids));
          if (!steer && current === undefined) entry.queuedMessageId = queued.messageId;
          await this.save(entry);
          return { task: entry.record, delivery: steer ? "steered" : "queued" };
        } catch (error) {
          // 正好在这时结束了：等它收尾，再按空闲会话处理。
          if (runtimeIsBusy(session.runtime.getSnapshot())) {
            if (current === undefined) this.release(entry);
            throw error;
          }
          this.check(entry);
          if (current === undefined) this.release(entry);
          else await entry.settling;
        }
      }
      if (input.workspace === undefined && !this.isIsolated(session.runtime)) await this.assertWorkspaceFree(input.sessionId);
      const entry = begin();
      await this.submit(entry, message);
      return { task: entry.record, delivery: "started" };
    });
  }

  /** 停下一条会话正在做的事。主对话自己让停的，不再回报。 */
  async cancel(sessionId: string, parentSessionId: string): Promise<ProjectTask | { sessionId: string; status: "idle" | "cancelled" }> {
    return await this.serialize(async () => {
      await this.assertMain(parentSessionId);
      const entry = this.tracked.get(sessionId);
      if (entry && !entry.settling) {
        const queued = entry.queuedMessageId;
        if (queued !== undefined && entry.runtime.getSnapshot().queuedMessages?.some(item => item.messageId === queued)) {
          // 只撤回排着的那句，用户自己正在跑的那一轮不动。
          await entry.runtime.removeQueuedRunMessage?.(queued);
          entry.stopped = true;
          entry.last = { runId: "", status: "cancelled" };
          this.settle(entry);
        } else {
          entry.stopped = true;
          const runId = activeRun(entry.runtime.getSnapshot())?.runId ?? entry.currentRunId;
          if (runId) entry.runtime.cancelRun(runId, "cancelled");
          this.check(entry);
        }
        // 等它真正停下再回话；停得慢的照实返回还在运行。
        for (let waited = 0; !entry.settling && waited < 5_000; waited += 50) await new Promise<void>(resolve => { setTimeout(resolve, 50); });
        await entry.settling;
        return entry.record;
      }
      const resident = this.options.residentSessions().find(item => item.sessionId === sessionId);
      const running = activeRun(resident?.runtime.getSnapshot());
      if (resident && running && resident.runtime.cancelRun(running.runId, "cancelled")) return { sessionId, status: "cancelled" };
      const record = (await listProjectTasks()).find(task => task.taskId === projectTaskId(this.options.persistenceRoot(), sessionId));
      return record ?? { sessionId, status: "idle" };
    });
  }

  private async admitOrigin(input: ProjectTaskOrigin): Promise<string> {
    if (this.stopped || !this.options.canStart()) throw new Error("Runtime Host is not accepting project tasks.");
    await this.recovered;
    await this.assertMain(input.parentSessionId);
    return path.resolve(this.options.persistenceRoot());
  }

  private async assertMain(parentSessionId: string): Promise<void> {
    if ((await readPersonalMain())?.sessionId !== parentSessionId) throw new Error("Only the user's main conversation can hand work to a project.");
  }

  private async findRequest(requestKey: string): Promise<ProjectTask | undefined> {
    return (await listProjectTasks()).find(task => task.requests.includes(requestKey));
  }

  /** 同一个检出目录里已经有会话在干活时不再开一条，免得互相改坏；由对话决定排队、独立检出还是照样开始。 */
  private async assertWorkspaceFree(except?: string): Promise<void> {
    const root = path.resolve(this.options.sharedRoot());
    const main = (await readPersonalMain())?.sessionId;
    for (const { sessionId, runtime } of this.options.residentSessions()) {
      if (sessionId === except || sessionId === main || !runtimeIsBusy(runtime.getSnapshot()) || path.resolve(runtime.getSnapshot().info.workspaceRoot) !== root) continue;
      const record = await readSessionCatalogRecord(this.options.persistenceRoot(), sessionId).catch(() => undefined);
      if (record?.background) continue;
      throw new Error(`Session ${sessionId}${record?.title ? ` ("${record.title}")` : ""} is already working in this project's folder, so a second one could overwrite its edits. `
        + "If this is part of the same work, send it to that session. If it is separate, add --worktree to work in an isolated checkout (it starts from the last commit, without uncommitted changes), or --shared when the two cannot touch the same files.");
    }
  }

  private isIsolated(runtime: InteractiveRuntimeHandle): boolean {
    return path.resolve(runtime.getSnapshot().info.workspaceRoot) !== path.resolve(this.options.sharedRoot());
  }

  private async submit(entry: TrackedTask, text: string): Promise<void> {
    await this.save(entry);
    try {
      await this.options.admit(entry.record.sessionId, async () => {
        const submit = entry.runtime.submitUserPrompt?.bind(entry.runtime) ?? entry.runtime.submitPrompt.bind(entry.runtime);
        entry.currentRunId = submit(text, [], { allowUserInput: true }, handoverContext).runId;
      });
    } catch (error) {
      this.release(entry);
      const now = new Date().toISOString();
      await writeProjectTask({ ...entry.record, status: "failed", updatedAt: now, endedAt: now, reason: errorText(error) });
      throw error;
    }
    this.options.onActivity?.();
  }

  private track(session: ProjectSessionRuntime, record: ProjectTask): TrackedTask {
    const entry: TrackedTask = { runtime: session.runtime, commands: session.commands, record, outputs: new Map(), saving: Promise.resolve(), unsubscribe: () => undefined };
    entry.unsubscribe = session.runtime.subscribe(update => { this.observe(entry, update); });
    this.tracked.set(record.sessionId, entry);
    return entry;
  }

  private release(entry: TrackedTask): void {
    entry.unsubscribe();
    if (this.tracked.get(entry.record.sessionId) === entry) this.tracked.delete(entry.record.sessionId);
    this.options.onActivity?.();
  }

  private observe(entry: TrackedTask, update: AgentRuntimeUpdate): void {
    const event = update.event;
    const queued = entry.queuedMessageId;
    // 交代的话还排在用户自己那一轮后面：那一轮的回复、费用和结局都不算这个任务的。
    if (queued !== undefined && update.snapshot.queuedMessages?.some(item => item.messageId === queued)) return;
    if (queued !== undefined && event?.type === "run.started") entry.queuedMessageId = undefined;
    if (entry.queuedMessageId !== undefined) return;
    const usage = event && "usage" in event ? event.usage : undefined;
    if (usage && typeof usage === "object" && "costUsd" in usage && typeof usage.costUsd === "number") entry.costUsd = (entry.costUsd ?? 0) + usage.costUsd;
    if (event?.type === "run.started") { entry.currentRunId = event.runId; entry.last = undefined; }
    else if (event?.type === "assistant.completed") entry.outputs.set(event.runId, event.content);
    else if (event?.type === "run.completed") entry.last = { runId: event.runId, status: "completed" };
    else if (event?.type === "run.failed") entry.last = { runId: event.runId, status: "failed", reason: event.error };
    else if (event?.type === "run.blocked") entry.last = { runId: event.runId, status: "failed", reason: event.summary };
    else if (event?.type === "run.incomplete" || event?.type === "run.aborted") entry.last = { runId: event.runId, status: "failed", reason: event.reason };
    else if (event?.type === "run.cancelled") entry.last = { runId: event.runId, status: event.reason === "paused" ? "failed" : "cancelled",
      reason: event.reason === "paused" ? "Biny 退出时暂停了。" : event.reason, continues: event.reason === "replaced" };
    this.check(entry);
  }

  private check(entry: TrackedTask): void {
    if (this.stopped || entry.settling) return;
    const snapshot = entry.runtime.getSnapshot();
    if (entry.queuedMessageId !== undefined) {
      // 排着的那句不见了、会话也闲着：用户在项目里把它撤掉了。
      if (runtimeIsBusy(snapshot) || snapshot.queuedMessages?.some(item => item.messageId === entry.queuedMessageId)) return;
      entry.last = { runId: "", status: "cancelled" };
      this.settle(entry);
      return;
    }
    if (runtimeIsBusy(snapshot)) {
      const question = entry.commands.userInput?.list()[0];
      const text = question?.questions.map(item => item.question).join("\n");
      const status: ProjectTaskStatus = pendingPermission(snapshot) ? "waiting" : question ? "waiting_user" : "running";
      if (status === entry.record.status && text === entry.record.question) return;
      entry.record = { ...entry.record, status, question: text, updatedAt: new Date().toISOString() };
      void this.save(entry).then(async () => {
        if (question && await reportProjectTask(entry.record, questionNotice(entry.record.title, question.questions), `project-ask:${entry.record.taskId}:${question.toolCallId}`)) this.options.onNotice?.();
      }).catch((error: unknown) => warn("项目任务状态没有写下", error));
      return;
    }
    if (!entry.last) return;
    // 运行时会接着把排队的消息跑成下一轮；这一轮没做成时队列停住，不再等它。
    if ((entry.last.status === "completed" || entry.last.continues) && !entry.stopped && snapshot.queuedMessages?.length) return;
    this.settle(entry);
  }

  private settle(entry: TrackedTask): void {
    entry.settling ??= this.finish(entry).catch((error: unknown) => warn("项目任务收尾失败", error)).finally(() => { this.release(entry); });
  }

  private async finish(entry: TrackedTask): Promise<void> {
    const last = entry.last!;
    const now = new Date().toISOString();
    const status = entry.stopped ? "cancelled" : last.status;
    const output = status === "completed" ? entry.outputs.get(last.runId)?.trim() : undefined;
    entry.record = {
      ...entry.record, status, updatedAt: now, endedAt: now, question: undefined, result: output, costUsd: entry.costUsd,
      reason: status === "completed" ? undefined : entry.stopped ? "主对话让它停下。" : status === "cancelled" ? "在项目里停下了。" : last.reason ?? "中途出错了"
    };
    await this.save(entry);
    await pruneProjectTasks();
    // 取消都是用户自己的决定（在主对话里说的，或在项目里点的停止），不用再告诉一遍。
    if (status === "cancelled") return;
    const content = status === "completed" ? output || `「${entry.record.title}」做完了。` : `「${entry.record.title}」没做完：${entry.record.reason ?? "中途出错了"}`;
    if (await reportProjectTask(entry.record, content)) this.options.onNotice?.();
  }

  private async save(entry: TrackedTask): Promise<void> {
    entry.saving = entry.saving.catch(() => undefined).then(async () => { await writeProjectTask(entry.record); });
    await entry.saving;
  }

  /** 上一个 Host 退出时还没做完、属于这个项目的任务。 */
  private async recover(): Promise<void> {
    const root = path.resolve(this.options.persistenceRoot());
    if (await settleInterruptedProjectTasks(async task => path.resolve(task.persistenceRoot) === root && task.hostEpoch !== this.options.hostEpoch)) this.options.onNotice?.();
  }

  private serialize<T>(work: () => Promise<T>): Promise<T> {
    const next = this.tail.then(work, work);
    this.tail = next.catch(() => undefined);
    return next;
  }
}

function questionNotice(title: string, questions: ReadonlyArray<{ question: string; options: ReadonlyArray<{ label: string }> }>): string {
  return [`「${title}」要问你：`, ...questions.map(item => `${item.question}${item.options.length ? `（${item.options.map(option => option.label).join(" / ")}）` : ""}`)].join("\n");
}

async function sessionHeadline(root: string, sessionId: string): Promise<string> {
  return (await readSessionSummary(root, sessionId).catch(() => undefined))?.firstUserMessage ?? "";
}

function appendUnique(items: readonly string[] | undefined, item: string | undefined): string[] {
  const next = [...items ?? []];
  if (item !== undefined && !next.includes(item)) next.push(item);
  return next;
}

function requiredText(value: string, label: string): string {
  const text = value.trim();
  if (!text) throw new Error(`The ${label} is empty.`);
  if (text.length > taskLimit) throw new Error(`The ${label} is longer than ${String(taskLimit)} characters; keep only what this job needs.`);
  return text;
}

function errorText(error: unknown): string {
  return redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 1_000);
}

function warn(label: string, error: unknown): void {
  console.warn(`[biny] ${label}：${errorText(error).slice(0, 500)}`);
}
