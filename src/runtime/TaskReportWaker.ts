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
  shouldReport?(commands: CommandRuntime): Promise<boolean>;
  intervalMs?: number;
}

export class TaskReportWaker {
  private timer: ReturnType<typeof setInterval> | undefined;
  private scheduled: NodeJS.Immediate | undefined;
  private stopped = true;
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
      const work = this.options.admit(sessionId, async () => {
        if (this.options.shouldReport && !await this.options.shouldReport(commands)) return;
        const current = runtime.getSnapshot();
        if (this.stopped || runtimeIsBusy(current) || current.queuedMessages?.length) {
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
