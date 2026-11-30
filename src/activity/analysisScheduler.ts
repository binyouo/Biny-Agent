export const ACTIVITY_ANALYSIS_INITIAL_DELAY_MS = 120_000;
export const ACTIVITY_ANALYSIS_SWEEP_INTERVAL_MS = 10 * 60_000;

export type ActivityAnalysisTimerHandle = ReturnType<typeof setTimeout>;

export interface ActivityAnalysisSchedulerTimers {
  setTimeout: (callback: () => void, ms: number) => ActivityAnalysisTimerHandle;
  clearTimeout: (handle: ActivityAnalysisTimerHandle) => void;
}

export interface ActivityAnalysisSchedulerOptions {
  run: () => void | Promise<void>;
  isUserActive?: () => boolean;
  initialDelayMs?: number;
  sweepIntervalMs?: number;
  timers?: ActivityAnalysisSchedulerTimers;
}

const defaultTimers: ActivityAnalysisSchedulerTimers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle)
};

export class ActivityAnalysisScheduler {
  private readonly run: () => void | Promise<void>;
  private readonly isUserActive: (() => boolean) | undefined;
  private readonly initialDelayMs: number;
  private readonly sweepIntervalMs: number;
  private readonly timers: ActivityAnalysisSchedulerTimers;
  private initialTimer?: ActivityAnalysisTimerHandle;
  private sweepTimer?: ActivityAnalysisTimerHandle;
  private running = false;
  private stopped = true;
  private generation = 0;

  constructor(options: ActivityAnalysisSchedulerOptions) {
    this.run = options.run;
    this.isUserActive = options.isUserActive;
    this.initialDelayMs = options.initialDelayMs ?? ACTIVITY_ANALYSIS_INITIAL_DELAY_MS;
    this.sweepIntervalMs = options.sweepIntervalMs ?? ACTIVITY_ANALYSIS_SWEEP_INTERVAL_MS;
    this.timers = options.timers ?? defaultTimers;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    const generation = ++this.generation;
    this.initialTimer = this.timers.setTimeout(() => {
      if (generation !== this.generation) return;
      this.initialTimer = undefined;
      this.trigger(generation);
    }, Math.max(0, this.initialDelayMs));
    this.scheduleSweep(generation);
  }

  stop(): void {
    this.stopped = true;
    this.generation++;
    this.clearInitial();
    this.clearSweep();
  }

  private scheduleSweep(generation: number): void {
    if (generation !== this.generation || this.stopped || !Number.isFinite(this.sweepIntervalMs) || this.sweepIntervalMs <= 0) return;
    this.sweepTimer = this.timers.setTimeout(() => {
      if (generation !== this.generation) return;
      this.sweepTimer = undefined;
      this.trigger(generation);
      this.scheduleSweep(generation);
    }, this.sweepIntervalMs);
  }

  private trigger(generation: number): void {
    if (this.stopped || this.running || this.isUserActive?.() || generation !== this.generation) return;
    this.running = true;
    let result: void | Promise<void>;
    try {
      result = this.run();
    } catch {
      result = undefined;
    }
    void Promise.resolve(result).catch(() => undefined).finally(() => {
      this.running = false;
    });
  }

  private clearInitial(): void {
    if (this.initialTimer !== undefined) this.timers.clearTimeout(this.initialTimer);
    this.initialTimer = undefined;
  }

  private clearSweep(): void {
    if (this.sweepTimer !== undefined) this.timers.clearTimeout(this.sweepTimer);
    this.sweepTimer = undefined;
  }
}
