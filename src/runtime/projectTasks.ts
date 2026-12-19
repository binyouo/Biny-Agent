/**
 * 主对话交给各个项目的任务记录：主对话 ↔ 任务 ↔ 项目 ↔ 会话的对应关系和当前状态。
 *
 * 一条项目会话对应一份记录，后续补充、再改一轮都记在同一份上。记录放在个人助手的全局状态目录，
 * 由会话所在项目的 Host 改写（见 projectTaskService.ts），主对话所在的 Host 和 Desktop 只读；
 * 唯一的例外是那个 Host 已经不在了，这时由发现的一方把它记为中断。
 */
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { redactSecrets } from "../utils/secrets.js";
import { mapConcurrent } from "../utils/concurrency.js";
import { personalStateDir } from "./personalMain.js";
import { enqueuePersonalNotice } from "./personalNotices.js";
import { readPersonalRunSettings } from "./personalPolicy.js";

/** waiting：等你批准一个操作；waiting_user：等你回答问题。 */
export type ProjectTaskStatus = "running" | "waiting" | "waiting_user" | "completed" | "failed" | "cancelled";

export const projectTaskIdPattern = /^pt-[a-f0-9]{12}$/u;
const taskSchema = z.object({
  taskId: z.string().regex(projectTaskIdPattern),
  title: z.string().min(1).max(120),
  status: z.enum(["running", "waiting", "waiting_user", "completed", "failed", "cancelled"]),
  projectId: z.string().min(1).max(200),
  projectName: z.string().min(1).max(400),
  /** 项目的数据根和里面的会话。 */
  persistenceRoot: z.string().min(1),
  sessionId: z.string().min(1).max(200),
  /** 最近一次交代它的主对话。 */
  parentSessionId: z.string().min(1).max(200),
  /** 正在执行它的 Host；那个 Host 不在了，任务就是中断了。 */
  hostEpoch: z.string().min(1).max(200),
  /** 第几次交代；每次交代最多回报一次结果。 */
  turn: z.number().int().positive(),
  createdAt: z.string(),
  /** 这一次交代开始的时间。 */
  startedAt: z.string(),
  updatedAt: z.string(),
  endedAt: z.string().optional(),
  /** 等你回答的问题，已脱敏。 */
  question: z.string().max(2_000).optional(),
  /** 失败或取消的原因，已脱敏。 */
  reason: z.string().max(1_000).optional(),
  /** 最近一次的最终回复，已脱敏。 */
  result: z.string().max(8_001).optional(),
  costUsd: z.number().nonnegative().optional(),
  /** 主对话里引出最近一次交代的那句话。 */
  replyTo: z.object({ messageId: z.string().min(1).max(200), text: z.string().max(400) }).strict().optional(),
  /** 交代过这个任务的各条主对话消息；会话卡片挂在这些消息的回复下面。 */
  messageIds: z.array(z.string().min(1).max(200)),
  /** 已经处理过的请求，重复的请求据此认出来。 */
  requests: z.array(z.string().min(1).max(80))
}).strict();

export type ProjectTask = z.infer<typeof taskSchema>;

const settledLimit = 200;
const historyLimit = 50;
const resultLimit = 8_000;

const taskDir = (): string => path.join(personalStateDir(), "project-tasks");
const taskFile = (taskId: string): string => path.join(taskDir(), `${taskId}.json`);

export function projectTaskId(persistenceRoot: string, sessionId: string): string {
  return `pt-${createHash("sha256").update(`${path.resolve(persistenceRoot)}\0${sessionId}`).digest("hex").slice(0, 12)}`;
}

export const isActiveProjectTask = (task: Pick<ProjectTask, "status">): boolean => task.status === "running" || task.status === "waiting" || task.status === "waiting_user";

