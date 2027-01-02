import { SharedActivityStore } from "../activity/sharedStore.js";
import { AutomationStore } from "./AutomationScheduler.js";
import { CapabilityStore } from "./CapabilityStore.js";
import { GoalGraphStore } from "./GoalGraphStore.js";
import { ProjectHeartbeat } from "./ProjectHeartbeat.js";
import { RuntimeEventAuthority } from "./RuntimeAuthority.js";
import { SessionGoalStore } from "./SessionGoalStore.js";
import { DurableTaskRunStore } from "./TaskRunStore.js";

/**
 * 一个项目只有一份的服务。Runtime Host 打开它，所有会话共用；会话关闭时不关它。
 * 没有 Host 的入口（单次运行、评测）由运行时自己打开并负责关闭。
 */
export class ProjectServices {
  readonly heartbeat = new ProjectHeartbeat();
  readonly activity = new SharedActivityStore();
  private closing: Promise<void> | undefined;

  private constructor(
    readonly runtimeAuthority: RuntimeEventAuthority,
    readonly taskRuns: DurableTaskRunStore,
    readonly automationStore: AutomationStore,
    readonly graphs: GoalGraphStore,
    readonly sessionGoals: SessionGoalStore,
    readonly capabilities: CapabilityStore
  ) {}

  static async open(persistenceRoot: string): Promise<ProjectServices> {
    const authority = await RuntimeEventAuthority.open(persistenceRoot);
    try {
      return new ProjectServices(
        authority,
        await DurableTaskRunStore.open(persistenceRoot, authority),
        await AutomationStore.open(persistenceRoot, authority),
        await GoalGraphStore.open(persistenceRoot, authority),
        await SessionGoalStore.open(persistenceRoot, authority),
        await CapabilityStore.open(persistenceRoot, authority)
      );
    } catch (error) {
      authority.close();
      throw error;
    }
  }

  close(): Promise<void> {
    return this.closing ??= (async () => {
      const failures: unknown[] = [];
      for (const close of [
        () => this.heartbeat.close(),
        () => this.automationStore.close(),
        () => this.graphs.close(),
        () => this.sessionGoals.close(),
        () => this.capabilities.close(),
        () => this.taskRuns.close(),
        () => this.runtimeAuthority.close(),
        () => this.activity.close()
      ]) {
        try { await close(); } catch (error) { failures.push(error); }
      }
      if (failures.length) throw new AggregateError(failures, "Project services cleanup failed.");
    })();
  }
}
