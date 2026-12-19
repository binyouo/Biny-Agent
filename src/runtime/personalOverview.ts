/**
 * 个人助手的「今日」「例行任务」和「运行中的任务」用的同一份汇总：等你确认的、后台运行、例行任务和它们的运行记录、
 * 贴回主对话的结论，以及今天花了多少。
 *
 * 这里只做整理，不读文件也不连 Host：数据由 Desktop 主进程从各处收齐后交进来（后台运行记录和通知队列在全局状态目录，
 * 定时任务和授权请求在个人助手工作区的 Host 或本地库，费用来自后台会话的用量记录）。桌面界面、手机端拿到的都是这份结果。
 * 文件不引入 Node 模块，渲染层和主进程都能用。
 */

export type PersonalOverviewRunKind = "dispatch" | "routine";
export type PersonalOverviewRunStatus = "running" | "waiting" | "completed" | "failed" | "cancelled";

/** 一次后台运行或例行任务的一次运行。 */
export interface PersonalOverviewRun {
  /** 后台运行的 runId（bg-…）、交给项目的任务 ID（pt-…）或例行任务这次触发的 fireId。 */
  id: string;
  kind: PersonalOverviewRunKind;
  title: string;
  status: PersonalOverviewRunStatus;
  /** 一两句：结论开头、失败原因或在等什么。 */
  summary?: string;
  /** 跑完了但没有新内容，「今日」和最近运行里折起来。 */
  quiet?: boolean;
  /** 结论已经贴进主对话。 */
  told?: boolean;
  startedAt: string;
  endedAt?: string;
  projectId?: string;
  sessionId?: string;
  costUsd?: number;
  routineId?: string;
  /** waiting 时在等你回答它的问题，而不是等授权。 */
  asking?: true;
  /** 交给项目的任务：所在项目，以及主对话里交代过它的各条消息，会话卡片挂在这些消息的回复下面。 */
  project?: { name: string; messageIds: string[] };
}

export interface PersonalOverviewApproval {
  projectId: string;
  sessionId: string;
  requestId: string;
  /** 要做的事，例如「Command execution request」或预订摘要。 */
  title: string;
  /** 为什么要问：个人助手档位的说明或工具给的理由。 */
  detail?: string;
  /** 命令、目标文件等原样内容。 */
  preview?: string;
  /** 来自哪次后台运行或例行任务。 */
  source?: string;
  /** 高风险操作要打字确认，不能在列表里一键批准，得打开那条会话处理。 */
  needsConfirmation?: boolean;
}

export interface PersonalOverviewRoutine {
  projectId: string;
  automationId: string;
  name: string;
  scheduleText: string;
  /** 结束条件：跑几次、到哪天为止。 */
  endText?: string;
  status: "active" | "paused" | "completed" | "failed" | "expired";
  nextFireAt?: string;
  lastFireAt?: string;
  prompt: string;
  /** 主动问候（例行检查）：启停归设置里的开关。 */
  checkIn: boolean;
  /** 在哪条对话里、因为哪句话建的。 */
  source?: { createdAt: string; sessionId?: string; text?: string };
  runs: PersonalOverviewRun[];
}

export interface PersonalOverviewResult {
  key: string;
  kind: "task" | "routine" | "heartbeat" | "message";
  title: string;
  content: string;
  createdAt: string;
  /** pending：还没贴出；skipped：没有新内容，只记下。 */
  status: "pending" | "deferred" | "delivered" | "skipped";
  sessionId?: string;
  runId?: string;
}

export interface PersonalOverview {
  generatedAt: string;
  approvals: PersonalOverviewApproval[];
  /** 后台运行和例行运行，进行中的在前，其余按开始时间新的在前。 */
  runs: PersonalOverviewRun[];
  routines: PersonalOverviewRoutine[];
  /** 贴回主对话（或因没有新内容只记下）的结论，新的在前。 */
  results: PersonalOverviewResult[];
  /** 今天后台会话花的钱；用量没有价格时为空。 */
  costToday?: number;
  /** 后台会话（主动问候、例行任务、后台运行）条数。 */
  backgroundSessions: number;
  sessions: Array<{ projectId: string; sessionId: string; title: string; startedAt: string }>;
}

