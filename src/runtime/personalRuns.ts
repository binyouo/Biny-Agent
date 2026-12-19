/**
 * 个人助手的后台会话与后台运行。
 *
 * 例行检查、例行任务和后台运行各自在一个隐藏会话里跑，会话目录里带后台标记，侧栏和手机列表据此不显示它们
 * （置顶后照常显示）。
 *
 * 后台运行由主对话派出（`biny background start`），建在主对话所在的项目里，拿到完整工具，
 * 按个人助手的五类档位执行：遇到「先问我」时走普通的授权请求挂起，桌面横幅和手机「等你授权」都能处理，
 * 批准后这一类操作 30 分钟内不再问（见 personalPolicy.ts）；授权请求 24 小时没处理就取消。
 * 结束后结论进通知队列，原样贴回当前主对话（主对话换了也贴到新的那条）。
 *
 * 运行记录一条一个文件，放在个人助手的全局状态目录：只有建它的 Host 改写，各处都能列出。
 * Host 重启时还没结束的运行不再继续，记为中断并在主对话里说一句。
 */
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { readSessionCatalogRecord, updateSessionCatalogMetadata, writeSessionCatalogRecord, type SessionBackground } from "../session/catalog.js";
import { redactSecrets } from "../utils/secrets.js";
import { mapConcurrent } from "../utils/concurrency.js";
import { pendingPermission, runtimeIsBusy, type AgentRuntimeUpdate } from "./agentEvents.js";
import type { InteractiveRuntimeHandle } from "./InteractiveAgentRuntime.js";
import { readPersonalRunSettings } from "./personalPolicy.js";
import { isPersonalWorkspace, personalStateDir } from "./personalMain.js";
import { enqueuePersonalNotice, type PersonalReplyTo } from "./personalNotices.js";
import { latestPersonalUserMessage } from "./personalRoutines.js";

/** 给刚建好的会话打上后台标记；会话可能还没有目录记录，这时直接建一条。 */
export async function markBackgroundSession(persistenceRoot: string, sessionId: string, background: SessionBackground): Promise<void> {
  if (await readSessionCatalogRecord(persistenceRoot, sessionId)) {
    await updateSessionCatalogMetadata(persistenceRoot, sessionId, { background });
    return;
  }
  const now = new Date().toISOString();
  await writeSessionCatalogRecord(persistenceRoot, { version: 1, sessionId, rootSessionId: sessionId, background, createdAt: now, updatedAt: now });
}

/** 例行任务（含主动问候）一次运行的结果；「例行任务」页的最近运行和今天的费用据此显示。 */
export interface PersonalRoutineRun {
  fireId: string;
  automationId: string;
  persistenceRoot: string;
  sessionId: string;
  status: "completed" | "failed" | "cancelled";
  startedAt: string;
  endedAt: string;
  costUsd?: number;
  reason?: string;
}

const routineRunSchema = z.object({
  fireId: z.string().min(1).max(200),
  automationId: z.string().min(1).max(200),
  persistenceRoot: z.string().min(1),
  sessionId: z.string().min(1).max(200),
  status: z.enum(["completed", "failed", "cancelled"]),
  startedAt: z.string(),
  endedAt: z.string(),
  costUsd: z.number().nonnegative().optional(),
  reason: z.string().max(1000).optional()
}).strict();
const routineRunLimit = 1_000;
const routineRunDir = (): string => path.join(personalStateDir(), "routine-runs");

