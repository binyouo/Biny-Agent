import type { DesktopAutomationItem } from "../../../../protocol.js";

export type AutomationWhen = "daily" | "weekdays" | "interval" | "once" | "cron";
export type AutomationIntervalUnit = "minutes" | "hours" | "days";

export interface AutomationDraft {
  prompt: string;
  when: AutomationWhen;
  clock: string;
  every: string;
  unit: AutomationIntervalUnit;
  at: string;
  cron: string;
  name: string;
  timezone?: string;
}

export type AutomationInput = {
  name: string;
  triggerType: "cron" | "interval" | "once";
  schedule: { cron?: string; timezone?: string; intervalMs?: number; at?: string };
  executionTemplate: { prompt: string; sessionId?: string };
};

export interface AutomationDraftError {
  field: "prompt" | "when";
  message: string;
}

const unitMs: Record<AutomationIntervalUnit, number> = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 };
const unitLabel: Record<AutomationIntervalUnit, string> = { minutes: "分钟", hours: "小时", days: "天" };
const pad = (value: number): string => String(value).padStart(2, "0");

export function newAutomationDraft(): AutomationDraft {
  return { prompt: "", when: "daily", clock: "09:00", every: "1", unit: "hours", at: "", cron: "0 9 * * *", name: "" };
}

function parseClock(value: string): { hour: number; minute: number } | undefined {
  const match = /^(\d{1,2}):(\d{2})$/u.exec(value.trim());
  if (!match) return undefined;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return hour < 24 && minute < 60 ? { hour, minute } : undefined;
}

function parseLocalDateTime(value: string): Date | undefined {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})[ T](\d{1,2}):(\d{2})$/u.exec(value.trim());
  if (!match) return undefined;
  const [year, month, day, hour, minute] = match.slice(1).map(Number) as [number, number, number, number, number];
  const date = new Date(year, month - 1, day, hour, minute);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day || hour > 23 || minute > 59) return undefined;
  return date;
}

