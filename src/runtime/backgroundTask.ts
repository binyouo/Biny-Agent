/**
 * 在隐藏会话里做的后台任务的共同部分：个人助手派出的后台运行（personalRuns.ts）和项目里的事（projectWork.ts）都用它。
 *
 * 三件事在这里只有一份：一轮怎么算结束、会话什么时候算闲下来、在等你什么；以及记录怎么落盘。
 * 做完以后交到哪里（贴回主对话、等你看、合并）、重启后要不要接着做，由各自的服务决定。
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import type { z } from "zod";
import { isNotFound, writeJsonFile } from "../utils/fs.js";
import { isTerminalRunEvent, pendingPermission, runtimeIsBusy, type AgentHostEvent, type InteractiveRuntimeSnapshot } from "./agentEvents.js";

/** 还没了结的状态：排队、在做、停下来等你。其余状态都不会再自己往下走。 */
const activeStatuses: ReadonlySet<string> = new Set(["queued", "running", "waiting"]);
export const backgroundTaskActive = ({ status }: { status: string }): boolean => activeStatuses.has(status);

/** 一轮的结局。没跑完、被拦下都算没做成；被中止和取消是有人让它停。 */
export interface BackgroundOutcome {
  status: "completed" | "failed" | "cancelled";
  reason?: string;
}

function outcomeOf(event: AgentHostEvent): BackgroundOutcome | undefined {
  if (!isTerminalRunEvent(event)) return undefined;
  if (event.type === "run.completed") return { status: "completed" };
  if (event.type === "run.failed") return { status: "failed", reason: event.error };
  if (event.type === "run.blocked") return { status: "failed", reason: event.summary };
  return { status: event.type === "run.incomplete" ? "failed" : "cancelled", reason: event.reason };
}

/** 跟着隐藏会话的各轮：现在是哪一轮、最近一轮的结局和回复、花了多少。 */
export class BackgroundTurns {
  /** 停止和插话都针对这一轮。 */
  runId: string | undefined;
  last: BackgroundOutcome | undefined;
  output: string | undefined;
  /** 各轮费用之和；用量没有价格时为空。 */
  costUsd: number | undefined;

  receive(event: AgentHostEvent): void {
    // 每一轮的结束事件带这一轮的用量。
    const usage = "usage" in event ? event.usage : undefined;
    if (usage && typeof usage === "object" && "costUsd" in usage && typeof usage.costUsd === "number") this.costUsd = (this.costUsd ?? 0) + usage.costUsd;
    if (event.type === "run.started") {
      this.runId = event.runId;
      this.last = undefined;
      this.output = undefined;
    } else if (event.type === "assistant.completed") this.output = event.content;
    else this.last = outcomeOf(event) ?? this.last;
  }

  /** 会话闲下来、也没有排队消息时，最近一轮的结局就是这次的结局。 */
  settled(snapshot: InteractiveRuntimeSnapshot): BackgroundOutcome | undefined {
    return runtimeIsBusy(snapshot) || snapshot.queuedMessages?.length ? undefined : this.last;
  }
}

/** 停在哪个授权请求上；编号换了就是另一次等待。 */
export function waitingApproval(snapshot: InteractiveRuntimeSnapshot): { id: string; text: string } | undefined {
  const pending = pendingPermission(snapshot);
  return pending && { id: pending.requestId, text: pending.request?.reason ?? pending.request?.title ?? pending.request?.tool ?? "" };
}

/** 一条记录一个 JSON 文件。整份替换写入，读的人不会看到写了一半的；读不懂的单条跳过，不影响其余的。 */
export class BackgroundRecords<T> {
  private readonly tails = new Map<string, Promise<void>>();

  constructor(private readonly options: {
    directory(): string;
    schema: z.ZodType<T>;
    /** 文件名，不带扩展名。 */
    id(record: T): string;
    /** 目录里哪些文件名是记录；默认全部。 */
    owns?(id: string): boolean;
    /** 排序用的时间，新的在前。 */
    time(record: T): string;
  }) {}

  async list(): Promise<T[]> {
    let names: string[];
    try {
      names = await fs.readdir(this.options.directory());
    } catch (error) {
      if (isNotFound(error)) return [];
      throw error;
    }
    const ids = names.filter((name) => name.endsWith(".json") && !name.startsWith(".")).map((name) => name.slice(0, -".json".length));
    const records = await Promise.all(ids.filter((id) => this.options.owns?.(id) ?? true).map(async (id) => await this.read(id).catch(() => undefined)));
    return records.filter((record) => record !== undefined).sort((left, right) => this.options.time(right).localeCompare(this.options.time(left)));
  }

  async read(id: string): Promise<T | undefined> {
    let raw: string;
    try {
      raw = await fs.readFile(this.file(id), "utf8");
    } catch (error) {
      if (isNotFound(error)) return undefined;
      throw error;
    }
    let value: unknown;
    try { value = JSON.parse(raw); } catch { return undefined; }
    const parsed = this.options.schema.safeParse(value);
    return parsed.success ? parsed.data : undefined;
  }

  /** 同一条按顺序落盘，轮到时写当时最新的内容，早先的状态不会盖过后来的。 */
  save(id: string, current: () => T): Promise<void> {
    const saving = (this.tails.get(id) ?? Promise.resolve()).then(async () => { await writeJsonFile(this.file(id), this.options.schema.parse(current())); });
    const tail = saving.catch(() => undefined);
    this.tails.set(id, tail);
    void tail.then(() => { if (this.tails.get(id) === tail) this.tails.delete(id); });
    return saving;
  }

  async write(record: T): Promise<void> {
    await this.save(this.options.id(record), () => record);
  }

  /** 等已经交出去的写入都落盘；写失败由当时的调用方处理。 */
  async flush(id: string): Promise<void> {
    await this.tails.get(id);
  }

  async remove(id: string): Promise<void> {
    await this.flush(id);
    await fs.rm(this.file(id), { force: true });
  }

  /** 只留最近的这些；keep 为真的不受上限影响。 */
  async prune(limit: number, keep: (record: T) => boolean = () => false): Promise<void> {
    for (const record of (await this.list()).filter((record) => !keep(record)).slice(limit)) await this.remove(this.options.id(record));
  }

  private file(id: string): string {
    return path.join(this.options.directory(), `${id}.json`);
  }
}