export interface PersonalOverviewInput {
  now: Date;
  backgroundRuns: ReadonlyArray<{
    runId: string; title: string; status: PersonalOverviewRunStatus; projectId?: string; sessionId: string;
    createdAt: string; endedAt?: string; reason?: string; costUsd?: number;
  }>;
  /** 交给各个项目的任务；项目已经移除时没有 projectId。 */
  projectTasks?: ReadonlyArray<{
    taskId: string; title: string; status: PersonalOverviewRunStatus | "waiting_user"; projectId?: string; projectName: string; sessionId: string; turn: number;
    startedAt: string; endedAt?: string; question?: string; reason?: string; result?: string; costUsd?: number; messageIds: readonly string[];
  }>;
  /** 例行任务每次运行结束时记下的会话和费用。 */
  routineRuns: ReadonlyArray<{ projectId?: string; fireId: string; automationId: string; sessionId: string; startedAt: string; endedAt: string; costUsd?: number; reason?: string }>;
  notices: ReadonlyArray<PersonalOverviewResult & { sourceId?: string }>;
  automations: ReadonlyArray<{
    projectId: string; automationId: string; name: string; triggerType: "heartbeat" | "cron" | "interval" | "once";
    schedule: { cron?: string; timezone?: string; intervalMs?: number; at?: string };
    prompt: string; status: PersonalOverviewRoutine["status"]; nextFireAt?: string; lastFireAt?: string;
    maxFires?: number; expiresAt?: string; fireCount?: number; source?: PersonalOverviewRoutine["source"];
    runs: ReadonlyArray<{ fireId: string; status: string; scheduledAt: string; runId?: string; error?: string }>;
  }>;
  approvals: ReadonlyArray<PersonalOverviewApproval>;
  checkInAutomationId: string;
}

const summaryLimit = 160;
const runLimit = 60;
const resultLimit = 120;
const routineRunLimit = 10;

