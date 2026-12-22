import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  decideDelivery, deliveryOptionsSchema, deliveryProgressSchema, deliverySettleMs, deliveryStatusSchema, newDelivery,
  type DeliveryOptions, type DeliveryRequest, type DeliveryStatus, type DeliveryStep
} from "../../git/autoDelivery.js";
import { readGitChanges } from "../../git/changes.js";
import { readPullRequest } from "../../git/pullRequest.js";
import { isTerminalRunEvent, type AgentHostEvent } from "../../runtime/agentEvents.js";
import { isNotFound } from "../../utils/fs.js";
import { redactSecrets } from "../../utils/redaction.js";

const pollMs = 30_000;
/** 请求发出后超过这么久会话仍空闲，说明结束事件没有收到（例如中途重启过）。 */
const lostRunMs = 30_000;
/** 连续读取失败这么多次就停下，避免项目或目录已不存在时一直重试。 */
const failureLimit = 5;

const entrySchema = z.object({
  projectId: z.string(), sessionId: z.string(), startedAt: z.number(),
  options: deliveryOptionsSchema, progress: deliveryProgressSchema, status: deliveryStatusSchema
});
type Entry = z.infer<typeof entrySchema>;

/** 界面看到的自动交付状态，不含请求原文。 */
export interface DeliveryView {
  options: DeliveryOptions;
  status: DeliveryStatus;
  pull?: number;
  steps: { step: DeliveryStep; attempt: number; state: DeliveryRequest["state"]; at: number }[];
}

export interface DeliveryPort {
  file: string;
  /** 会话实际执行的检出目录：独立工作树或项目目录。 */
  directory(projectId: string, sessionId: string): Promise<string>;
  busy(projectId: string, sessionId: string): Promise<boolean>;
  send(projectId: string, sessionId: string, text: string, messageId: string): Promise<{ runId: string }>;
  changed(projectId: string, sessionId: string): void;
  notify(projectId: string, sessionId: string, title: string, body: string): void;
  report(error: unknown): void;
  readChanges?: typeof readGitChanges;
  readPull?: typeof readPullRequest;
  now?(): number;
}

/**
 * 按会话运行自动交付。这里只观察仓库和 PR，需要改动时在会话空闲后发一条普通消息，
 * 提交、推送和合入都由会话里的 Agent 按该会话的权限完成。Biny 退出期间不推进，重新打开后继续。
 */
export class DeliveryRunner {
  private readonly entries = new Map<string, Entry>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly tails = new Map<string, Promise<void>>();
  /** 结束事件可能早于发送回执，先按回合编号记下。 */
  private readonly outcomes = new Map<string, Map<string, AgentHostEvent>>();
  private readonly failures = new Map<string, number>();
  private writes: Promise<void> = Promise.resolve();
  private closed = false;
  private readonly now: () => number;

  constructor(private readonly port: DeliveryPort) {
    this.now = port.now ?? Date.now;
  }

  async load(): Promise<void> {
    try {
      for (const raw of z.array(z.unknown()).parse(JSON.parse(await fs.readFile(this.port.file, "utf8")))) {
        const entry = entrySchema.safeParse(raw);
        if (entry.success) this.entries.set(key(entry.data), entry.data);
      }
    } catch (error) {
      if (!isNotFound(error)) await fs.rename(this.port.file, `${this.port.file}.corrupt-${String(this.now())}`).catch(() => undefined);
    }
    for (const entry of this.entries.values()) this.schedule(entry, 5_000);
  }

  view(projectId: string, sessionId: string): DeliveryView | undefined {
    const entry = this.entries.get(key({ projectId, sessionId }));
    return entry && {
      options: entry.options, status: entry.status, pull: entry.progress.pull,
      steps: entry.progress.requests.map(({ step, attempt, state, at }) => ({ step, attempt, state, at }))
    };
  }

