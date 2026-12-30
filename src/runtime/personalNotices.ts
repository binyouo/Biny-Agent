/**
 * 个人助手的通知队列：后台任务、例行任务和心跳的结论先落盘排队，主对话空闲时原样贴成一条助手消息，不开模型回合。
 *
 * 队列放在个人助手的全局状态目录里，一条结论一个文件：结论可能出自任何项目的 Host（主对话换到别的项目后，
 * 还在跑的后台运行也要贴回新的主对话），文件以原子方式新建，多个 Host 进程同时写入不会互相覆盖。
 * 只有主对话所在的 Host 投递和改写状态。贴进会话的回合 ID 由幂等键派生，重复投递会被运行准入记录拦下。
 */
import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { isHeartbeatQuietOutput } from "../agent/context/quietReply.js";
import { publicAssistantMessage } from "../session/publicMessage.js";
import { moveIntoPlace } from "../utils/fs.js";
import { redactSecrets } from "../utils/secrets.js";
import { personalStateDir, readPersonalMainPointer } from "./personalMain.js";
import { runtimeIsBusy } from "./agentEvents.js";
import type { InteractiveRuntimeHandle } from "./InteractiveAgentRuntime.js";
import { splitPersonalNote, type PersonalNoteExtras } from "./personalNote.js";

/**
 * task：从主对话派出去的后台任务；routine：例行任务（含例行检查）；heartbeat：工作区心跳；
 * message：别人发来的外部消息（如 Telegram 私信）经分诊后值得告诉你的，标题写来源和发信人。
 */
export type PersonalNoticeKind = "task" | "routine" | "heartbeat" | "message";

export interface PersonalNotice extends PersonalNoteExtras {
  /** 幂等键：来源 ID 加类型。同一个键只入队一次。 */
  key: string;
  kind: PersonalNoticeKind;
  /** 来源名：后台任务的描述或例行任务的名字。 */
  title: string;
  content: string;
  sourceId?: string;
  createdAt: string;
  /** 排序键：毫秒时间加本进程内的递增序号，同一毫秒入队的几条也按入队顺序贴出。 */
  order: string;
  /** skipped：没有新内容，只记一次不贴。 */
  status: "pending" | "deferred" | "delivered" | "skipped";
  deliveredAt?: string;
  sessionId?: string;
  runId?: string;
  /** 这条结论回应的是主对话里哪句话；贴出后消息上显示「回复自」，点了跳到那句。 */
  replyTo?: PersonalReplyTo;
}

export interface PersonalReplyTo {
  sessionId: string;
  messageId: string;
  /** 那句话的开头，截短并脱敏。 */
  text: string;
}

/** why 是后备的原因：正文末尾自己写了原因时用正文里的。 */
export type PersonalNoticeInput = Pick<PersonalNotice, "key" | "kind" | "title" | "content" | "sourceId" | "replyTo" | "why">;

const noticeSchema = z.object({
  key: z.string().min(1).max(400),
  kind: z.enum(["task", "routine", "heartbeat", "message"]),
  title: z.string().max(200),
  content: z.string(),
  sourceId: z.string().max(400).optional(),
  createdAt: z.string(),
  order: z.string().max(40),
  status: z.enum(["pending", "deferred", "delivered", "skipped"]),
  deliveredAt: z.string().optional(),
  sessionId: z.string().optional(),
  runId: z.string().optional(),
  replyTo: z.object({ sessionId: z.string().min(1).max(200), messageId: z.string().min(1).max(200), text: z.string().max(400) }).strict().optional(),
  why: z.string().max(400).optional(),
  topic: z.string().max(100).optional(),
  replies: z.array(z.string().min(1).max(100)).max(3).optional()
}).strict();
/** 已贴出或跳过的记录只留最近这些，供「今日」和排查使用；待投递的不受上限影响。 */
const settledLimit = 200;
const contentLimit = 8_000;

let sequence = 0;
const noticeDir = (): string => path.join(personalStateDir(), "notices");
const noticeFile = (key: string): string => path.join(noticeDir(), `${createHash("sha256").update(key).digest("hex").slice(0, 40)}.json`);

/** 空结果和约定的无事回复都算没有新内容。 */
export function isQuietNotice(content: string): boolean {
  const trimmed = content.trim();
  return !trimmed || isHeartbeatQuietOutput(trimmed);
}

