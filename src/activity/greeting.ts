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

export function isBareGreeting(input: string): boolean {
  const text = input.trim();
  return text.length > 0 && text.length <= 30 && greetingPatterns.some((pattern) => pattern.test(text));
}

/**
 * 纯问候的背景：最近用的应用、在忙的项目或话题和大致时段。活动标题与描述会带分支、文件和命令，
 * 这里只取分析已给出的项目名和主题标签；要具体内容时走 `biny activity` 查询和每日笔记。
 */
export function recentActivityForGreeting(store: ActivityStore, input: string, now = new Date()): string | undefined {
  if (!isBareGreeting(input)) return undefined;
  const lines: string[] = [];
  const latest = store.listOpenHttpSessions(1).find((session) => session.startedAt <= now.getTime())
    ?? store.listHttpSessions({ since: now.getTime() - greetingLookbackMs, until: now.getTime(), limit: 1 })[0];
  if (latest) {
    const focus = store.getLatestApplicationFocus(latest.id, now.toISOString());
    const apps = [...new Set([focus?.application, ...latest.appNames].filter((app): app is string => Boolean(app?.trim())))].slice(0, 4);
    const usedAt = latest.endedAt ?? (focus ? Date.parse(focus.occurredAt) : latest.startedAt);
    if (apps.length) lines.push(`${roughTime(usedAt, now)}在用：${apps.join("、")}`);
  }
  const today = buildActivitySummary(store, "daily", localDateKey(now), now, 500).stats;
  const topAppMs = today.apps[0]?.durationMs ?? 0;
  // 只开过一小会儿的应用不算「用得较多」，否则会被说成用了很久。
  const topApps = today.apps.filter(({ durationMs }) => durationMs > 0 && durationMs >= topAppMs / 5).slice(0, 3);
  if (topApps.length) lines.push(`今天用得较多的应用：${topApps.map(({ app }) => app).join("、")}（累计${roughDuration(today.totalActiveMs)}）`);
  const threads = recentThreads(store, now);
  if (threads.length) lines.push("近两天在忙的事（从近到远）：", ...threads);
  if (!lines.length) return undefined;
  return redactSecrets([`现在是${dayPart(now)}`, ...lines].join("\n")).slice(0, 900);
}

/** 同一项目的多段活动合成一条，避免连续几小时的同一件事占满名额。 */
function recentThreads(store: ActivityStore, now: Date): string[] {
  const threads = new Map<string, { name: string; topics: string[]; latestAt: number; durationMs: number }>();
  for (const { analysis, startedAt, endedAt } of store.listSessionsWithAnalysis({
    sinceIso: new Date(now.getTime() - greetingLookbackMs).toISOString(),
    untilIso: now.toISOString(), analysisStatus: "analyzed", startedAtOnly: true, limit: 200
  })) {
    const title = analysis?.title?.trim();
    if (!analysis || !title || analysis.summary === ACTIVITY_TRIVIAL_SUMMARY || analysis.summary === ACTIVITY_ANALYSIS_FAILED_SUMMARY) continue;
    const name = analysis.project?.trim() || analysis.topics[0]?.trim() || title;
    const startedMs = Date.parse(startedAt);
    const endedMs = endedAt ? Math.min(Date.parse(endedAt), now.getTime()) : now.getTime();
    const thread = threads.get(name.toLowerCase()) ?? { name, topics: [], latestAt: endedMs, durationMs: 0 };
    thread.topics.push(...analysis.topics);
    thread.durationMs += Math.max(0, endedMs - startedMs);
    threads.set(name.toLowerCase(), thread);
  }
  return [...threads.values()].slice(0, greetingThreadLimit).map(({ name, topics, latestAt, durationMs }) => {
    const related = [...new Set(topics)].filter((topic) => topic.toLowerCase() !== name.toLowerCase()).slice(0, 3);
    return `- ${name}${related.length ? `（${related.join("、")}）` : ""}：最近一次在${roughTime(latestAt, now)}，前后${roughDuration(durationMs)}`;
  });
}

function roughTime(at: number, now: Date): string {
  if (now.getTime() - at < 30 * 60_000) return "刚才";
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