export async function recordPersonalRoutineRun(run: PersonalRoutineRun): Promise<void> {
  const record = routineRunSchema.parse({ ...run, persistenceRoot: path.resolve(run.persistenceRoot), reason: run.reason === undefined ? undefined : redactSecrets(run.reason).slice(0, 1000) });
  const target = path.join(routineRunDir(), `${createHash("sha256").update(record.fireId).digest("hex").slice(0, 40)}.json`);
  await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const temporary = path.join(path.dirname(target), `.${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temporary, `${JSON.stringify(record)}\n`, { mode: 0o600, flag: "wx" });
    await fs.rename(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true });
  }
  cachedRoutineRunDir = undefined;
  const names = await fs.readdir(routineRunDir()).catch(() => []);
  if (names.length > routineRunLimit) {
    const runs = await listPersonalRoutineRuns();
    for (const old of runs.slice(routineRunLimit)) {
      await fs.rm(path.join(routineRunDir(), `${createHash("sha256").update(old.fireId).digest("hex").slice(0, 40)}.json`), { force: true });
    }
    cachedRoutineRunDir = undefined;
  }
}

let cachedRoutineRunDir: {
  dir: string;
  mtimeMs: number;
  ctimeMs: number;
  entries: Map<string, { mtimeMs: number; size: number; run: PersonalRoutineRun | undefined }>;
  result: PersonalRoutineRun[];
} | undefined;

/** 全部例行运行记录，最新的在前。 */
export async function listPersonalRoutineRuns(): Promise<PersonalRoutineRun[]> {
  const dir = routineRunDir();
  let dirStat;
  try {
    dirStat = await fs.stat(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      cachedRoutineRunDir = undefined;
      return [];
    }
    throw error;
  }
  if (cachedRoutineRunDir && cachedRoutineRunDir.dir === dir && cachedRoutineRunDir.mtimeMs === dirStat.mtimeMs && cachedRoutineRunDir.ctimeMs === dirStat.ctimeMs) {
    return [...cachedRoutineRunDir.result];
  }
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      cachedRoutineRunDir = undefined;
      return [];
    }
    throw error;
  }
  const previousEntries = cachedRoutineRunDir?.dir === dir ? cachedRoutineRunDir.entries : new Map();
  const nextEntries = new Map<string, { mtimeMs: number; size: number; run: PersonalRoutineRun | undefined }>();
  const runs = await mapConcurrent(names.filter(name => name.endsWith(".json")), 16, async (name) => {
    const filePath = path.join(dir, name);
    try {
      const stat = await fs.stat(filePath);
      const hit = previousEntries.get(name);
      if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) {
        nextEntries.set(name, hit);
        return hit.run;
      }
      const parsed = routineRunSchema.safeParse(JSON.parse(await fs.readFile(filePath, "utf8")));
      const run = parsed.success ? parsed.data : undefined;
      nextEntries.set(name, { mtimeMs: stat.mtimeMs, size: stat.size, run });
      return run;
    } catch {
      return undefined;
    }
  });
  const result = runs.filter((run): run is PersonalRoutineRun => run !== undefined).sort((left, right) => right.startedAt.localeCompare(left.startedAt));
  cachedRoutineRunDir = { dir, mtimeMs: dirStat.mtimeMs, ctimeMs: dirStat.ctimeMs, entries: nextEntries, result };
  return [...result];
}

export type PersonalRunStatus = "running" | "waiting" | "completed" | "failed" | "cancelled";

export interface PersonalRun {
  runId: string;
  title: string;
  status: PersonalRunStatus;
  /** 运行所在项目的数据根和隐藏会话。 */
  persistenceRoot: string;
  sessionId: string;
  /** 派出它的主对话。 */
  parentSessionId: string;
  createdAt: string;
  updatedAt: string;
  endedAt?: string;
  /** 开始等授权的时间；不在等时为空。 */
  waitingSince?: string;
  /** 失败或取消的原因，已脱敏。 */
  reason?: string;
  /** 这次运行各轮的费用之和；用量没有价格时为空。 */
  costUsd?: number;
  /** 派它出去时你在主对话里说的那句；结论贴回时挂「回复自」。 */
  replyTo?: { messageId: string; text: string };
}

const runIdPattern = /^bg-[a-f0-9]{12}$/u;
const runSchema = z.object({
  runId: z.string().regex(runIdPattern),
  title: z.string().min(1).max(120),
  status: z.enum(["running", "waiting", "completed", "failed", "cancelled"]),
  persistenceRoot: z.string().min(1),
  sessionId: z.string().min(1).max(200),
  parentSessionId: z.string().min(1).max(200),
  createdAt: z.string(),
  updatedAt: z.string(),
  endedAt: z.string().optional(),
  waitingSince: z.string().optional(),
  reason: z.string().max(1000).optional(),
  costUsd: z.number().nonnegative().optional(),
  replyTo: z.object({ messageId: z.string().min(1).max(200), text: z.string().max(400) }).strict().optional()
}).strict();
/** 结束的记录只留最近这些。 */
const settledLimit = 200;
const taskLimit = 8_000;
/** 授权请求等这么久没人处理就取消这次运行。 */
export const personalApprovalTimeoutMs = 24 * 60 * 60_000;

const runDir = (): string => path.join(personalStateDir(), "runs");
const runFile = (runId: string): string => path.join(runDir(), `${runId}.json`);

async function readRun(file: string): Promise<PersonalRun | undefined> {
  let raw: string;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  let value: unknown;
  try { value = JSON.parse(raw); } catch { value = undefined; }
  const parsed = runSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

async function writeRun(run: PersonalRun): Promise<void> {
  const target = runFile(run.runId);
  await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const temporary = path.join(path.dirname(target), `.${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temporary, `${JSON.stringify(runSchema.parse(run))}\n`, { mode: 0o600, flag: "wx" });
    await fs.rename(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true });
  }
  cachedRunDir = undefined;
}