  async start(projectId: string, sessionId: string, options: DeliveryOptions): Promise<void> {
    const directory = await this.port.directory(projectId, sessionId);
    const [changes, lookup] = await Promise.all([(this.port.readChanges ?? readGitChanges)(directory), (this.port.readPull ?? readPullRequest)(directory)]);
    if (!changes?.branch) throw new Error("当前不在任何分支上，无法自动交付。");
    if (changes.onDefault) throw new Error(`当前在默认分支 ${changes.branch}，请先切换到功能分支。`);
    if (lookup.status === "unavailable") throw new Error(lookup.message);
    if ((lookup.status === "none" || lookup.pull.state !== "open") && changes.files === 0 && changes.commits === 0) throw new Error("当前分支没有可以交付的改动。");
    for (const other of this.entries.values()) {
      if (key(other) === key({ projectId, sessionId }) || other.status.state === "stalled" || other.progress.branch !== changes.branch) continue;
      if (await this.port.directory(other.projectId, other.sessionId).catch(() => undefined) === directory) throw new Error("另一个会话正在自动交付这个分支。");
    }
    const epoch = createHash("sha256").update(randomUUID()).digest("hex").slice(0, 12);
    const entry: Entry = { projectId, sessionId, startedAt: this.now(), options, progress: newDelivery(epoch, changes.branch), status: { state: "waiting", for: "github" } };
    this.entries.set(key(entry), entry);
    await this.commit(entry);
    this.schedule(entry, 0);
  }

  async update(projectId: string, sessionId: string, options: DeliveryOptions): Promise<void> {
    const entry = this.entries.get(key({ projectId, sessionId }));
    if (!entry) throw new Error("自动交付已经关闭。");
    entry.options = options;
    await this.commit(entry);
    if (entry.status.state !== "stalled") this.schedule(entry, 0);
  }

  async stop(projectId: string, sessionId: string): Promise<void> {
    const entry = this.entries.get(key({ projectId, sessionId }));
    if (entry) await this.remove(entry);
  }

  receive(projectId: string, sessionId: string, event: AgentHostEvent): void {
    const entry = this.entries.get(key({ projectId, sessionId }));
    if (!entry || !isTerminalRunEvent(event)) return;
    // 用户自己的回合不影响请求，只记可能属于当前请求的结果。
    if (entry.progress.requests.at(-1)?.state === "running") {
      const outcomes = this.outcomes.get(key(entry)) ?? new Map<string, AgentHostEvent>();
      this.outcomes.set(key(entry), outcomes.set(event.runId, event));
    }
    if (entry.status.state !== "stalled") this.schedule(entry, 0);
  }

