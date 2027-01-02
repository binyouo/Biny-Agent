/**
 * Runtime Host 的业务组合边界。
 *
 * Host kernel 只负责连接、生命周期和请求路由；自动化与目标图监督器由这里统一装配，避免
 * Server 构造函数继续增长成第二个 composition root。
 */
import { approvalTimeoutMessage, AutomationScheduler } from "../AutomationScheduler.js";
import type { CommandRuntime } from "../CommandRuntime.js";
import type { ProjectServices } from "../ProjectServices.js";
import { GraphSupervisor } from "../GoalGraphStore.js";
import { SessionGoalRunner } from "../SessionGoalRunner.js";
import { TaskReportWaker } from "../TaskReportWaker.js";
import { personalReportsResults, readPersonalRunSettings } from "../personalPolicy.js";
import { personalPromiseInReply, personalSoulGrowthAnswer, writePersonalSideReply } from "../personalAsides.js";
import { isPersonalWorkspace, readPersonalMainPointer } from "../personalMain.js";
import { enqueuePersonalNotice, PersonalNoticeDeliverer } from "../personalNotices.js";
import { personalCheckInAutomationId, personalCheckInContext, personalRoutineContext, personalRoutineReason } from "../personalCheckIn.js";
import { PersonalDiary } from "../personalDiary.js";
import { PersonalFollowUps } from "../personalFollowUp.js";
import { PersonalSideReplies } from "../personalSideReply.js";
import { PersonalSoulGrowth } from "../personalSoulGrowth.js";
import { markBackgroundSession, personalApprovalTimeoutMs, PersonalRunService, recordPersonalRoutineRun } from "../personalRuns.js";
import { ProjectWorkService, type ProjectWorkServiceOptions } from "../projectWork.js";
import { attachmentRoot, readAttachmentFromRoot } from "../../attachments/store.js";
import { redactSecrets } from "../../utils/secrets.js";
import type { InteractiveRuntimeHandle } from "../InteractiveAgentRuntime.js";
import type { AgentRuntimeUpdate } from "../agentEvents.js";

export interface RuntimeHostBusinessComposition {
  /** observed 表示有客户端连着：这时还开着的 PR 也算，没人看着时不为它留在后台。 */
  hasActiveWork(observed?: boolean): boolean;
  start(): void;
  stop(): void;
  handleRuntimeUpdate(update: AgentRuntimeUpdate): void;
  runAutomation(automationId: string): Promise<unknown>;
  /** 个人助手主对话派出的后台运行。 */
  readonly personalRuns: PersonalRunService;
  /** 项目对话派出的事。 */
  readonly projectWork: ProjectWorkService;
  /** 主对话忙时先回一句。 */
  readonly sideReplies: PersonalSideReplies;
  recoverGraphs(): void;
  scheduleGraphs(): void;
  scheduleGoals(): void;
}

export interface RuntimeHostBusinessCompositionOptions {
  onActivity?(): void;
  getRuntime(): InteractiveRuntimeHandle;
  /** 项目级存储归 Host 所有，不经过任何一条会话。 */
  services: Pick<ProjectServices, "runtimeAuthority" | "taskRuns" | "automationStore" | "graphs" | "sessionGoals">;
  persistenceRoot: string;
  getAttachmentRoot?(): string | undefined;
  createFreshRuntime: (sessionId?: string) => Promise<InteractiveRuntimeHandle>;
  /** 项目里一件事的会话与工作树；见 ProjectWorkServiceOptions。 */
  projectWork: Pick<ProjectWorkServiceOptions, "createRuntime" | "resolveRuntime" | "merge" | "release" | "skipQuestion" | "models">;
  resolveSessionRuntime: (sessionId: string) => Promise<InteractiveRuntimeHandle>;
  resolveSessionCommands: (sessionId: string) => Promise<CommandRuntime>;
  sessionExists?: (sessionId: string) => Promise<boolean>;
  canStartAutomationRun?: () => boolean;
  /** 会话正在重建或重建失败时，它的目标先不推进。 */
  isSessionAvailable?: (sessionId: string) => boolean;
  onGraphChange?(): void;
  admitGoal<T>(sessionId: string, execute: () => Promise<T>): Promise<T>;
  /** 当前驻留的会话；后台任务结论只唤醒仍在 Host 中的父会话。 */
  listResidentSessions(): ReadonlyArray<{ runtime: InteractiveRuntimeHandle; commands: CommandRuntime }>;
}