let cachedRunDir: {
  dir: string;
  mtimeMs: number;
  ctimeMs: number;
  entries: Map<string, { mtimeMs: number; size: number; run: PersonalRun | undefined }>;
  result: PersonalRun[];
} | undefined;

/** 全部后台运行，最新的在前。 */
export async function listPersonalRuns(): Promise<PersonalRun[]> {
  const dir = runDir();
  let dirStat;
  try {
    dirStat = await fs.stat(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      cachedRunDir = undefined;
      return [];
    }
    throw error;
  }
  if (cachedRunDir && cachedRunDir.dir === dir && cachedRunDir.mtimeMs === dirStat.mtimeMs && cachedRunDir.ctimeMs === dirStat.ctimeMs) {
    return [...cachedRunDir.result];
  }
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      cachedRunDir = undefined;
      return [];
    }
    throw error;
  }
  const previousEntries = cachedRunDir?.dir === dir ? cachedRunDir.entries : new Map();
  const nextEntries = new Map<string, { mtimeMs: number; size: number; run: PersonalRun | undefined }>();
  const validNames = names.filter(name => runIdPattern.test(name.replace(/\.json$/u, "")));
  const runs = await mapConcurrent(validNames, 16, async (name) => {
    const filePath = path.join(dir, name);
    try {
      const stat = await fs.stat(filePath);
      const hit = previousEntries.get(name);
      if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) {
        nextEntries.set(name, hit);
        return hit.run;
      }
      const run = await readRun(filePath);
      nextEntries.set(name, { mtimeMs: stat.mtimeMs, size: stat.size, run });
      return run;
    } catch {
      return undefined;
    }
  });
  const result = runs.filter((run): run is PersonalRun => run !== undefined).sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  cachedRunDir = { dir, mtimeMs: dirStat.mtimeMs, ctimeMs: dirStat.ctimeMs, entries: nextEntries, result };
  return [...result];
}

async function pruneSettled(): Promise<void> {
  const settled = (await listPersonalRuns()).filter(run => !isActive(run.status));
  for (const run of settled.slice(settledLimit)) await fs.rm(runFile(run.runId), { force: true });
}

const isActive = (status: PersonalRunStatus): boolean => status === "running" || status === "waiting";

/** 写进后台会话本轮提示的说明：它是谁派来的、结论怎么交回。只进提示，不写成用户消息。 */
function runContext(run: PersonalRun): string {
  return [
    `BACKGROUND RUN — You were dispatched from the user's main conversation (session ${run.parentSessionId}) to do the job in the user message: "${run.title}".`,
    "Work on it until it is done. The user is not watching; follow the background rules about what you may do, what to ask first and what never to do.",
    "When a step is held for the user's approval, just wait: you continue from there once they approve.",
    "Your final reply is posted to the main conversation as a text from you, so write it the way a friend would text the result: what you found or did, a sentence or two first, then only the details they need."
  ].join("\n");
}

export interface PersonalRunServiceOptions {
  persistenceRoot(): string;
  /** 在这个 Host 里新建一条会话。 */
  createRuntime(): Promise<InteractiveRuntimeHandle>;
  canStart(): boolean;
  /** 有结论入队后请主对话所在的 Host 尽快贴出。 */
  onNotice?(): void;
  onActivity?(): void;
  /** 检查授权等待是否超时的间隔。 */
  intervalMs?: number;
  approvalTimeoutMs?: number;
  now?(): number;
}