export function localDateTimeText(iso: string | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function nameFor(draft: AutomationDraft, prompt: string): string {
  const name = draft.name.trim();
  if (name) return name;
  const line = prompt.split("\n")[0]!.trim();
  return line.length > 24 ? `${line.slice(0, 24)}…` : line;
}

export function automationDraftInput(draft: AutomationDraft, sessionId: string | undefined, now = Date.now()): AutomationInput | AutomationDraftError {
  const prompt = draft.prompt.trim();
  if (!prompt) return { field: "prompt", message: "请填写要做什么" };
  const base = { name: nameFor(draft, prompt), executionTemplate: { prompt, sessionId } };
  if (draft.when === "daily" || draft.when === "weekdays") {
    const clock = parseClock(draft.clock);
    if (!clock) return { field: "when", message: "请输入时间，如 09:00" };
    const cron = `${clock.minute} ${clock.hour} * * ${draft.when === "weekdays" ? "1-5" : "*"}`;
    return { ...base, triggerType: "cron", schedule: { cron, timezone: draft.timezone } };
  }
  if (draft.when === "interval") {
    const every = Number(draft.every.trim());
    if (!/^\d+$/u.test(draft.every.trim()) || every < 1) return { field: "when", message: "请输入整数" };
    return { ...base, triggerType: "interval", schedule: { intervalMs: every * unitMs[draft.unit] } };
  }
  if (draft.when === "once") {
    const at = parseLocalDateTime(draft.at);
    if (!at) return { field: "when", message: "请输入日期和时间，如 2026-12-04 09:00" };
    if (at.getTime() <= now) return { field: "when", message: "这个时间已经过了" };
    return { ...base, triggerType: "once", schedule: { at: at.toISOString() } };
  }
  const cron = draft.cron.trim().replace(/\s+/gu, " ");
  if (cron.split(" ").length !== 5) return { field: "when", message: "Cron 表达式有五段：分 时 日 月 周" };
  return { ...base, triggerType: "cron", schedule: { cron, timezone: draft.timezone } };
}

function simpleCron(cron: string | undefined): { when: "daily" | "weekdays"; clock: string } | undefined {
  const match = /^(\d{1,2}) (\d{1,2}) \* \* (\*|1-5)$/u.exec(cron?.trim() ?? "");
  if (!match || Number(match[1]) > 59 || Number(match[2]) > 23) return undefined;
  return { when: match[3] === "*" ? "daily" : "weekdays", clock: `${pad(Number(match[2]))}:${pad(Number(match[1]))}` };
}

export function automationDraftFromItem(item: DesktopAutomationItem): AutomationDraft {
  const draft = { ...newAutomationDraft(), prompt: item.prompt, name: item.name, timezone: item.schedule.timezone };
  if (item.triggerType === "cron") {
    const simple = simpleCron(item.schedule.cron);
    return simple ? { ...draft, ...simple } : { ...draft, when: "cron", cron: item.schedule.cron ?? "" };
  }
  if (item.triggerType === "once") return { ...draft, when: "once", at: localDateTimeText(item.schedule.at) };
  const ms = item.schedule.intervalMs ?? unitMs.hours;
  const unit: AutomationIntervalUnit = ms % unitMs.days === 0 ? "days" : ms % unitMs.hours === 0 ? "hours" : "minutes";
  return { ...draft, when: "interval", unit, every: String(Math.max(1, Math.round(ms / unitMs[unit]))) };
}

export function automationRebindInput(item: DesktopAutomationItem, sessionId: string): AutomationInput {
  const triggerType = item.triggerType === "heartbeat" ? "interval" : item.triggerType;
  return {
    name: item.name,
    triggerType,
    schedule: { cron: item.schedule.cron, timezone: item.schedule.timezone, intervalMs: item.schedule.intervalMs, at: item.schedule.at },
    executionTemplate: { prompt: item.prompt, sessionId }
  };
}

export function roughDuration(ms: number): string {
  const minutes = Math.round(Math.abs(ms) / 60_000);
  if (minutes < 1) return "不到 1 分钟";
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `大约 ${hours} 小时`;
  return `${Math.round(hours / 24)} 天`;
}

export function automationScheduleText(item: Pick<DesktopAutomationItem, "triggerType" | "schedule">): string {
  if (item.triggerType === "cron") {
    const simple = simpleCron(item.schedule.cron);
    if (simple) return `${simple.when === "daily" ? "每天" : "工作日"} ${simple.clock}`;
    return item.schedule.cron ?? "";
  }
  if (item.triggerType === "once") {
    const at = item.schedule.at ? new Date(item.schedule.at) : undefined;
    return at && !Number.isNaN(at.getTime()) ? `于 ${at.getMonth() + 1}月${at.getDate()}日 ${pad(at.getHours())}:${pad(at.getMinutes())} 执行一次` : "执行一次";
  }
  const ms = item.schedule.intervalMs ?? 0;
  const unit: AutomationIntervalUnit = ms >= unitMs.days && ms % unitMs.days === 0 ? "days" : ms >= unitMs.hours && ms % unitMs.hours === 0 ? "hours" : "minutes";
  return `每 ${Math.max(1, Math.round(ms / unitMs[unit]))} ${unitLabel[unit]}`;
}

export function automationNextText(item: Pick<DesktopAutomationItem, "status" | "nextFireAt">, now: number): string {
  if (item.status === "paused") return "已停用";
  if (item.status === "completed") return "已完成";
  if (item.status === "expired") return "已过期";
  if (item.status === "failed") return "连续失败，已停止";
  if (!item.nextFireAt) return "";
  const wait = Date.parse(item.nextFireAt) - now;
  return wait <= 30_000 ? "即将运行" : `${roughDuration(wait)}后运行`;
}

export function automationLastText(item: Pick<DesktopAutomationItem, "lastFireAt" | "runs">, now: number): string {
  const last = item.lastFireAt ?? item.runs[0]?.scheduledAt;
  return last ? `上次运行于 ${roughDuration(now - Date.parse(last))}前` : "尚未运行";
}

const runStatusText: Record<string, string> = {
  pending: "等待运行",
  deferred: "对话正忙，稍后运行",
  running: "运行中…",
  completed: "已完成",
  failed: "失败",
  needs_approval: "等待确认"
};

export function automationRunNotice(run: DesktopAutomationItem["runs"][number] | undefined): string | undefined {
  if (!run || run.status === "completed") return undefined;
  if (run.status === "failed") return run.error || runStatusText.failed;
  return runStatusText[run.status] ?? run.status;
}

export function automationRunText(run: { status: string; scheduledAt: string }, now: number): string {
  return `${roughDuration(now - Date.parse(run.scheduledAt))}前 · ${runStatusText[run.status] ?? run.status}`;
}