async function readNotice(file: string): Promise<PersonalNotice | undefined> {
  let raw: string;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  let value: unknown;
  try { value = JSON.parse(raw); } catch { value = undefined; }
  const parsed = noticeSchema.safeParse(value);
  // 单条损坏只跳过它，不删除：其余结论照常投递，坏文件留给排查。
  if (!parsed.success) {
    console.warn(`[biny] 跳过无法识别的个人助手通知：${path.basename(file)}`);
    return undefined;
  }
  return parsed.data;
}

/** 按入队时间排序的全部记录。 */
export async function listPersonalNotices(): Promise<PersonalNotice[]> {
  let names: string[];
  try {
    names = await fs.readdir(noticeDir());
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const notices = await Promise.all(names.filter(name => name.endsWith(".json")).map(async name => await readNotice(path.join(noticeDir(), name))));
  return notices.filter((notice): notice is PersonalNotice => notice !== undefined)
    .sort((left, right) => left.order.localeCompare(right.order) || left.key.localeCompare(right.key));
}

/** 写临时文件后硬链接到目标：目标已存在时失败（另一个进程先入了队），读者也不会看到写了一半的文件。 */
async function createNoticeFile(notice: PersonalNotice): Promise<boolean> {
  const target = noticeFile(notice.key);
  await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const temporary = path.join(path.dirname(target), `.${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temporary, `${JSON.stringify(notice)}\n`, { mode: 0o600, flag: "wx" });
    await fs.link(temporary, target);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

async function replaceNoticeFile(notice: PersonalNotice): Promise<void> {
  const target = noticeFile(notice.key);
  const temporary = path.join(path.dirname(target), `.${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temporary, `${JSON.stringify(notice)}\n`, { mode: 0o600, flag: "wx" });
    await moveIntoPlace(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

/** 只留最近的已结束记录；由投递方在每次贴出后调用。 */
async function pruneSettled(): Promise<void> {
  const settled = (await listPersonalNotices()).filter(notice => notice.status === "delivered" || notice.status === "skipped");
  for (const notice of settled.slice(0, Math.max(0, settled.length - settledLimit))) await fs.rm(noticeFile(notice.key), { force: true });
}

/**
 * 入队一条结论。返回 queued（等待贴出）、deferred（下次说话时贴出）、skipped（没有新内容，只记下）或 duplicate（同一个键已经入过队）。
 * 正文先去掉后台通知协议块并脱敏，再取下末尾写给界面的原因和快捷回应，最后按长度截断。
 */
export async function enqueuePersonalNotice(input: PersonalNoticeInput, now = new Date(), defer = false): Promise<"deferred" | "queued" | "skipped" | "duplicate"> {
  const { text: content, ...extras } = splitPersonalNote(redactSecrets(publicAssistantMessage(input.content)));
  const quiet = isQuietNotice(content);
  const created = await createNoticeFile({
    key: input.key, kind: input.kind, title: redactSecrets(input.title).slice(0, 200), sourceId: input.sourceId, replyTo: input.replyTo,
    ...extras, why: extras.why ?? (input.why ? redactSecrets(input.why).slice(0, 400) : undefined),
    content: content.length > contentLimit ? `${content.slice(0, contentLimit)}…` : content,
    createdAt: now.toISOString(), order: `${now.getTime().toString().padStart(15, "0")}.${(sequence += 1).toString().padStart(9, "0")}`,
    status: quiet ? "skipped" : defer ? "deferred" : "pending"
  });
  if (!created) return "duplicate";
  return quiet ? "skipped" : defer ? "deferred" : "queued";
}

/** 只在主对话收到新的用户输入后放行此前完成的结果，晚于这句话的结果等下一次。 */
export async function releaseDeferredNotices(root: string, sessionId: string, timestamp: string): Promise<void> {
  if (await readPersonalMainPointer(root) !== sessionId) return;
  for (const notice of await listPersonalNotices()) {
    if (notice.status === "deferred" && notice.createdAt <= timestamp) {
      await replaceNoticeFile({ ...notice, status: "pending" });
    }
  }
}

async function markDelivered(key: string, sessionId: string, runId: string): Promise<void> {
  const notice = await readNotice(noticeFile(key));
  if (!notice || notice.status !== "pending") return;
  await replaceNoticeFile({ ...notice, status: "delivered", deliveredAt: new Date().toISOString(), sessionId, runId });
  await pruneSettled();
}

/** 贴进会话的回合 ID：同一条结论在任何进程里都得到同一个 ID。 */
export function personalNoticeRunId(key: string): string {
  return `notice-${createHash("sha256").update(key).digest("hex").slice(0, 40)}`;
}

/** 贴出时写进助手消息的来源元数据；时间线和手机端据此显示「来自后台 · …」，桌面端还显示原因和快捷回应。 */
export function personalNoticeMetadata({ key, kind, title, sourceId, createdAt, replyTo, why, topic, replies }: PersonalNotice): Record<string, unknown> {
  return { notice: { key, kind, title, sourceId, createdAt, replyTo, ...(why && { why }), ...(topic && { topic }), ...(replies && { replies }) } };
}

export interface PersonalNoticeDelivererOptions {
  persistenceRoot(): string;
  /** 取主对话的 runtime；会话不在 Host 里时载入它。 */
  resolveRuntime(sessionId: string): Promise<InteractiveRuntimeHandle>;
  canStart(): boolean;
  admit<T>(sessionId: string, execute: () => Promise<T>): Promise<T>;
  onActivity?(): void;
  /** 主对话忙时不会产生投递事件，用低频轮询兜底。 */
  intervalMs?: number;
}

/**
 * 主对话空闲（没有运行、没有排队的消息）时按入队顺序贴出待投递的结论，一次一条。
 * 主对话正在回复时等它结束：结论不插进正在进行的回合，也不抢在用户排队的消息之前。
 */
export class PersonalNoticeDeliverer {
  private timer: ReturnType<typeof setInterval> | undefined;
  private running: Promise<void> | undefined;
  private again = false;
  private stopped = true;

  constructor(private readonly options: PersonalNoticeDelivererOptions) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.timer = setInterval(() => this.requestTick(), this.options.intervalMs ?? 15_000);
    this.timer.unref?.();
    this.requestTick();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  hasActiveWork(): boolean {
    return this.running !== undefined;
  }

  requestTick(): void {
    if (this.stopped) return;
    if (this.running) { this.again = true; return; }
    this.running = this.deliver().catch((error: unknown) => {
      console.warn(`[biny] 个人助手通知投递失败：${redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 500)}`);
    }).finally(() => {
      this.running = undefined;
      if (this.again) { this.again = false; this.requestTick(); }
    });
  }

  private async deliver(): Promise<void> {
    const root = this.options.persistenceRoot();
    while (!this.stopped && this.options.canStart()) {
      // 主对话不在这个 Host（或已删除）时不碰队列：由主对话所在的 Host 投递，换了新主对话后贴到新的那条。
      const sessionId = await readPersonalMainPointer(root);
      if (!sessionId) return;
      const notice = (await listPersonalNotices()).find(candidate => candidate.status === "pending");
      if (!notice) return;
      const runtime = await this.options.resolveRuntime(sessionId);
      if (!runtime.submitNoticeTurn || !accepts(runtime)) return;
      const runId = personalNoticeRunId(notice.key);
      // 准入只包住提交：回合本身很短，但不能让 Host 的会话调度一直等它结束。
      const submitted = await this.options.admit(sessionId, async () => {
        if (await readPersonalMainPointer(root) !== sessionId || this.stopped || !accepts(runtime)) return undefined;
        const run = runtime.submitNoticeTurn!({ content: notice.content, metadata: personalNoticeMetadata(notice) },
          { runId, continuationSource: `notice:${notice.kind}` });
        this.options.onActivity?.();
        return run;
      });
      if (!submitted) return;
      const outcome = await submitted.completion;
      // 准入记录拦下的重复回合同样说明这条已经贴过。
      if (outcome.status !== "completed") throw new Error(`Notice ${notice.key} ended as ${outcome.status}: ${outcome.error ?? ""}`);
      await markDelivered(notice.key, sessionId, runId);
    }
  }
}

function accepts(runtime: InteractiveRuntimeHandle): boolean {
  const snapshot = runtime.getSnapshot();
  return !runtimeIsBusy(snapshot) && !snapshot.queuedMessages?.length;
}