interface ActiveRun {
  record: PersonalRun;
  runtime: InteractiveRuntimeHandle;
  /** 这个隐藏会话里最近一轮的 runId；停止和超时取消它。 */
  currentRunId?: string;
  /** 运行刚结束时收到的追加指令，按用户不在场接着跑一轮。 */
  followups: string[];
  stopRequested?: "user" | "timeout";
  /** 已经开始收尾，之后不再改状态。 */
  done?: boolean;
  /** 同一次运行的记录按顺序落盘，每次写当时最新的状态，避免「在等授权」盖过结束状态。 */
  saving: Promise<void>;
  /** 有新指令或状态变化时重新判断是否收尾。 */
  poke(): void;
}

interface RunResult {
  status: "completed" | "failed" | "cancelled";
  output?: string;
  reason?: string;
  costUsd?: number;
}

export class PersonalRunService {
  private readonly active = new Map<string, ActiveRun>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private stopped = true;
  private recovered: Promise<void> | undefined;

  constructor(private readonly options: PersonalRunServiceOptions) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.recovered ??= this.recoverInterrupted().catch((error: unknown) => warn("后台运行恢复失败", error));
    this.timer = setInterval(() => { void this.checkWaiting().catch((error: unknown) => warn("检查后台运行失败", error)); }, this.options.intervalMs ?? 60_000);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  hasActiveWork(): boolean {
    return this.active.size > 0;
  }

  private async persist(entry: ActiveRun): Promise<void> {
    entry.saving = entry.saving.catch(() => undefined).then(async () => await writeRun(entry.record));
    await entry.saving;
  }