export async function writeProjectTask(task: ProjectTask): Promise<void> {
  const record = taskSchema.parse({
    ...task,
    reason: clip(task.reason, 1_000), question: clip(task.question, 2_000), result: clip(task.result, resultLimit + 1),
    messageIds: task.messageIds.slice(-historyLimit), requests: task.requests.slice(-historyLimit)
  });
  await fs.mkdir(taskDir(), { recursive: true, mode: 0o700 });
  const temporary = path.join(taskDir(), `.${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temporary, `${JSON.stringify(record)}\n`, { mode: 0o600, flag: "wx" });
    await fs.rename(temporary, taskFile(record.taskId));
  } finally {
    await fs.rm(temporary, { force: true });
  }
  cachedTaskDir = undefined;
}

let cachedTaskDir: {
  dir: string;
  mtimeMs: number;
  ctimeMs: number;
  entries: Map<string, { mtimeMs: number; size: number; task: ProjectTask | undefined }>;
  result: ProjectTask[];
} | undefined;

/** 全部任务，最近交代的在前。 */
export async function listProjectTasks(): Promise<ProjectTask[]> {
  const dir = taskDir();
  let dirStat;
  try {
    dirStat = await fs.stat(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      cachedTaskDir = undefined;
      return [];
    }
    throw error;
  }
  if (cachedTaskDir && cachedTaskDir.dir === dir && cachedTaskDir.mtimeMs === dirStat.mtimeMs && cachedTaskDir.ctimeMs === dirStat.ctimeMs) {
    return [...cachedTaskDir.result];
  }
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      cachedTaskDir = undefined;
      return [];
    }
    throw error;
  }
  const previousEntries = cachedTaskDir?.dir === dir ? cachedTaskDir.entries : new Map();
  const nextEntries = new Map<string, { mtimeMs: number; size: number; task: ProjectTask | undefined }>();
  const validNames = names.filter(name => projectTaskIdPattern.test(name.replace(/\.json$/u, "")));
  const tasks = await mapConcurrent(validNames, 16, async (name) => {
    const filePath = path.join(dir, name);
    try {
      const stat = await fs.stat(filePath);
      const hit = previousEntries.get(name);
      if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) {
        nextEntries.set(name, hit);
        return hit.task;
      }
      const parsed = taskSchema.safeParse(JSON.parse(await fs.readFile(filePath, "utf8")));
      const task = parsed.success ? parsed.data : undefined;
      nextEntries.set(name, { mtimeMs: stat.mtimeMs, size: stat.size, task });
      return task;
    } catch {
      return undefined;
    }
  });
  const result = tasks.filter((task): task is ProjectTask => task !== undefined).sort((left, right) => right.startedAt.localeCompare(left.startedAt));
  cachedTaskDir = { dir, mtimeMs: dirStat.mtimeMs, ctimeMs: dirStat.ctimeMs, entries: nextEntries, result };
  return [...result];
}

export async function pruneProjectTasks(): Promise<void> {
  const settled = (await listProjectTasks()).filter(task => !isActiveProjectTask(task));
  const removable = settled.slice(settledLimit);
  if (!removable.length) return;
  for (const task of removable) await fs.rm(taskFile(task.taskId), { force: true });
  cachedTaskDir = undefined;
}

/**
 * 把结果排进主对话的通知队列。键里带第几次交代，所以同一次交代不管被谁、重启几次都只回报一次。
 * 关了「后台做完告诉我」时留到用户下次说话再贴。
 */
export async function reportProjectTask(task: ProjectTask, content: string, key = `project:${task.taskId}:${String(task.turn)}`): Promise<boolean> {
  const settings = await readPersonalRunSettings(task.persistenceRoot, true);
  return await enqueuePersonalNotice({
    key, kind: "task", title: task.title, content, sourceId: task.taskId,
    replyTo: task.replyTo ? { sessionId: task.parentSessionId, ...task.replyTo } : undefined,
    project: { id: task.projectId, name: task.projectName, sessionId: task.sessionId }
  }, new Date(), settings?.reportResults === false) === "queued";
}

/**
 * 执行它的 Host 已经退出、记录却还停在进行中的任务：记为中断并告诉用户。会话内容都在，接着说就能继续。
 * 返回有没有新的通知要贴。
 */
export async function settleInterruptedProjectTasks(interrupted: (task: ProjectTask) => Promise<boolean>): Promise<boolean> {
  let queued = false;
  for (const task of await listProjectTasks()) {
    if (!isActiveProjectTask(task) || !await interrupted(task)) continue;
    const now = new Date().toISOString();
    const settled: ProjectTask = { ...task, status: "failed", updatedAt: now, endedAt: now, question: undefined, reason: "Biny 重启，任务中断了。" };
    await writeProjectTask(settled);
    queued = await reportProjectTask(settled, `「${task.title}」做到一半 Biny 重启了，没做完。要接着做就跟我说。`) || queued;
  }
  return queued;
}

function clip(text: string | undefined, limit: number): string | undefined {
  if (text === undefined) return undefined;
  const value = redactSecrets(text).trim();
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
}
