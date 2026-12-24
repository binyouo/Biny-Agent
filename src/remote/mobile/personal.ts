/** 手机「个人助手」各页的数据：把桌面同一份汇总换成手机应用的格式，操作也走桌面的同一个入口。 */
import type { PersonalOverview, PersonalOverviewApproval, PersonalOverviewRun } from "../../runtime/personalOverview.js";
import { clean } from "./rows.js";

type Json = Record<string, unknown>;

const runStatuses: Record<PersonalOverviewRun["status"], string> = { running: "running", waiting: "waiting", completed: "done", failed: "failed", cancelled: "skipped" };

export function personalRunJson(run: PersonalOverviewRun): Json {
  return clean({ id: run.id, kind: run.kind, title: run.title, status: runStatuses[run.status], threadId: run.sessionId, startedAt: run.startedAt,
    summary: run.status === "failed" ? undefined : run.summary, error: run.status === "failed" ? run.summary : undefined, costUsd: run.costUsd });
}

export function personalApprovalJson(approval: PersonalOverviewApproval): Json {
  return { id: approval.requestId, threadId: approval.sessionId, category: "", action: [approval.title, approval.preview ?? approval.detail].filter(Boolean).join("\n") };
}

export function personalTodayJson(overview: PersonalOverview, window: { date?: string; days: number; tz: number }): Json {
  // 手机给的是它自己的日期和时区（相对 UTC 的分钟数）。
  const end = window.date && /^\d{4}-\d{2}-\d{2}$/u.test(window.date) ? Date.parse(`${window.date}T00:00:00Z`) - window.tz * 60_000 + 86_400_000 : Date.now();
  const start = end - Math.min(90, Math.max(1, window.days)) * 86_400_000;
  const within = (at: string): boolean => { const time = Date.parse(at); return time >= start && time < end; };
  const row = (run: PersonalOverviewRun): Json => clean({ id: run.id, kind: run.kind, title: run.title, status: runStatuses[run.status], summary: run.summary,
    at: run.endedAt ?? run.startedAt, runThreadId: run.sessionId });
  const runs = overview.runs.filter(run => within(run.endedAt ?? run.startedAt));
  const attention = [
    ...overview.approvals.map(approval => ({ id: approval.requestId, kind: "approval", title: approval.title, status: "pending", summary: approval.preview ?? approval.detail ?? "", threadId: approval.sessionId })),
    ...runs.filter(run => run.status === "failed" || run.status === "waiting" && !overview.approvals.some(item => item.sessionId === run.sessionId)).map(row)
  ];
  const settled = runs.filter(run => run.status === "completed" || run.status === "cancelled");
  return { running: overview.runs.filter(run => run.status === "running").length, attention,
    items: settled.filter(run => !run.quiet).map(row), quiet: settled.filter(run => run.quiet).map(row) };
}

export function personalJobs(overview: PersonalOverview): Json[] {
  return overview.routines.map(routine => clean({
    id: routine.automationId, name: routine.name, scheduleType: "text", schedule: routine.scheduleText, enabled: routine.status === "active",
    payload: { agentTurn: routine.prompt, personalCheckIn: routine.checkIn }, lastRunAt: routine.lastFireAt, runCount: routine.runs.length
  }));
}

export function personalJobRuns(overview: PersonalOverview, automationId: string, limit: number): Json[] {
  const routine = overview.routines.find(item => item.automationId === automationId);
  return (routine?.runs ?? []).slice(0, limit).map(run => clean({ id: run.id, startedAt: run.startedAt, completedAt: run.endedAt,
    result: run.status === "failed" ? undefined : run.summary, error: run.status === "failed" ? run.summary ?? "Failed" : undefined }));
}