  /** 派出一次后台运行：新建隐藏会话，按用户不在场开始做。 */
  async dispatch(input: {
    title: string; task: string; parentSessionId: string;
    /** 由外部消息引出，不是用户交代的：五类操作都先问，结论也不挂「回复自」。 */
    external?: boolean;
  }): Promise<PersonalRun> {
    if (this.stopped || !this.options.canStart()) throw new Error("Runtime Host is not accepting background runs.");
    await this.recovered;
    const title = redactSecrets(input.title).replace(/\s+/gu, " ").trim().slice(0, 120);
    const task = input.task.trim();
    if (!title) throw new Error("A background run needs a short title.");
    if (!task) throw new Error("A background run needs a task.");
    if (task.length > taskLimit) throw new Error(`The task is longer than ${taskLimit} characters; keep only what this job needs.`);
    const root = this.options.persistenceRoot();
    // 只有个人助手的工作区（个人项目和主对话所在项目）按五类档位执行；别处派出的运行没有这层约束，直接拒绝。
    if (!await isPersonalWorkspace(root)) throw new Error("Background runs belong to the personal assistant; dispatch them from its main conversation.");
    const asked = input.external ? undefined : await latestPersonalUserMessage(root, input.parentSessionId);
    const runtime = await this.options.createRuntime();
    const sessionId = runtime.getSnapshot().info.sessionId;
    const now = this.timestamp();
    const record: PersonalRun = {
      runId: `bg-${randomUUID().replace(/-/gu, "").slice(0, 12)}`, title, status: "running", persistenceRoot: root, sessionId,
      parentSessionId: input.parentSessionId, createdAt: now, updatedAt: now,
      replyTo: asked?.messageId ? { messageId: asked.messageId, text: asked.text } : undefined
    };
    await markBackgroundSession(root, sessionId, { kind: "run", sourceId: record.runId, external: input.external });
    await writeRun(record);
    const entry: ActiveRun = { record, runtime, followups: [], saving: Promise.resolve(), poke: () => undefined };
    const result = this.follow(entry);
    try {
      entry.currentRunId = runtime.submitPrompt(task, [], { continuationSource: `personal-run:${record.runId}` }, runContext(record)).runId;
    } catch (error) {
      entry.stopRequested = "user";
      entry.poke();
      await writeRun({ ...record, status: "failed", endedAt: this.timestamp(), reason: redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 1000) });
      throw error;
    }
    this.active.set(record.runId, entry);
    this.options.onActivity?.();
    void result.then(async (outcome) => await this.finish(entry, outcome))
      .catch((error: unknown) => warn("后台运行收尾失败", error))
      .finally(() => { this.active.delete(record.runId); this.options.onActivity?.(); });
    return { ...record };
  }

  /** 追加指令：运行中的插进当前回合；刚好结束的接着再跑一轮。 */
  async message(runId: string, text: string): Promise<PersonalRun> {
    const entry = this.active.get(runId);
    if (!entry) throw new Error(`Background run ${runId} is not running in this project.`);
    const content = text.trim();
    if (!content) throw new Error("The message is empty.");
    try {
      // 运行中：插进当前回合，来不及插的由运行时排成下一轮；没有运行中的回合时会抛错，改为收尾前再跑一轮。
      await entry.runtime.steer(content, [], { continuationSource: `personal-run:${runId}` });
    } catch {
      entry.followups.push(content);
      entry.poke();
    }
    return { ...entry.record };
  }

  /** 停止一次运行。主对话自己决定停的，不再贴结论。 */
  async stopRun(runId: string): Promise<PersonalRun> {
    if (!runIdPattern.test(runId)) throw new Error(`Unknown background run: ${runId}`);
    const entry = this.active.get(runId);
    if (!entry) {
      const record = await readRun(runFile(runId));
      if (!record) throw new Error(`Unknown background run: ${runId}`);
      return record;
    }
    this.cancel(entry, "user");
    return { ...entry.record };
  }

  private cancel(entry: ActiveRun, why: "user" | "timeout"): void {
    entry.stopRequested = why;
    entry.followups = [];
    if (entry.currentRunId) entry.runtime.cancelRun(entry.currentRunId, "cancelled");
    entry.poke();
  }

  /**
   * 跟着隐藏会话直到它闲下来：每一轮结束记下结果；运行时排队的追加指令会自动接着跑一轮，
   * 会话空闲且没有排队消息时才收尾。最后一轮的回复就是交回主对话的结论。
   */
  private follow(entry: ActiveRun): Promise<RunResult> {
    return new Promise((resolve) => {
      const outputs = new Map<string, string>();
      let last: (RunResult & { runId: string }) | undefined;
      let costUsd: number | undefined;
      let settled = false;
      const check = (): void => {
        if (settled) return;
        const snapshot = entry.runtime.getSnapshot();
        if (entry.stopRequested && !runtimeIsBusy(snapshot)) {
          settled = true;
          unsubscribe();
          resolve({ status: "cancelled", reason: last?.reason, costUsd });
          return;
        }
        if (!last || runtimeIsBusy(snapshot) || snapshot.queuedMessages?.length) return;
        if (last.status === "completed" && entry.followups.length && !entry.stopRequested) {
          const next = entry.followups.splice(0).join("\n\n");
          last = undefined;
          try {
            entry.currentRunId = entry.runtime.submitPrompt(next, [], { continuationSource: `personal-run:${entry.record.runId}` }, runContext(entry.record)).runId;
          } catch (error) {
            settled = true;
            unsubscribe();
            resolve({ status: "failed", reason: error instanceof Error ? error.message : String(error) });
          }
          return;
        }
        settled = true;
        unsubscribe();
        resolve({ status: last.status, reason: last.reason, output: outputs.get(last.runId), costUsd });
      };
      const unsubscribe = entry.runtime.subscribe((update: AgentRuntimeUpdate) => {
        const event = update.event;
        // 每一轮结束事件带这一轮的用量；有价格的加起来就是这次运行的费用。
        const usage = event && "usage" in event ? event.usage : undefined;
        if (usage && typeof usage === "object" && "costUsd" in usage && typeof usage.costUsd === "number") costUsd = (costUsd ?? 0) + usage.costUsd;
        if (event?.type === "run.started") entry.currentRunId = event.runId;
        else if (event?.type === "assistant.completed") outputs.set(event.runId, event.content);
        else if (event?.type === "run.completed") last = { runId: event.runId, status: "completed" };
        else if (event?.type === "run.failed") last = { runId: event.runId, status: "failed", reason: event.error };
        else if (event?.type === "run.incomplete" || event?.type === "run.cancelled" || event?.type === "run.aborted") {
          last = { runId: event.runId, status: event.type === "run.incomplete" ? "failed" : "cancelled", reason: event.reason };
        } else if (event?.type === "run.blocked") last = { runId: event.runId, status: "failed", reason: event.summary };
        check();
      });
      entry.poke = check;
    });
  }

  private async finish(entry: ActiveRun, result: RunResult): Promise<void> {
    const { record } = entry;
    const status: PersonalRunStatus = entry.stopRequested ? "cancelled" : result.status;
    const detail = entry.stopRequested === "timeout" ? "授权请求 24 小时没有处理，已取消。"
      : entry.stopRequested === "user" ? "主对话让它停下。" : status === "completed" ? undefined : result.reason ?? "中途出错了";
    const now = this.timestamp();
    const finished: PersonalRun = { ...record, status, updatedAt: now, endedAt: now, waitingSince: undefined,
      reason: detail === undefined ? undefined : redactSecrets(detail).slice(0, 1000), costUsd: result.costUsd };
    entry.done = true;
    entry.record = finished;
    await this.persist(entry);
    await pruneSettled();
    // 主对话让它停的不再贴；其余结果（完成、失败、等授权超时）都贴回主对话。
    if (entry.stopRequested === "user") return;
    const content = status === "completed" ? result.output ?? ""
      : entry.stopRequested === "timeout" ? `「${record.title}」在等你确认，等了一天没等到，我先停了。要继续就跟我说。`
        : `「${record.title}」没做完：${finished.reason ?? "中途出错了"}`;
    const queued = await this.queueResult({ key: `run:${record.runId}`, kind: "task", title: record.title, content, sourceId: record.runId, replyTo: replyTo(record) });
    if (queued === "queued") this.options.onNotice?.();
  }

  private async queueResult(input: Parameters<typeof enqueuePersonalNotice>[0]) {
    const settings = await readPersonalRunSettings(this.options.persistenceRoot(), true);
    return await enqueuePersonalNotice(input, new Date(), settings?.reportResults === false);
  }

  /** 记下哪些运行在等授权；等太久的取消。 */
  private async checkWaiting(): Promise<void> {
    const now = this.options.now?.() ?? Date.now();
    for (const entry of [...this.active.values()]) {
      if (entry.stopRequested || entry.done) continue;
      const waiting = pendingPermission(entry.runtime.getSnapshot()) !== undefined;
      const { record } = entry;
      if (waiting && record.status !== "waiting") {
        entry.record = { ...record, status: "waiting", waitingSince: this.timestamp(), updatedAt: this.timestamp() };
        await this.persist(entry);
      } else if (!waiting && record.status === "waiting") {
        entry.record = { ...record, status: "running", waitingSince: undefined, updatedAt: this.timestamp() };
        await this.persist(entry);
      } else if (waiting && record.waitingSince && now - Date.parse(record.waitingSince) >= (this.options.approvalTimeoutMs ?? personalApprovalTimeoutMs)) {
        this.cancel(entry, "timeout");
      }
    }
  }


  /** 上次 Host 退出时还没结束、属于这个项目的运行：不再继续，告诉用户中断了。 */
  private async recoverInterrupted(): Promise<void> {
    const root = path.resolve(this.options.persistenceRoot());
    for (const record of await listPersonalRuns()) {
      if (!isActive(record.status) || path.resolve(record.persistenceRoot) !== root || this.active.has(record.runId)) continue;
      const now = this.timestamp();
      await writeRun({ ...record, status: "failed", updatedAt: now, endedAt: now, waitingSince: undefined, reason: "Biny 重启，后台运行中断了。" });
      const queued = await this.queueResult({ key: `run:${record.runId}`, kind: "task", title: record.title,
        content: `「${record.title}」做到一半 Biny 重启了，没做完。要接着做就跟我说。`, sourceId: record.runId, replyTo: replyTo(record) });
      if (queued === "queued") this.options.onNotice?.();
    }
  }

  private timestamp(): string {
    return new Date(this.options.now?.() ?? Date.now()).toISOString();
  }
}

function warn(label: string, error: unknown): void {
  console.warn(`[biny] ${label}：${redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 500)}`);
}

/** 结论贴回时回应的那句话；只有派出它的主对话里找得到那句时才有。 */
function replyTo(record: PersonalRun): PersonalReplyTo | undefined {
  return record.replyTo ? { sessionId: record.parentSessionId, ...record.replyTo } : undefined;
}
