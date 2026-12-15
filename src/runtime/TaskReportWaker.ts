/**
 * 后台子代理结束后，父会话已经空闲时主动开一轮回合，把结论告诉用户，而不是等用户下次开口。
 *
 * 结论仍由现有的任务通知通道在回合开始时注入并确认送达；这里只决定何时开回合。
 * 运行 ID 由会话与通知 ID 派生：同一条结论最多唤醒一次，Host 重启后重复派发会被准入记录拦下。
 */
import { createHash } from "node:crypto";
import type { CommandRuntime } from "./CommandRuntime.js";
import type { TaskNotification } from "./TaskCommunication.js";
import type { InteractiveRuntimeHandle } from "./InteractiveAgentRuntime.js";
import { runtimeIsBusy } from "./agentEvents.js";

export interface TaskReportWakerOptions {
  listSessions(): ReadonlyArray<{ runtime: InteractiveRuntimeHandle; commands: CommandRuntime }>;
  canStart(): boolean;
  admit<T>(sessionId: string, execute: () => Promise<T>): Promise<T>;
  onActivity?(): void;
  /** 返回 false 时不为该会话唤醒；结论仍随下一轮用户消息注入。默认唤醒。 */
  shouldReport?(commands: CommandRuntime): Promise<boolean>;
  /**
   * 返回 true 表示这条结论已由调用方接手（个人助手主对话把它排进通知队列、原样贴出），不再开模型回合。
   * 抛错时下一轮重试。
   */
  takeOver?(commands: CommandRuntime, sessionId: string, notice: TaskNotification): Promise<boolean>;
  /** 子代理结束不一定让父会话产生事件，用低频轮询兜底。 */
  intervalMs?: number;
}

export class TaskReportWaker {
  private timer: ReturnType<typeof setInterval> | undefined;
  private scheduled: NodeJS.Immediate | undefined;
  private stopped = true;
  /** 本进程已尝试过的运行 ID；跨重启的去重由运行准入记录负责。 */
  private readonly attempted = new Set<string>();
  private readonly pending = new Set<Promise<void>>();

  constructor(private readonly options: TaskReportWakerOptions) {}

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.timer = setInterval(() => this.requestTick(), this.options.intervalMs ?? 5_000);
    this.timer.unref?.();
    this.requestTick();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.scheduled) clearImmediate(this.scheduled);
    this.timer = undefined;
    this.scheduled = undefined;
  }

  hasActiveWork(): boolean {
    return this.pending.size > 0;
  }

  requestTick(): void {
    if (this.stopped || this.scheduled) return;
    this.scheduled = setImmediate(() => {
      this.scheduled = undefined;
      this.tick();
    });
  }

  private tick(): void {
    if (this.stopped || !this.options.canStart()) return;
    for (const { runtime, commands } of this.options.listSessions()) {
      const snapshot = runtime.getSnapshot();
      if (runtimeIsBusy(snapshot) || snapshot.queuedMessages?.length || !runtime.submitTaskReportTurn) continue;
      const sessionId = snapshot.info.sessionId;
      let notice: TaskNotification | undefined;
      try { notice = commands.taskCommunication?.notifications(6000, sessionId).find((candidate) => candidate.terminal); }
      catch { continue; }
      if (!notice) continue;
      const runId = `task-report-${createHash("sha256").update(`${sessionId}\0${notice.id}`).digest("hex").slice(0, 40)}`;
      if (this.attempted.has(runId)) continue;
      this.attempted.add(runId);
      const found = notice;
      const work = this.options.admit(sessionId, async () => {
        if (this.options.shouldReport && !await this.options.shouldReport(commands)) return;
        try {
          if (this.options.takeOver && await this.options.takeOver(commands, sessionId, found)) return;
        } catch (error) {
          this.attempted.delete(runId);
          throw error;
        }
        const current = runtime.getSnapshot();
        if (this.stopped || runtimeIsBusy(current) || current.queuedMessages?.length) {
          // 用户抢先发了消息：结论会随那一轮注入，不再单独唤醒。
          return;
        }
        const submitted = runtime.submitTaskReportTurn!({ runId, continuationSource: `task-report:${notice.taskRunId}` });
        this.options.onActivity?.();
        void submitted.completion.catch(() => undefined);
      }).catch(() => undefined).finally(() => { this.pending.delete(work); });
      this.pending.add(work);
    }
  }
}
