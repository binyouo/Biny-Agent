import { AutomationScheduler } from "../AutomationScheduler.js";
import type { CommandRuntime } from "../CommandRuntime.js";
import { GraphSupervisor } from "../GoalGraphStore.js";
import { SessionGoalRunner } from "../SessionGoalRunner.js";
import { TaskReportWaker } from "../TaskReportWaker.js";
import { personalReportsResults } from "../personalPolicy.js";
import type { InteractiveRuntimeHandle } from "../InteractiveAgentRuntime.js";
import type { AgentRuntimeUpdate } from "../agentEvents.js";

export interface RuntimeHostBusinessComposition {
  hasActiveWork(): boolean;
  start(): void;
  stop(): void;
  handleRuntimeUpdate(update: AgentRuntimeUpdate): void;
  runAutomation(automationId: string): Promise<unknown>;
  recoverGraphs(): void;
  scheduleGraphs(): void;
  scheduleGoals(): void;
}

export interface RuntimeHostBusinessCompositionOptions {
  onActivity?(): void;
  getRuntime(): InteractiveRuntimeHandle;
  getCommands(): CommandRuntime;
  createFreshRuntime: (sessionId?: string) => Promise<InteractiveRuntimeHandle>;
  resolveSessionRuntime: (sessionId: string) => Promise<InteractiveRuntimeHandle>;
  resolveSessionCommands: (sessionId: string) => Promise<CommandRuntime>;
  sessionExists?: (sessionId: string) => Promise<boolean>;
  canStartAutomationRun?: () => boolean;
  canStartGoalRun?: () => boolean;
  onGraphChange?(): void;
  admitGoal<T>(sessionId: string, execute: () => Promise<T>): Promise<T>;
  /** 当前驻留的会话；后台任务结论只唤醒仍在 Host 中的父会话。 */
  listResidentSessions(): ReadonlyArray<{ runtime: InteractiveRuntimeHandle; commands: CommandRuntime }>;
}

export function createRuntimeHostBusinessComposition(
  options: RuntimeHostBusinessCompositionOptions
): RuntimeHostBusinessComposition {
  let stopped = false;
  const unsubscribeGraphs = options.getCommands().graphs.subscribe(() => {
    if (!stopped) options.onGraphChange?.();
  });
  const automationScheduler = new AutomationScheduler({
    onActivity: options.onActivity,
    getRuntime: options.getRuntime,
    getStore: () => options.getCommands().automationStore,
    createFreshRuntime: options.createFreshRuntime,
    canStartRun: options.canStartAutomationRun
  });
  const graphSupervisor = new GraphSupervisor({
    onActivity: options.onActivity,
    getStore: () => options.getCommands().graphs,
    getTaskRuns: () => options.getCommands().taskRuns,
    resolveSupervisorRuntime: options.resolveSessionRuntime,
    resolveSupervisorCommands: options.resolveSessionCommands,
    supervisorSessionExists: options.sessionExists
  });
  const goalRunner = new SessionGoalRunner({
    getCommands: options.getCommands,
    resolveRuntime: options.resolveSessionRuntime,
    resolveCommands: options.resolveSessionCommands,
    sessionExists: options.sessionExists,
    canStart: () => !stopped && (options.canStartGoalRun?.() ?? options.canStartAutomationRun?.() ?? true),
    admit: options.admitGoal,
    onActivity: options.onActivity,
    onChange: options.onGraphChange
  });

  const taskReports = new TaskReportWaker({
    listSessions: options.listResidentSessions,
    canStart: () => !stopped && (options.canStartAutomationRun?.() ?? true),
    admit: options.admitGoal,
    onActivity: options.onActivity,
    // 个人助手的「后台做完告诉我」关闭时不主动开回合；其它工作区没有这份设置，照常回报。
    shouldReport: async (commands) => await personalReportsResults(commands.persistenceRoot)
  });

  return {
    hasActiveWork: () => Boolean(automationScheduler.hasActiveWork()) || Boolean(graphSupervisor.hasActiveWork()) || Boolean(goalRunner.hasActiveWork()) || taskReports.hasActiveWork(),
    start(): void {
      if (stopped) return;
      automationScheduler.start();
      graphSupervisor.start();
      goalRunner.start();
      taskReports.start();
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      automationScheduler.stop();
      graphSupervisor.stop();
      goalRunner.stop();
      taskReports.stop();
      unsubscribeGraphs();
    },
    handleRuntimeUpdate(update: AgentRuntimeUpdate): void {
      if (update.snapshot.state.kind === "idle" || update.event?.type === "tool.completed") {
        graphSupervisor.requestTick();
        goalRunner.requestTick();
      }
      if (update.snapshot.state.kind === "idle") taskReports.requestTick();
    },
    async runAutomation(automationId: string): Promise<unknown> {
      return await automationScheduler.runNow(automationId);
    },
    recoverGraphs(): void {
      const commands = options.getCommands();
      commands.graphs.recoverRunningNodes(commands.taskRuns);
      graphSupervisor.requestTick();
    },
    scheduleGraphs(): void {
      graphSupervisor.requestTick();
    },
    scheduleGoals(): void {
      goalRunner.requestTick();
    }
  };
}
