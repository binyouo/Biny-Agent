/** 设置「个人助手」页的后台任务列表：从运行时投影里挑出派到后台的任务，换成卡片要显示的字段。 */
import { roughDuration } from "./automationText.js";

export interface PersonalTaskItem {
  taskRunId: string;
  sessionId?: string;
  title: string;
  status: string;
  updatedAt: string;
  /** 还在排队、运行或等确认，可以停止。 */
  active: boolean;
}

const statusText: Record<string, string> = {
  queued: "排队中",
  created: "排队中",
  running: "进行中",
  verifying: "进行中",
  needs_approval: "等你确认",
  completed: "已完成",
  failed: "失败",
  incomplete: "没做完",
  blocked: "被拦下",
  policy_denied: "被拦下",
  budget_exhausted: "超出用量",
  aborted: "已停止",
  cancelled: "已停止"
};
const activeStatuses = new Set(["queued", "created", "running", "verifying", "needs_approval"]);

/** 只列后台任务（派出去、做完回报的那种），最新的在前；同步等结果的任务已在对话里结束，不列出。 */
export function personalTaskItems(projection: unknown, limit = 20): PersonalTaskItem[] {
  const tasks = isRecord(projection) && Array.isArray(projection.tasks) ? projection.tasks : [];
  const items: PersonalTaskItem[] = [];
  for (const record of tasks) {
    if (!isRecord(record) || typeof record.taskRunId !== "string" || typeof record.status !== "string" || typeof record.updatedAt !== "string") continue;
    const task = isRecord(record.task) ? record.task : {};
    if (task.notifyParent !== true) continue;
    items.push({
      taskRunId: record.taskRunId,
      sessionId: typeof record.sessionId === "string" ? record.sessionId : undefined,
      title: firstText(task.description) ?? firstText(task.name) ?? firstText(task.prompt) ?? "后台任务",
      status: record.status,
      updatedAt: record.updatedAt,
      active: activeStatuses.has(record.status)
    });
    if (items.length >= limit) break;
  }
  return items;
}

export function personalTaskStatusText(item: Pick<PersonalTaskItem, "status" | "updatedAt">, now: number): string {
  return `${statusText[item.status] ?? item.status} · ${roughDuration(now - Date.parse(item.updatedAt))}前`;
}

function firstText(value: unknown): string | undefined {
  const line = typeof value === "string" ? value.trim().split("\n")[0]?.trim() : undefined;
  return line ? line.slice(0, 120) : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
