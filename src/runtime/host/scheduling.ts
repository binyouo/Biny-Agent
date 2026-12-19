/**
 * Runtime Host 的业务组合边界。
 *
 * Host kernel 只负责连接、生命周期和请求路由；自动化与目标图监督器由这里统一装配，避免
 * Server 构造函数继续增长成第二个 composition root。
 */
import { approvalTimeoutMessage, AutomationScheduler } from "../AutomationScheduler.js";
import type { CommandRuntime } from "../CommandRuntime.js";
import { GraphSupervisor } from "../GoalGraphStore.js";
import { SessionGoalRunner } from "../SessionGoalRunner.js";
import { TaskReportWaker } from "../TaskReportWaker.js";
import { personalReportsResults, readPersonalRunSettings } from "../personalPolicy.js";
import { isPersonalWorkspace, readPersonalMainPointer } from "../personalMain.js";
import { enqueuePersonalNotice, PersonalNoticeDeliverer } from "../personalNotices.js";
import { personalCheckInAutomationId, personalCheckInContext, personalRoutineContext } from "../personalCheckIn.js";
import { PersonalDiary } from "../personalDiary.js";
import { PersonalFollowUps } from "../personalFollowUp.js";
import { PersonalInbound } from "../personalInbound.js";
import { PersonalProjects, type PersonalProjectsOptions } from "../personalProjects.js";
import { ProjectTaskService, type ProjectTaskServiceOptions } from "../projectTaskService.js";
import { markBackgroundSession, personalApprovalTimeoutMs, PersonalRunService, recordPersonalRoutineRun } from "../personalRuns.js";
import { redactSecrets } from "../../utils/secrets.js";
import type { InteractiveRuntimeHandle } from "../InteractiveAgentRuntime.js";
import type { AgentRuntimeUpdate } from "../agentEvents.js";

export interface RuntimeHostBusinessComposition {
  hasActiveWork(): boolean;
  start(): void;
  stop(): void;
  handleRuntimeUpdate(update: AgentRuntimeUpdate): void;
  runAutomation(automationId: string): Promise<unknown>;
  /** 个人助手主对话派出的后台运行。 */
  readonly personalRuns: PersonalRunService;
  /** 从外面转来的消息，分诊后贴进主对话或派去处理。 */
  readonly personalInbound: PersonalInbound;
  /** 主对话在这个项目里做的任务。 */
  readonly projectTasks: ProjectTaskService;
  /** 主对话在这个 Host 时的跨项目调度。 */
  readonly personalProjects: PersonalProjects;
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
  listResidentSessions(): ReadonlyArray<{ sessionId: string; runtime: InteractiveRuntimeHandle; commands: CommandRuntime }>;
  /** 跨项目调度要用的 Host 身份和到其它项目 Host 的连接。 */
  projects: Pick<ProjectTaskServiceOptions, "hostEpoch" | "sharedRoot"> & Pick<PersonalProjectsOptions, "connect" | "hostAlive" | "authorize" | "localStates">;
}

