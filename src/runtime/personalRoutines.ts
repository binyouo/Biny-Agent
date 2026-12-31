/**
 * 例行任务的来源：哪天、在哪条对话里、因为哪句话建的。「例行任务」详情里显示「12 月 7 日你在主对话里让 Biny 建的」。
 *
 * 定时任务表没有这一列，库结构也不做增量迁移，所以来源单独记在个人助手的全局状态目录里，一项定时任务一个文件，
 * 以数据根加任务 ID 为键。只在个人助手的工作区里记；任务删除后来源文件留着无害，读取时按现存任务过滤，
 * 超过上限时清掉最旧的。
 */
import { createHash } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { readSessionEvents } from "../session/events.js";
import { publicUserMessage } from "../session/publicMessage.js";
import { sessionFilePath } from "../session/store.js";
import { redactSecrets } from "../utils/secrets.js";
import { BackgroundRecords } from "./backgroundTask.js";
import { personalStateDir } from "./personalMain.js";

export interface PersonalRoutineSource {
  persistenceRoot: string;
  automationId: string;
  createdAt: string;
  sessionId?: string;
  /** 建它时用户说的那句话，截短并脱敏。 */
  text?: string;
}

const sourceSchema = z.object({
  persistenceRoot: z.string().min(1),
  automationId: z.string().min(1).max(200),
  createdAt: z.string(),
  sessionId: z.string().max(200).optional(),
  text: z.string().max(400).optional()
}).strict();
const sourceLimit = 500;
const textLimit = 200;
const sources = new BackgroundRecords<PersonalRoutineSource>({
  directory: () => path.join(personalStateDir(), "routines"), schema: sourceSchema, time: ({ createdAt }) => createdAt,
  id: ({ persistenceRoot, automationId }) => createHash("sha256").update(`${path.resolve(persistenceRoot)}\n${automationId}`).digest("hex").slice(0, 40)
});

/** 建好一项定时任务后记下来源；text 缺省时取那条会话里用户最近说的一句。 */
export async function recordPersonalRoutineSource(input: { persistenceRoot: string; automationId: string; sessionId?: string; text?: string }, now = new Date()): Promise<PersonalRoutineSource> {
  const text = input.text ?? (input.sessionId ? (await latestPersonalUserMessage(input.persistenceRoot, input.sessionId))?.text : undefined);
  const source: PersonalRoutineSource = {
    persistenceRoot: path.resolve(input.persistenceRoot), automationId: input.automationId, createdAt: now.toISOString(), sessionId: input.sessionId,
    text: text ? clip(redactSecrets(text).replace(/\s+/gu, " ").trim()) || undefined : undefined
  };
  await sources.write(source);
  await sources.prune(sourceLimit);
  return source;
}

/** 某个数据根里各项定时任务的来源，按任务 ID 索引。 */
export async function readPersonalRoutineSources(persistenceRoot: string): Promise<Map<string, PersonalRoutineSource>> {
  const root = path.resolve(persistenceRoot);
  return new Map((await sources.list()).filter(source => source.persistenceRoot === root).map(source => [source.automationId, source]));
}

/** 那条会话里用户最近亲自说的一句（截短并脱敏）；读不到会话时返回 undefined，不影响调用方继续。 */
export async function latestPersonalUserMessage(persistenceRoot: string, sessionId: string, limit = textLimit): Promise<{ messageId?: string; text: string } | undefined> {
  try {
    const events = await readSessionEvents(sessionFilePath(persistenceRoot, sessionId));
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index]!;
      if (event.type !== "user_message" || event.auditOnly || event.metadata?.source === "auto" || event.metadata?.source === "subagent") continue;
      const text = clip(redactSecrets(publicUserMessage(event.content)).replace(/\s+/gu, " ").trim(), limit);
      if (text) return { messageId: event.messageId, text };
    }
  } catch {
    // 读不到会话只是少了来源那句话。
  }
  return undefined;
}

function clip(text: string, limit = textLimit): string {
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}
