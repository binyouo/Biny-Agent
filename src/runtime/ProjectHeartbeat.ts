import { HeartbeatNotificationDeduper, HeartbeatScheduler, type HeartbeatStatus } from "../agent/context/heartbeat.js";
import { defaultConfig, type AgentConfig } from "../config/schema.js";

/** 用哪条会话的工具和模型跑心跳；调度、去重和上次结论归项目，不随会话关闭丢失。 */
export interface HeartbeatRunner {
  companion(): Promise<boolean>;
  run(prompt: string, signal: AbortSignal): Promise<void>;
}

export interface HeartbeatRegistration {
  running(): boolean;
  /** 停掉由它执行的心跳并等它收尾，其余会话接着承担后面的心跳。 */
  release(): Promise<void>;
}

interface RegisteredRunner extends HeartbeatRunner {
  readonly abort: AbortController;
  active?: Promise<void>;
}

// 心跳清单是全局的：同一进程里开着多个项目时只由一个项目定时执行。
const scheduledProjects = new Set<ProjectHeartbeat>();

export class ProjectHeartbeat {
  readonly deduper = new HeartbeatNotificationDeduper();
  /** 最近一次非 quiet 的心跳结论；换到新会话后放进首轮提示，避免重复提醒同一件事。 */
  lastReport: string | undefined;
  carryover: string | undefined;
  private readonly runners = new Set<RegisteredRunner>();
  private settings: string;
  private scheduler: HeartbeatScheduler;

  constructor() {
    this.settings = JSON.stringify(scheduleSettings(defaultConfig.heartbeat));
    this.scheduler = this.createScheduler(defaultConfig.heartbeat);
  }

  /** 每条会话载入时登记；最近载入的配置生效。 */
  register(config: AgentConfig["heartbeat"], runner: HeartbeatRunner): HeartbeatRegistration {
    const registered: RegisteredRunner = { companion: () => runner.companion(), run: (prompt, signal) => runner.run(prompt, signal), abort: new AbortController() };
    this.runners.add(registered);
    const reconfigured = this.configure(config);
    const joined = !scheduledProjects.has(this);
    scheduledProjects.add(this);
    if ((reconfigured || joined) && scheduledProjects.values().next().value === this) this.scheduler.start();
    let released: Promise<void> | undefined;
    return {
      running: () => registered.active !== undefined,
      release: () => released ??= (async () => {
        this.runners.delete(registered);
        if (!this.runners.size) this.unschedule();
        registered.abort.abort(new Error("The session running the heartbeat was closed."));
        await registered.active?.catch(() => undefined);
      })()
    };
  }

  async triggerNow(): Promise<boolean> {
    return await this.scheduler.triggerNow();
  }

  status(): HeartbeatStatus {
    return this.scheduler.status();
  }

  close(): void {
    this.runners.clear();
    this.unschedule();
  }

  private configure(config: AgentConfig["heartbeat"]): boolean {
    const settings = JSON.stringify(scheduleSettings(config));
    if (this.settings === settings) return false;
    this.settings = settings;
    this.scheduler.stop();
    this.scheduler = this.createScheduler(config);
    return true;
  }

  private createScheduler(config: AgentConfig["heartbeat"]): HeartbeatScheduler {
    return new HeartbeatScheduler({
      enabled: config.enabled,
      schedule: {
        intervalMinutes: config.intervalMinutes,
        activeHoursStart: config.activeHoursStart,
        activeHoursEnd: config.activeHoursEnd,
        timezone: config.timezone
      },
      companion: async () => await this.runner().companion(),
      run: async (prompt, signal) => await this.run(prompt, signal)
    });
  }

  private async run(prompt: string, signal: AbortSignal): Promise<void> {
    for (;;) {
      const runner = this.runner();
      const active = runner.run(prompt, AbortSignal.any([signal, runner.abort.signal]));
      runner.active = active;
      try {
        await active;
        return;
      } catch (error) {
        // 会话中途关闭不算心跳失败，换一条还开着的会话重做这一次。
        if (signal.aborted || !runner.abort.signal.aborted || !this.runners.size) throw error;
      } finally {
        if (runner.active === active) runner.active = undefined;
      }
    }
  }

  private runner(): RegisteredRunner {
    const runner = this.runners.values().next().value;
    if (!runner) throw new Error("No open session can run the heartbeat.");
    return runner;
  }

  private unschedule(): void {
    const wasScheduled = scheduledProjects.values().next().value === this;
    scheduledProjects.delete(this);
    this.scheduler.stop();
    if (wasScheduled) scheduledProjects.values().next().value?.scheduler.start();
  }
}

function scheduleSettings(config: AgentConfig["heartbeat"]): unknown[] {
  return [config.enabled, config.intervalMinutes, config.activeHoursStart, config.activeHoursEnd, config.timezone];
}
