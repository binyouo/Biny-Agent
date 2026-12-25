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
const greetingMaxChars = 900;

export function isBareGreeting(input: string): boolean {
  const text = input.trim();
  return text.length > 0 && text.length <= 30 && greetingPatterns.some((pattern) => pattern.test(text));
}

/** 给问候提供最近的活动摘要。原始事件、截图和 OCR 正文不随问候发送。 */
export function recentActivityForGreeting(store: ActivityStore, input: string, now = new Date()): string | undefined {
  if (!isBareGreeting(input)) return undefined;
  const at = now.getTime();
  const lines: string[] = [];
  const active = store.listOpenHttpSessions(1).find(session => session.startedAt <= at);
  if (active) {
    const apps = store.listSessionApplications(active.id, at, 3).join(", ") || "(unknown)";
    lines.push(`- Current session apps: ${apps} (${minutes(at - active.startedAt)} min, events: ${active.eventCount}, snapshots: ${active.snapshotCount})`);
  }

  const today = buildActivitySummary(store, "daily", localDateKey(now), now, 500).stats;
  // 日报总时长只计已结束的会话，分应用时长还包括进行中的会话。
  const liveMs = active && localDateKey(new Date(active.startedAt)) === localDateKey(now) ? at - active.startedAt : 0;
  const totalMs = today.totalActiveMs + liveMs;
  if (totalMs > 0) {
    const top = today.apps.filter(({ durationMs }) => durationMs > 0).slice(0, 3).map(({ app, durationMs }) => `${app} (${minutes(durationMs)}m)`).join(", ");
    lines.push(`- Today so far: ${minutes(totalMs)} min across ${today.sessionCount} sessions${top ? ` — top: ${top}` : ""}`);
  }

  const recent = store.listHttpSessions({ since: at - greetingLookbackMs, until: at + 1, analysisStatus: "analyzed", limit: 200 })
    .filter(session => session.analysisTitle?.trim()
      && session.analysisTitle !== ACTIVITY_TRIVIAL_SUMMARY && session.analysisTitle !== ACTIVITY_ANALYSIS_FAILED_SUMMARY)
    .slice(0, 5);
  if (!lines.length && !recent.length) return undefined;
  lines.push(recent.length ? "- Recent sessions (last 48 hours):" : "- No session summaries available. Only app names and statistics.");
  for (const session of recent) {
    const age = minutes(at - session.startedAt);
    const when = age < 1 ? "just now" : age < 60 ? `${age}m ago` : `${Math.round(age / 60)}h ago`;
    const duration = minutes(session.durationMs ?? 0);
    const title = session.analysisTitle!.replace(/\s+/gu, " ").trim();
    const description = redactSecrets(session.analysisDescription ?? "").replace(/\s+/gu, " ").trim().slice(0, 140);
    lines.push(`  - ${when}, ~${duration}m: **${title}**${description ? ` — ${description}` : ""}`);
  }
  const context = redactSecrets(["## Recent activity context", ...lines].join("\n"));
  const suffix = "\n… [truncated]";
  return context.length <= greetingMaxChars ? context : context.slice(0, greetingMaxChars - suffix.length) + suffix;
}

function minutes(ms: number): number {
  return Math.round(ms / 60_000);
}

function localDateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
