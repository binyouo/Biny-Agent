/** 个人助手页面上的日期、时间和费用写法；按本机时区。 */
import { localDay, type PersonalOverview, type PersonalOverviewResult, type PersonalOverviewRun } from "../../../../../runtime/personalOverview.js";

export type PersonalDay = "today" | "yesterday" | "earlier";

const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const pad = (value: number): string => String(value).padStart(2, "0");

/** 某个时间落在今天、昨天还是更早。 */
export function personalDayOf(iso: string, now: Date): PersonalDay {
  const day = localDay(new Date(iso));
  if (day === localDay(now)) return "today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  return day === localDay(yesterday) ? "yesterday" : "earlier";
}

/** 「12月10日 周四」。 */
export function personalDateTitle(date: Date): string {
  return `${String(date.getMonth() + 1)}月${String(date.getDate())}日 ${weekdays[date.getDay()]!}`;
}

/** 「13:00」。 */
export function personalClock(iso: string): string {
  const date = new Date(iso);
  return `${String(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 今天的只写时间，昨天写「昨天 13:00」，再早写「12/8 13:00」。 */
export function personalWhen(iso: string, now: Date): string {
  const day = personalDayOf(iso, now);
  if (day === "today") return `今天 ${personalClock(iso)}`;
  if (day === "yesterday") return `昨天 ${personalClock(iso)}`;
  const date = new Date(iso);
  return `${String(date.getMonth() + 1)}/${String(date.getDate())} ${personalClock(iso)}`;
}

/** 「4 分钟」「3 小时前」：进行中的写已经跑了多久，结束的写多久以前。 */
export function personalAgo(run: Pick<PersonalOverviewRun, "status" | "startedAt" | "endedAt">, now: Date): string {
  const running = run.status === "running" || run.status === "waiting";
  const ms = Math.max(0, now.getTime() - Date.parse(running ? run.startedAt : run.endedAt ?? run.startedAt));
  const minutes = Math.round(ms / 60_000);
  const text = minutes < 1 ? "不到 1 分钟" : minutes < 60 ? `${String(minutes)} 分钟` : minutes < 1_440 ? `${String(Math.round(minutes / 60))} 小时` : `${String(Math.round(minutes / 1_440))} 天`;
  return running ? text : `${text}前`;
}

/** 「下次明天 13:00」「下次 17:30」。 */
export function personalNextText(iso: string | undefined, now: Date): string | undefined {
  if (!iso) return undefined;
  const day = personalDayOf(iso, now);
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (day === "today") return `下次 ${personalClock(iso)}`;
  if (localDay(new Date(iso)) === localDay(tomorrow)) return `下次明天 ${personalClock(iso)}`;
  const date = new Date(iso);
  return `下次 ${String(date.getMonth() + 1)} 月 ${String(date.getDate())} 日 ${personalClock(iso)}`;
}

/** 「$0.031」；很小的金额保留三位，没有价格时为空。 */
export function personalCost(value: number | undefined): string | undefined {
  if (value === undefined) return undefined;
  return `$${value < 0.1 ? value.toFixed(3) : value.toFixed(2)}`;
}

export function personalKindText(kind: PersonalOverviewResult["kind"] | PersonalOverviewRun["kind"]): string {
  return kind === "dispatch" || kind === "task" ? "后台运行" : kind === "heartbeat" ? "例行检查" : kind === "message" ? "外部消息" : "例行任务";
}

/** 「今日」某一天要显示的内容：需要你处理的（授权只在今天显示）、失败的运行和贴出的结论。 */
export function personalDayContent(overview: PersonalOverview, day: PersonalDay, now: Date): {
  approvals: PersonalOverview["approvals"];
  failed: PersonalOverviewRun[];
  results: PersonalOverviewResult[];
  quiet: PersonalOverviewResult[];
} {
  const inDay = (iso: string): boolean => personalDayOf(iso, now) === day;
  return {
    approvals: day === "today" ? overview.approvals : [],
    failed: overview.runs.filter(run => run.status === "failed" && inDay(run.endedAt ?? run.startedAt)),
    results: overview.results.filter(result => result.status !== "skipped" && inDay(result.createdAt)),
    quiet: overview.results.filter(result => result.status === "skipped" && inDay(result.createdAt))
  };
}