  /** 推进一步。同一会话的多次调用依次执行。 */
  async check(projectId: string, sessionId: string): Promise<void> {
    const id = key({ projectId, sessionId });
    const run = (this.tails.get(id) ?? Promise.resolve()).then(async () => {
      const entry = this.entries.get(id);
      if (!entry || this.closed || entry.status.state === "stalled") return;
      try {
        await this.advance(entry);
        this.failures.delete(id);
      } catch (error) {
        this.port.report(error);
        const count = (this.failures.get(id) ?? 0) + 1;
        this.failures.set(id, count);
        if (count >= failureLimit && this.active(entry)) {
          this.failures.delete(id);
          const message = redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 300);
          await this.show(entry, { state: "stalled", reason: "unreadable", message: `无法继续：${message}` });
          this.port.notify(entry.projectId, entry.sessionId, "自动交付等你处理", message);
        }
      }
      const { status } = this.entries.get(id) ?? {};
      if (this.active(entry) && status && status.state !== "stalled") {
        this.schedule(entry, status.state === "waiting" && status.for === "github" ? deliverySettleMs : pollMs);
      }
    });
    this.tails.set(id, run);
    await run;
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    await this.writes;
  }

  private async advance(entry: Entry): Promise<void> {
    const last = entry.progress.requests.at(-1);
    if (last?.state === "running") {
      if (!this.settle(entry, last)) {
        if (this.now() - last.at < lostRunMs || await this.port.busy(entry.projectId, entry.sessionId)) return;
        last.state = "settled";
        last.at = this.now();
      }
      if (!this.active(entry)) return;
      await this.show(entry, { state: "waiting", for: "github" }, true);
    }
    if (await this.port.busy(entry.projectId, entry.sessionId)) return await this.show(entry, { state: "waiting", for: "session" });
    const directory = await this.port.directory(entry.projectId, entry.sessionId);
    const observedAt = this.now();
    const [changes, lookup] = await Promise.all([
      (this.port.readChanges ?? readGitChanges)(directory), (this.port.readPull ?? readPullRequest)(directory, entry.progress.pull)
    ]);
    if (!changes) throw new Error("自动交付的目录不再是 Git 仓库。");
    // 读取期间用户可能关闭、重新开始，或自己发了消息；这时的判断已经过时。
    if (!this.active(entry)) return;
    if (await this.port.busy(entry.projectId, entry.sessionId)) return await this.show(entry, { state: "waiting", for: "session" });
    if (!this.active(entry)) return;
    const decision = decideDelivery({ options: entry.options, progress: entry.progress, changes, lookup, observedAt, now: this.now() });
    entry.progress = decision.progress;
    const pull = lookup.status === "found" ? `#${String(lookup.pull.number)}` : "当前分支";
    if (decision.status.state === "merged") {
      await this.remove(entry);
      this.port.notify(entry.projectId, entry.sessionId, "自动交付已完成", `${pull} 已合入。`);
      return;
    }
    const before = entry.status.state;
    await this.show(entry, decision.status, true);
    if (decision.status.state === "stalled") this.port.notify(entry.projectId, entry.sessionId, "自动交付等你处理", `${pull}：${decision.status.message}。`);
    if (decision.status.state === "ready" && before !== "ready") this.port.notify(entry.projectId, entry.sessionId, "PR 可以合入", `${pull} 的 CI 已通过。`);
    if (decision.request && this.active(entry)) await this.request(entry, decision.request);
  }

  /** 发送前已经落盘：中途退出最多少发一次，不会重复提交或合入。 */
  private async request(entry: Entry, request: DeliveryRequest): Promise<void> {
    try {
      const { runId } = await this.port.send(entry.projectId, entry.sessionId, request.text, request.messageId);
      request.runId = runId || undefined;
      if (this.active(entry)) await this.commit(entry);
      if (this.outcomes.get(key(entry))?.has(runId)) this.schedule(entry, 0);
    } catch (error) {
      if (!this.active(entry)) return;
      request.state = "failed";
      request.error = redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 300);
      const message = `上一次请求没有完成：${request.error}`;
      await this.show(entry, { state: "stalled", reason: "request_failed", message }, true);
      this.port.notify(entry.projectId, entry.sessionId, "自动交付等你处理", message);
    }
  }

  private settle(entry: Entry, request: DeliveryRequest): boolean {
    const outcomes = this.outcomes.get(key(entry));
    const event = request.runId ? outcomes?.get(request.runId) : undefined;
    if (!event) return false;
    this.outcomes.delete(key(entry));
    request.at = this.now();
    switch (event.type) {
      case "run.cancelled": case "run.aborted": request.state = "stopped"; break;
      case "run.failed": request.state = "failed"; request.error = redactSecrets(event.error).slice(0, 300); break;
      case "run.blocked": request.state = "failed"; request.error = redactSecrets(event.summary).slice(0, 300); break;
      case "run.incomplete": request.state = "failed"; request.error = redactSecrets(event.reason).slice(0, 300); break;
      default: request.state = "settled";
    }
    return true;
  }

  private active(entry: Entry): boolean {
    return !this.closed && this.entries.get(key(entry)) === entry;
  }

  private async show(entry: Entry, status: DeliveryStatus, force = false): Promise<void> {
    if (!force && JSON.stringify(status) === JSON.stringify(entry.status)) return;
    entry.status = status;
    await this.commit(entry);
  }

  private async commit(entry: Entry): Promise<void> {
    await this.save();
    this.port.changed(entry.projectId, entry.sessionId);
  }

  private async remove(entry: Entry): Promise<void> {
    if (this.entries.get(key(entry)) === entry) this.entries.delete(key(entry));
    clearTimeout(this.timers.get(key(entry)));
    this.timers.delete(key(entry));
    this.outcomes.delete(key(entry));
    this.failures.delete(key(entry));
    await this.commit(entry);
  }

  private schedule(entry: Entry, delay: number): void {
    if (this.closed) return;
    const id = key(entry);
    clearTimeout(this.timers.get(id));
    const timer = setTimeout(() => {
      this.timers.delete(id);
      void this.check(entry.projectId, entry.sessionId).catch((error: unknown) => { this.port.report(error); });
    }, delay);
    timer.unref();
    this.timers.set(id, timer);
  }

  private async save(): Promise<void> {
    const content = JSON.stringify([...this.entries.values()]);
    const write = this.writes.then(async () => {
      await fs.mkdir(path.dirname(this.port.file), { recursive: true, mode: 0o700 });
      const temporary = `${this.port.file}.tmp`;
      await fs.writeFile(temporary, content, { encoding: "utf8", mode: 0o600 });
      await fs.rename(temporary, this.port.file);
    });
    this.writes = write.catch(() => undefined);
    await write;
  }
}

function key({ projectId, sessionId }: { projectId: string; sessionId: string }): string {
  return `${projectId}\0${sessionId}`;
}
