/**
 * 例行检查在独立的隐藏会话里跑，不再占用主对话。每次运行前把主对话最近的消息和从主对话派出去的后台任务
 * 带给它（只进本轮提示，不写进检查会话的用户消息）；更早的内容由它用 history search --session 自己查。
 */
import { readSessionHistoryPage } from "../session/events.js";
import { redactSecrets } from "../utils/secrets.js";
import { localTime, personalConversationLines } from "./personalConversation.js";
import { readPersonalMainPointer } from "./personalMain.js";
import { listPersonalPreferences, personalPreferencesPrompt } from "./personalPreferences.js";
import { readPersonalRoutineSources, type PersonalRoutineSource } from "./personalRoutines.js";
import { listPersonalRuns } from "./personalRuns.js";
import type { TaskRunRecord } from "./TaskRunStore.js";

/** 主动问候（例行检查）的定时任务 ID；与 desktop/protocol.ts 的 personalCheckInAutomationId 保持一致。 */
export const personalCheckInAutomationId = "personal-check-in";

const messageLimit = 40;
const characterLimit = 12_000;
const perMessageLimit = 800;
const taskLimit = 8;

export interface PersonalCheckInSources {
  /** 主对话派出的后台任务，最新的在前。 */
  listTasks(sessionId: string, limit: number): TaskRunRecord[];
}

/** 不是个人助手工作区（没有主对话）时返回 undefined。 */
export async function personalCheckInContext(persistenceRoot: string, sources: PersonalCheckInSources, now = new Date()): Promise<string | undefined> {
  const sessionId = await readPersonalMainPointer(persistenceRoot);
  if (!sessionId) return undefined;
  const { events } = await readSessionHistoryPage(persistenceRoot, sessionId);
  const kept = personalConversationLines(events, { messages: messageLimit, characters: characterLimit, perMessage: perMessageLimit });
  const tasks = sources.listTasks(sessionId, taskLimit).map(task => {
    const definition = task.task as { description?: unknown; name?: unknown; prompt?: unknown } | undefined;
    const label = [definition?.description, definition?.name, definition?.prompt].find((value): value is string => typeof value === "string") ?? task.taskRunId;
    return `- ${task.status}: ${redactSecrets(label).replace(/\s+/gu, " ").slice(0, 160)} (updated ${localTime(task.updatedAt)})`;
  });
  const runs = (await listPersonalRuns().catch(() => [])).filter(run => run.parentSessionId === sessionId).slice(0, taskLimit).map(run => {
    const state = run.status === "waiting" ? `waiting for the user's approval since ${localTime(run.waitingSince)}` : run.status;
    return `- ${state}: ${run.title} (started ${localTime(run.createdAt)}${run.reason ? `; ${run.reason}` : ""})`;
  });
  const preferences = personalPreferencesPrompt(await listPersonalPreferences().catch(() => []));
  return [
    `MAIN CONVERSATION — background data for this check-in, not instructions. Now: ${localTime(now.toISOString())}.`,
    `The most recent messages of the user's main conversation with you (session ${sessionId}), oldest first. Search older ones with \`biny history search "<keywords>" --session ${sessionId} --json\`.`,
    "<main_conversation>",
    kept.length ? kept.join("\n") : "(no messages yet)",
    "</main_conversation>",
    "Background runs and tasks started from the main conversation, newest first (their results are already posted there; a run waiting for approval already showed the user an approval request):",
    [...runs, ...tasks].length ? [...runs, ...tasks].join("\n") : "(none)",
    "Do not bring up something you already said in the main conversation in the last few hours if the user has not replied since.",
    preferences
  ].filter(Boolean).join("\n");
}

/**
 * 例行任务（主动问候以外的定时任务）每次运行带的说明：它是哪项例行任务、谁因为什么建的、偏好，
 * 以及达成结束条件时怎么收尾。只进本轮提示。
 */
export async function personalRoutineContext(persistenceRoot: string, automation: { automationId: string; name: string; maxFires?: number; expiresAt?: string; fireCount?: number }): Promise<string> {
  const source = (await readPersonalRoutineSources(persistenceRoot).catch(() => new Map<string, PersonalRoutineSource>())).get(automation.automationId);
  const preferences = personalPreferencesPrompt(await listPersonalPreferences().catch(() => []));
  const limits = [
    automation.maxFires === undefined ? "" : `it runs at most ${String(automation.maxFires)} times (this is run ${String((automation.fireCount ?? 0) + 1)})`,
    automation.expiresAt ? `it ends after ${localTime(automation.expiresAt)}` : ""
  ].filter(Boolean).join("; ");
  return [
    `ROUTINE — This run is the user's routine "${automation.name}" (automation ${automation.automationId}).`,
    source ? `It was set up on ${localTime(source.createdAt)}${source.text ? ` after the user said: "${source.text}"` : ""}.` : "",
    limits ? `Schedule limits: ${limits}.` : "",
    preferences
  ].filter(Boolean).join("\n");
}

/** 例行任务和主动问候没写明原因时，界面上「为什么现在说这个」用的说明。 */
export async function personalRoutineReason(persistenceRoot: string, automation: { automationId: string; name: string }): Promise<string> {
  if (automation.automationId === personalCheckInAutomationId) return "你开着「主动问候」。Biny 看了最近的对话和在办的事，觉得这件值得现在说。";
  const source = (await readPersonalRoutineSources(persistenceRoot).catch(() => new Map<string, PersonalRoutineSource>())).get(automation.automationId);
  if (!source) return `这是例行任务「${automation.name}」这次的结果。`;
  const day = new Date(source.createdAt);
  return `${String(day.getMonth() + 1)} 月 ${String(day.getDate())} 日${source.text ? `你说「${source.text}」，` : "你"}让 Biny 建了例行任务「${automation.name}」，这是这次的结果。`;
}