export function createRuntimeHostBusinessComposition(
  options: RuntimeHostBusinessCompositionOptions
): RuntimeHostBusinessComposition {
  let stopped = false;
  const { services, persistenceRoot } = options;
  const unsubscribeGraphs = services.graphs.subscribe(() => {
    if (!stopped) options.onGraphChange?.();
  });
  // 个人助手工作区：后台任务、例行任务和心跳的结论排队后原样贴进主对话。其它工作区没有主对话指针，队列不会有内容。
  const notices = new PersonalNoticeDeliverer({
    persistenceRoot: () => persistenceRoot,
    resolveRuntime: options.resolveSessionRuntime,
    canStart: () => !stopped && (options.canStartAutomationRun?.() ?? true),
    admit: options.admitGoal,
    onActivity: options.onActivity,
    findRun: runId => services.runtimeAuthority.getRun(runId)
  });
  const followUps = new PersonalFollowUps({
    persistenceRoot: () => persistenceRoot,
    resolveRuntime: options.resolveSessionRuntime,
    judge: async (sessionId, reply) => await personalPromiseInReply((await options.resolveSessionCommands(sessionId)).agent, reply),
    receiptEmoji: async () => (await readPersonalRunSettings(persistenceRoot).catch(() => undefined))?.receiptEmoji ?? null,
    admit: options.admitGoal,
    canStart: () => !stopped && (options.canStartAutomationRun?.() ?? true)
  });
  const sideReplies = new PersonalSideReplies({
    persistenceRoot: () => persistenceRoot,
    write: async (sessionId, message) => await writePersonalSideReply((await options.resolveSessionCommands(sessionId)).agent, message)
  });
  // 主对话每天自动写前一天的日记，作为跨天回忆的入口；只在主对话所在的 Host 里跑。
  const diary = new PersonalDiary({
    persistenceRoot: () => persistenceRoot,
    refresh: async (sessionId, dateKey) => await (await options.resolveSessionCommands(sessionId)).agent.refreshDailyDiary(dateKey, { personal: true }),
    canStart: () => !stopped && (options.canStartAutomationRun?.() ?? true)
  });
  const soulGrowth = new PersonalSoulGrowth({
    persistenceRoot: () => persistenceRoot,
    ask: async (sessionId, system, prompt) => await personalSoulGrowthAnswer((await options.resolveSessionCommands(sessionId)).agent, system, prompt),
    canStart: () => !stopped && (options.canStartAutomationRun?.() ?? true)
  });
  const personalRuns = new PersonalRunService({
    persistenceRoot: () => persistenceRoot,
    createRuntime: async () => await options.createFreshRuntime(),
    canStart: () => !stopped && (options.canStartAutomationRun?.() ?? true),
    onNotice: () => notices.requestTick(),
    onActivity: options.onActivity
  });
  const projectWork = new ProjectWorkService({
    ...options.projectWork,
    persistenceRoot: () => persistenceRoot,
    loadFile: async (file) => await readAttachmentFromRoot(options.getAttachmentRoot?.() ?? attachmentRoot(persistenceRoot), file),
    resolveMain: options.resolveSessionRuntime,
    canStart: () => !stopped && (options.canStartAutomationRun?.() ?? true),
    onActivity: options.onActivity
  });
  const automationScheduler = new AutomationScheduler({
    onActivity: options.onActivity,
    getRuntime: options.getRuntime,
    getStore: () => services.automationStore,
    createFreshRuntime: options.createFreshRuntime,
    canStartRun: options.canStartAutomationRun,
    prepareIsolatedRun: async (automation, sessionId, fire) => {
      const checkIn = automation.automationId === personalCheckInAutomationId;
      // 主对话搬走或删除后，留在原项目里的主动问候没有归处，不能变成一条普通会话。桌面端会在主对话所在的项目里维护它。
      if (checkIn && !await readPersonalMainPointer(persistenceRoot)) services.automationStore.pause(automation.automationId);
      if (!await isPersonalWorkspace(persistenceRoot)) return undefined;
      // 标记同时决定主对话迁走后的权限归属，失败时不能提交。
      await markBackgroundSession(persistenceRoot, sessionId, { kind: checkIn ? "check-in" : "routine", sourceId: automation.automationId, fireId: fire.fireId });
      const context = checkIn ? await personalCheckInContext(persistenceRoot, {
        listTasks: (mainSessionId, limit) => services.taskRuns.list({ sessionId: mainSessionId, limit, order: "desc" }).tasks
      }) : await personalRoutineContext(persistenceRoot, automation);
      return { context, approvalTimeoutMs: personalApprovalTimeoutMs };
    },
    onIsolatedRunFinished: async (automation, fire, outcome, sessionId, prepared) => {
      // 个人助手工作区（「个人」文件夹和主对话所在的项目）里的例行任务：记一条运行记录，做完的结论贴进主对话。
      if (!prepared) return;
      await recordPersonalRoutineRun({
        fireId: fire.fireId, automationId: automation.automationId, persistenceRoot, sessionId,
        status: outcome.status === "completed" ? "completed" : outcome.status === "cancelled" ? "cancelled" : "failed",
        startedAt: fire.claimedAt ?? fire.scheduledAt, endedAt: new Date().toISOString(), costUsd: outcome.usage?.costUsd,
        reason: outcome.status === "completed" ? undefined : outcome.error
      }).catch((error: unknown) => console.warn(`[biny] 例行任务运行记录没有写下：${redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 300)}`));
      if (outcome.status !== "completed" && outcome.error !== approvalTimeoutMessage) return;
      const content = outcome.status === "completed" ? outcome.output : `「${automation.name}」${outcome.error}`;
      const result = await enqueuePersonalNotice({ key: `routine:${fire.fireId}`, kind: "routine", title: automation.name, content, sourceId: automation.automationId,
        why: await personalRoutineReason(persistenceRoot, automation) });
      if (result === "queued") notices.requestTick();
    }
  });
  const graphSupervisor = new GraphSupervisor({
    onActivity: options.onActivity,
    getStore: () => services.graphs,
    getTaskRuns: () => services.taskRuns,
    resolveSupervisorRuntime: options.resolveSessionRuntime,
    resolveSupervisorCommands: options.resolveSessionCommands,
    supervisorSessionExists: options.sessionExists
  });
  const goalRunner = new SessionGoalRunner({
    store: services.sessionGoals,
    isSessionAvailable: options.isSessionAvailable,
    resolveRuntime: options.resolveSessionRuntime,
    resolveCommands: options.resolveSessionCommands,
    sessionExists: options.sessionExists,
    canStart: () => !stopped && (options.canStartAutomationRun?.() ?? true),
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
    hasActiveWork: (observed) => Boolean(automationScheduler.hasActiveWork()) || Boolean(graphSupervisor.hasActiveWork()) || Boolean(goalRunner.hasActiveWork())
      || taskReports.hasActiveWork() || notices.hasActiveWork() || personalRuns.hasActiveWork() || projectWork.hasActiveWork() || (observed === true && projectWork.isWatching()) || followUps.hasActiveWork() || sideReplies.hasActiveWork() || diary.hasActiveWork() || soulGrowth.hasActiveWork(),
    personalRuns,
    projectWork,
    sideReplies,
    start(): void {
      if (stopped) return;
      automationScheduler.start();
      graphSupervisor.start();
      goalRunner.start();
      taskReports.start();
      notices.start();
      personalRuns.start();
      projectWork.start();
      diary.start();
      soulGrowth.start();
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
      projectWork.stop();
      diary.stop();
      soulGrowth.stop();
      unsubscribeGraphs();
    },
    handleRuntimeUpdate(update: AgentRuntimeUpdate): void {
      followUps.handle(update);
      projectWork.handle(update);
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
      services.graphs.recoverRunningNodes(services.taskRuns);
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