export function buildPersonalOverview(input: PersonalOverviewInput): PersonalOverview {
  const notices = new Map(input.notices.map(notice => [notice.key, notice]));
  const routineRuns = new Map(input.routineRuns.map(run => [run.fireId, run]));
  const dispatched = input.backgroundRuns.map((run): PersonalOverviewRun => {
    const notice = notices.get(`run:${run.runId}`);
    return {
      id: run.runId, kind: "dispatch", title: run.title, status: run.status,
      summary: run.status === "completed" ? excerpt(notice?.content) : run.status === "waiting" ? "等你确认" : excerpt(run.reason),
      quiet: notice?.status === "skipped" || undefined, told: notice?.status === "delivered" || undefined,
      startedAt: run.createdAt, endedAt: run.endedAt, projectId: run.projectId, sessionId: run.sessionId, costUsd: run.costUsd
    };
  });
  const handedOver = (input.projectTasks ?? []).map((task): PersonalOverviewRun => {
    const notice = notices.get(`project:${task.taskId}:${String(task.turn)}`);
    return {
      id: task.taskId, kind: "dispatch", title: task.title, status: task.status === "waiting_user" ? "waiting" : task.status, asking: task.status === "waiting_user" || undefined,
      summary: task.status === "completed" ? excerpt(task.result) : task.status === "waiting" ? "等你确认" : task.status === "waiting_user" ? excerpt(task.question) : excerpt(task.reason),
      told: notice?.status === "delivered" || undefined, startedAt: task.startedAt, endedAt: task.endedAt,
      projectId: task.projectId, sessionId: task.sessionId, costUsd: task.costUsd, project: { name: task.projectName, messageIds: [...task.messageIds] }
    };
  });
  const routines = input.automations.map((automation): PersonalOverviewRoutine => {
    const runs = automation.runs.flatMap((fire): PersonalOverviewRun[] => {
      const status = fireStatus(fire.status);
      if (!status) return [];
      const notice = notices.get(`routine:${fire.fireId}`);
      const recorded = routineRuns.get(fire.fireId);
      return [{
        id: fire.fireId, kind: "routine", title: automation.name, status,
        summary: status === "failed" ? excerpt(fire.error ?? recorded?.reason) : status === "waiting" ? "等你确认" : notice ? (notice.status === "skipped" ? "没有新内容" : excerpt(notice.content)) : undefined,
        quiet: notice?.status === "skipped" || undefined, told: notice?.status === "delivered" || undefined,
        startedAt: recorded?.startedAt ?? fire.scheduledAt, endedAt: recorded?.endedAt, projectId: automation.projectId,
        sessionId: recorded?.sessionId, costUsd: recorded?.costUsd, routineId: automation.automationId
      }];
    });
    return {
      projectId: automation.projectId, automationId: automation.automationId, name: automation.name,
      scheduleText: personalScheduleText(automation.triggerType, automation.schedule),
      endText: personalEndText(automation, input.now),
      status: automation.status, nextFireAt: automation.nextFireAt, lastFireAt: automation.lastFireAt, prompt: automation.prompt,
      checkIn: automation.automationId === input.checkInAutomationId, source: automation.source,
      runs: runs.slice(0, routineRunLimit)
    };
  }).sort((left, right) => Number(right.checkIn) - Number(left.checkIn) || statusRank(left.status) - statusRank(right.status) || left.name.localeCompare(right.name));
  const runs = [...dispatched, ...handedOver, ...routines.flatMap(routine => routine.runs)]
    .sort((left, right) => Number(active(right)) - Number(active(left)) || Date.parse(right.startedAt) - Date.parse(left.startedAt))
    .slice(0, runLimit);
  const titles = new Map<string, string>();
  for (const run of input.backgroundRuns) titles.set(run.sessionId, run.title);
  for (const task of input.projectTasks ?? []) titles.set(task.sessionId, `${task.projectName} · ${task.title}`);
  const names = new Map(input.automations.map(automation => [automation.automationId, automation.name]));
  for (const run of input.routineRuns) {
    const name = names.get(run.automationId);
    if (name && !titles.has(run.sessionId)) titles.set(run.sessionId, name);
  }
  const sessions = [
    ...input.backgroundRuns.map(run => ({ projectId: run.projectId, sessionId: run.sessionId, title: run.title, startedAt: run.createdAt })),
    ...input.routineRuns.map(run => ({ projectId: run.projectId, sessionId: run.sessionId,
      title: notices.get(`routine:${run.fireId}`)?.title ?? titles.get(run.sessionId) ?? "例行任务", startedAt: run.startedAt }))
  ].flatMap(item => item.projectId ? [{ ...item, projectId: item.projectId }] : [])
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const today = localDay(input.now);
  const todaysCosts = [
    ...input.backgroundRuns.map(run => ({ at: run.createdAt, costUsd: run.costUsd })),
    ...(input.projectTasks ?? []).map(task => ({ at: task.startedAt, costUsd: task.costUsd })),
    ...input.routineRuns.map(run => ({ at: run.startedAt, costUsd: run.costUsd }))
  ].filter(item => item.costUsd !== undefined && localDay(new Date(item.at)) === today);
  return {
    generatedAt: input.now.toISOString(),
    approvals: input.approvals.map(approval => ({ ...approval, source: approval.source ?? titles.get(approval.sessionId) })),
    runs,
    routines,
    results: [...input.notices].sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt)).slice(0, resultLimit)
      .map(({ key, kind, title, content, createdAt, status, sessionId, runId }) => ({ key, kind, title, content, createdAt, status, sessionId, runId })),
    costToday: todaysCosts.length ? todaysCosts.reduce((sum, item) => sum + (item.costUsd ?? 0), 0) : undefined,
    sessions,
    backgroundSessions: input.backgroundRuns.length + input.routineRuns.length
  };
}