export function createRuntimeHostBusinessComposition(
  options: RuntimeHostBusinessCompositionOptions
): RuntimeHostBusinessComposition {
  let stopped = false;
  const unsubscribeGraphs = options.getCommands().graphs.subscribe(() => {
    if (!stopped) options.onGraphChange?.();
  });
  // 个人助手工作区：后台任务、例行任务和心跳的结论排队后原样贴进主对话。其它工作区没有主对话指针，队列不会有内容。
  const notices = new PersonalNoticeDeliverer({
    persistenceRoot: () => options.getCommands().persistenceRoot,
    resolveRuntime: options.resolveSessionRuntime,
    canStart: () => !stopped && (options.canStartAutomationRun?.() ?? true),
    admit: options.admitGoal,
    onActivity: options.onActivity
  });
  const followUps = new PersonalFollowUps({
    persistenceRoot: () => options.getCommands().persistenceRoot,
    resolveRuntime: options.resolveSessionRuntime,
    judge: async (sessionId, reply) => await (await options.resolveSessionCommands(sessionId)).agent.personalPromiseInReply(reply),
    receiptEmoji: async () => (await readPersonalRunSettings(options.getCommands().persistenceRoot).catch(() => undefined))?.receiptEmoji ?? null,
    admit: options.admitGoal,
    canStart: () => !stopped && (options.canStartAutomationRun?.() ?? true)
  });
  // 主对话每天自动写前一天的日记，作为跨天回忆的入口；只在主对话所在的 Host 里跑。
  const diary = new PersonalDiary({
    persistenceRoot: () => options.getCommands().persistenceRoot,
    refresh: async (sessionId, dateKey) => await (await options.resolveSessionCommands(sessionId)).agent.refreshDailyDiary(dateKey, { personal: true }),
    canStart: () => !stopped && (options.canStartAutomationRun?.() ?? true)
  });
  const personalRuns = new PersonalRunService({
    persistenceRoot: () => options.getCommands().persistenceRoot,
    createRuntime: async () => await options.createFreshRuntime(),
    canStart: () => !stopped && (options.canStartAutomationRun?.() ?? true),
    onNotice: () => notices.requestTick(),
    onActivity: options.onActivity
  });
  const personalInbound = new PersonalInbound({
    persistenceRoot: () => options.getCommands().persistenceRoot,
    judge: async (sessionId, message) => await (await options.resolveSessionCommands(sessionId)).agent.personalInboundDecision(message),
    runs: personalRuns,
    onNotice: () => notices.requestTick()
  });
  const projectTasks = new ProjectTaskService({
    persistenceRoot: () => options.getCommands().persistenceRoot,
    sharedRoot: options.projects.sharedRoot,
    hostEpoch: options.projects.hostEpoch,
    session: async (sessionId) => ({ runtime: await options.resolveSessionRuntime(sessionId), commands: await options.resolveSessionCommands(sessionId) }),
    residentSessions: options.listResidentSessions,
    admit: options.admitGoal,
    canStart: () => !stopped && (options.canStartAutomationRun?.() ?? true),
    onNotice: () => notices.requestTick(),
    onActivity: options.onActivity
  });
  const personalProjects = new PersonalProjects({
    persistenceRoot: () => options.getCommands().persistenceRoot,
    local: projectTasks,
    localStates: options.projects.localStates,
    connect: options.projects.connect,
    hostAlive: options.projects.hostAlive,
    authorize: options.projects.authorize,
    onNotice: () => notices.requestTick()
  });
  const automationScheduler = new AutomationScheduler({
    onActivity: options.onActivity,
    getRuntime: options.getRuntime,
    getStore: () => options.getCommands().automationStore,
    createFreshRuntime: options.createFreshRuntime,
    canStartRun: options.canStartAutomationRun,
    prepareIsolatedRun: async (automation, sessionId, fire) => {
      const root = options.getCommands().persistenceRoot;
      if (!await isPersonalWorkspace(root)) return undefined;
      const checkIn = automation.automationId === personalCheckInAutomationId;
      // 标记同时决定主对话迁走后的权限归属，失败时不能提交。
      await markBackgroundSession(root, sessionId, { kind: checkIn ? "check-in" : "routine", sourceId: automation.automationId, fireId: fire.fireId });
      const context = checkIn ? await personalCheckInContext(root, {
        listTasks: (mainSessionId, limit) => options.getCommands().taskRuns.list({ sessionId: mainSessionId, limit, order: "desc" }).tasks
      }) : await personalRoutineContext(root, automation);
      return { context, approvalTimeoutMs: personalApprovalTimeoutMs };
    },
    onIsolatedRunFinished: async (automation, fire, outcome, sessionId, prepared) => {
      // 个人助手工作区（「个人」文件夹和主对话所在的项目）里的例行任务：记一条运行记录，做完的结论贴进主对话。
      const root = options.getCommands().persistenceRoot;
      if (!prepared) return;
      await recordPersonalRoutineRun({
        fireId: fire.fireId, automationId: automation.automationId, persistenceRoot: root, sessionId,
        status: outcome.status === "completed" ? "completed" : outcome.status === "cancelled" ? "cancelled" : "failed",
        startedAt: fire.claimedAt ?? fire.scheduledAt, endedAt: new Date().toISOString(), costUsd: outcome.usage?.costUsd,
        reason: outcome.status === "completed" ? undefined : outcome.error
      }).catch((error: unknown) => console.warn(`[biny] 例行任务运行记录没有写下：${redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 300)}`));
      if (outcome.status !== "completed" && outcome.error !== approvalTimeoutMessage) return;
      const content = outcome.status === "completed" ? outcome.output : `「${automation.name}」${outcome.error}`;
      const result = await enqueuePersonalNotice({ key: `routine:${fire.fireId}`, kind: "routine", title: automation.name, content, sourceId: automation.automationId });
      if (result === "queued") notices.requestTick();
    }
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
    shouldReport: async (commands) => await personalReportsResults(commands.persistenceRoot),
    // 主对话里的后台任务结论不再开模型回合转述，而是排进通知队列原样贴出。
    takeOver: async (commands, sessionId, notice) => {
      if (notice.report === undefined || await readPersonalMainPointer(commands.persistenceRoot) !== sessionId) return false;
      const result = await enqueuePersonalNotice({
        key: `task:${notice.id}`, kind: "task", title: notice.title ?? "后台任务", content: notice.report, sourceId: notice.taskRunId
      });
      // 入队落盘后才确认送达：确认之后这条结论不会再随下一轮注入给模型。
      commands.taskCommunication?.acknowledge(notice, sessionId);
      if (result === "queued") notices.requestTick();
      return true;
    }
  });

  return {
    hasActiveWork: () => Boolean(automationScheduler.hasActiveWork()) || Boolean(graphSupervisor.hasActiveWork()) || Boolean(goalRunner.hasActiveWork())
      || taskReports.hasActiveWork() || notices.hasActiveWork() || personalRuns.hasActiveWork() || personalInbound.hasActiveWork()
      || projectTasks.hasActiveWork() || personalProjects.hasActiveWork() || followUps.hasActiveWork() || diary.hasActiveWork(),
    personalRuns,
    personalInbound,
    projectTasks,
    personalProjects,
    start(): void {
      if (stopped) return;
      automationScheduler.start();
      graphSupervisor.start();
      goalRunner.start();
      taskReports.start();
      notices.start();
      personalRuns.start();
      projectTasks.start();
      personalProjects.start();
      diary.start();
    },
    stop(): void {
      if (stopped) return;
      stopped = true;
      automationScheduler.stop();
      graphSupervisor.stop();
      goalRunner.stop();
      taskReports.stop();
      notices.stop();
      personalRuns.stop();
      projectTasks.stop();
      personalProjects.stop();
      diary.stop();
      unsubscribeGraphs();
    },
    handleRuntimeUpdate(update: AgentRuntimeUpdate): void {
      followUps.handle(update);
      if (update.snapshot.state.kind === "idle" || update.event?.type === "tool.completed") {
        graphSupervisor.requestTick();
        goalRunner.requestTick();
      }
      if (update.snapshot.state.kind === "idle") {
        taskReports.requestTick();
        notices.requestTick();
      }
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
