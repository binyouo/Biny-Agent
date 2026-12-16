import { redactSecrets } from "../utils/secrets.js";
import { ACTIVITY_ANALYSIS_FAILED_SUMMARY, ACTIVITY_TRIVIAL_SUMMARY } from "./analyzer.js";
import type { ActivityStore } from "./store.js";
import { buildActivitySummary } from "./summary.js";

const greetingPatterns = [
  /^(hi+|hello+|hey+|yo+|sup|hola|halo|howdy|aloha)[\s!.,~?]*$/iu,
  /^(good\s+(morning|afternoon|evening|night)|morning|afternoon|evening)[\s!.,~?]*$/iu,
  /^(你好|您好|嗨|哈喽|哈罗|早|早啊|早安|早上好|中午好|下午好|晚上好|晚安|喂|喵|在吗|在不|hi呀|hi啊)[\s!！?？。，~～]*$/iu,
  /^(おはよう|こんにちは|こんばんは|やあ|もしもし|ハロー)[\s!?。、~]*$/iu,
  /^(안녕|안녕하세요)[\s!?~]*$/iu
];
const greetingLookbackMs = 48 * 60 * 60 * 1_000;
const greetingThreadLimit = 5;
const recentFocusMs = 30 * 60_000;

export function isBareGreeting(input: string): boolean {
  const text = input.trim();
  return text.length > 0 && text.length <= 30 && greetingPatterns.some((pattern) => pattern.test(text));
}

/** 问候使用当前会话统计、应用和项目概况。活动标题、描述和主题都可能包含分支、文件和命令。 */
export function recentActivityForGreeting(store: ActivityStore, input: string, now = new Date()): string | undefined {
  if (!isBareGreeting(input)) return undefined;
  const lines: string[] = [];
  const latest = store.listOpenHttpSessions(1).find((session) => session.startedAt <= now.getTime())
    ?? store.listHttpSessions({ since: now.getTime() - greetingLookbackMs, until: now.getTime(), limit: 1 })[0];
  if (latest && latest.analysisStatus !== "not_worth") {
    if (latest.endedAt === null) {
      const minutes = Math.round((now.getTime() - latest.startedAt) / 60_000);
      lines.push(`当前桌面会话：${minutes} 分钟，${latest.eventCount} 个事件，${latest.snapshotCount} 张截图`);
    }
    const events = store.listApplicationFocus(latest.id, now.getTime() - greetingLookbackMs, now.getTime(), 32);
    const last = events[0];
    if (last) {
      const recent = events.filter(event => now.getTime() - event.at < recentFocusMs);
      const apps = recent.map(event => event.app).filter((app, index, all) => app !== all[index - 1]);
      // 按时间倒序，只有最近三次不同焦点形成 A → B → A 才能说明来回切换。
      if (apps[2] === last.app) lines.push(`刚才来回切换：${last.app}、${apps[1]}`);
      else lines.push(`${roughTime(last.at, now)}在用：${[...new Set([last.app, ...apps])].slice(0, 4).join("、")}`);
    }
  }
  const today = buildActivitySummary(store, "daily", localDateKey(now), now, 500).stats;
  const topAppMs = today.apps[0]?.durationMs ?? 0;
  // 只开过一小会儿的应用不算「用得较多」，否则会被说成用了很久。
  const topApps = today.apps.filter(({ durationMs }) => durationMs >= Math.max(5 * 60_000, topAppMs / 5)).slice(0, 3);
  if (topApps.length) lines.push(`今天用得较多的应用：${topApps.map(({ app }) => app).join("、")}`);
  const threads = recentThreads(store, now);
  if (threads.length) lines.push("近两天在忙的事（从近到远）：", ...threads);
  if (!lines.length) return undefined;
  return redactSecrets([`现在是${dayPart(now)}`, ...lines].join("\n")).slice(0, 900);
}

/** 同一项目的多段活动合成一条，避免连续几小时的同一件事占满名额。 */
function recentThreads(store: ActivityStore, now: Date): string[] {
  const threads = new Map<string, { name: string; latestAt: number; durationMs: number }>();
  for (const { analysis, startedAt, endedAt } of store.listSessionsWithAnalysis({
    sinceIso: new Date(now.getTime() - greetingLookbackMs).toISOString(),
    untilIso: now.toISOString(), analysisStatus: "analyzed", startedAtOnly: true, limit: 200
  })) {
    const title = analysis?.title?.trim();
    if (!analysis || !title || analysis.summary === ACTIVITY_TRIVIAL_SUMMARY || analysis.summary === ACTIVITY_ANALYSIS_FAILED_SUMMARY) continue;
    const name = analysis.project?.trim();
    if (!name) continue;
    const startedMs = Date.parse(startedAt);
    const endedMs = endedAt ? Math.min(Date.parse(endedAt), now.getTime()) : now.getTime();
    const thread = threads.get(name.toLowerCase()) ?? { name, latestAt: endedMs, durationMs: 0 };
    thread.durationMs += Math.max(0, endedMs - startedMs);
    threads.set(name.toLowerCase(), thread);
  }
  return [...threads.values()].slice(0, greetingThreadLimit).map(({ name, latestAt, durationMs }) =>
    `- ${name}：最近一次在${roughTime(latestAt, now)}，前后${roughDuration(durationMs)}`
  );
}

function roughTime(at: number, now: Date): string {
  if (now.getTime() - at < recentFocusMs) return "刚才";
  const date = new Date(at);
  const days = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);
  // 带上大概钟点：只说「昨天晚上」时，模型会把八点多收工说成熬夜。
  return `${["今天", "昨天", "前天"][days] ?? "前几天"}${dayPart(date)} ${date.getHours() % 12 || 12} 点多`;
}

function roughDuration(durationMs: number): string {
  const hours = Math.round(durationMs / 3_600_000);
  return hours < 1 ? "不到一小时" : `大约 ${hours} 小时`;
}

function dayPart(date: Date): string {
  const hour = date.getHours();
  return hour < 5 ? "凌晨" : hour < 9 ? "早上" : hour < 12 ? "上午" : hour < 14 ? "中午" : hour < 18 ? "下午" : hour < 23 ? "晚上" : "深夜";
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function localDateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