/** 本机时区的日期，`YYYY-MM-DD`；「今天 / 昨天 / 更早」按它分。 */
export function localDay(date: Date): string {
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 定时任务的时间，例如「每天 13:00」「每天 9:30、13:30」「工作日 9:00」「每 2 小时」「12 月 13 日 10:00 一次」。 */
export function personalScheduleText(triggerType: "heartbeat" | "cron" | "interval" | "once", schedule: { cron?: string; intervalMs?: number; at?: string }): string {
  if (triggerType === "cron") return cronText(schedule.cron) ?? schedule.cron ?? "";
  if (triggerType === "once") {
    const at = schedule.at ? new Date(schedule.at) : undefined;
    return at && !Number.isNaN(at.getTime()) ? `${String(at.getMonth() + 1)} 月 ${String(at.getDate())} 日 ${clock(at.getHours(), at.getMinutes())} 一次` : "一次";
  }
  const ms = schedule.intervalMs ?? 0;
  const day = 86_400_000;
  const hour = 3_600_000;
  if (ms >= day && ms % day === 0) return ms === day ? "每天" : `每 ${String(ms / day)} 天`;
  if (ms >= hour && ms % hour === 0) return ms === hour ? "每小时" : `每 ${String(ms / hour)} 小时`;
  return `每 ${String(Math.max(1, Math.round(ms / 60_000)))} 分钟`;
}

/** 认得出的 cron 写成中文：固定分钟、若干个小时，每天 / 工作日 / 每周某天。 */
function cronText(cron: string | undefined): string | undefined {
  const match = /^(\d{1,2}) (\d{1,2}(?:,\d{1,2})*) \* \* (\*|1-5|[0-6])$/u.exec(cron?.trim() ?? "");
  if (!match) return undefined;
  const minute = Number(match[1]);
  const hours = match[2]!.split(",").map(Number);
  if (minute > 59 || hours.some(hour => hour > 23)) return undefined;
  const times = hours.map(hour => clock(hour, minute)).join("、");
  const day = match[3]!;
  const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  return `${day === "*" ? "每天" : day === "1-5" ? "工作日" : `每${weekdays[Number(day)]!}`} ${times}`;
}

/** 结束条件：「跑满 5 次后结束（还剩 3 次）」「最晚 1 月 7 日」。没有时为空。 */
export function personalEndText(automation: { maxFires?: number; expiresAt?: string; fireCount?: number }, now: Date): string | undefined {
  const parts: string[] = [];
  if (automation.maxFires !== undefined) {
    const left = automation.fireCount === undefined ? undefined : Math.max(0, automation.maxFires - automation.fireCount);
    parts.push(`跑 ${String(automation.maxFires)} 次后结束${left === undefined ? "" : `（还剩 ${String(left)} 次）`}`);
  }
  if (automation.expiresAt) {
    const until = new Date(automation.expiresAt);
    if (!Number.isNaN(until.getTime())) {
      const sameYear = until.getFullYear() === now.getFullYear();
      parts.push(`最晚 ${sameYear ? "" : `${String(until.getFullYear())} 年 `}${String(until.getMonth() + 1)} 月 ${String(until.getDate())} 日`);
    }
  }
  return parts.length ? parts.join("；") : undefined;
}

/** 状态字：运行中 / 等你确认 / 完成 / 失败 / 已停止。 */
export function personalRunStatusText({ status, asking }: Pick<PersonalOverviewRun, "status" | "asking">): string {
  return { running: "运行中", waiting: asking ? "等你回答" : "等你确认", completed: "完成", failed: "失败", cancelled: "已停止" }[status];
}

function fireStatus(status: string): PersonalOverviewRunStatus | undefined {
  if (status === "running") return "running";
  if (status === "needs_approval") return "waiting";
  if (status === "completed") return "completed";
  if (status === "failed") return "failed";
  return undefined;
}

function excerpt(text: string | undefined): string | undefined {
  const line = text?.replace(/\s+/gu, " ").trim();
  if (!line) return undefined;
  return line.length > summaryLimit ? `${line.slice(0, summaryLimit)}…` : line;
}

const active = (run: PersonalOverviewRun): boolean => run.status === "running" || run.status === "waiting";
const statusRank = (status: PersonalOverviewRoutine["status"]): number => status === "active" ? 0 : status === "paused" ? 1 : 2;
const pad = (value: number): string => String(value).padStart(2, "0");
const clock = (hours: number, minutes: number): string => `${String(hours)}:${pad(minutes)}`;
