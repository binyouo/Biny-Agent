import { realpath } from "node:fs/promises";
import { mapConcurrent } from "../utils/concurrency.js";
import { validateDateReferenceRange, type DateReferenceRange } from "./dateReference.js";
import { readSessionEvents } from "./events.js";
import { activeSessionEventsForPath } from "./messageTree.js";
import { listProjectHistoryFiles, sessionIdFromFile } from "./store.js";
import { TemporalMemoryIndex, type TemporalFactHit } from "./temporalMemory.js";

export interface DateConversationHit { projectId: string; sessionId: string; messageId: string; time: string; quote: string }
export interface DateScheduledHit { automationId: string; name: string; dueAt: string; status: string; fired: boolean }
export interface DateRunHit { id: string; occurredAt: string; status: string; kind: "task" | "automation" }
export interface DateReferenceDetail {
  range: DateReferenceRange;
  conversations: DateConversationHit[];
  facts: TemporalFactHit[];
  scheduled: DateScheduledHit[];
  runs: DateRunHit[];
  coverage: { conversations: string; facts: string; scheduled: string; runs: string };
  hasMore: { conversations: boolean; facts: boolean; scheduled: boolean; runs: boolean };
}

function rows(value: unknown, key?: string): Record<string, unknown>[] {
  const source = key && typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : value;
  return Array.isArray(source) ? source.filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null) : [];
}

function createInstantDayFormatter(timeZone: string): (value: string) => string | undefined {
  let formatter: Intl.DateTimeFormat | undefined;
  return (value) => {
    if (Number.isNaN(Date.parse(value))) return undefined;
    formatter ??= new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    const parts = formatter.formatToParts(new Date(value));
    const part = (type: string): string => parts.find((item) => item.type === type)?.value ?? "";
    return `${part("year")}-${part("month")}-${part("day")}`;
  };
}

export class DateReferenceDetailService {
  private readonly index: TemporalMemoryIndex;
  constructor(private readonly root: string) { this.index = new TemporalMemoryIndex(root); }
  close(): void { this.index.close(); }

  async query(range: DateReferenceRange, projects: Array<{ id: string; path: string }>, runtime: {
    automations?: unknown; pendingFires?: unknown; tasks?: unknown
  } = {}, signal?: AbortSignal): Promise<DateReferenceDetail> {
    validateDateReferenceRange(range);
    signal?.throwIfAborted();
    const owners = new Map<string, string>();
    for (const project of projects) {
      for (const file of await listProjectHistoryFiles(project.path, this.root, signal)) {
        signal?.throwIfAborted();
        if (!owners.has(file)) owners.set(file, project.id);
      }
    }
    // 与全局枚举保持相同顺序，时间和会话 ID 都相同时仍以来源路径打破平局。
    const files = [...owners.keys()].sort((left, right) => left.localeCompare(right));
    const resolvedPaths = await mapConcurrent(files, 8, async file => {
      signal?.throwIfAborted();
      return await realpath(file);
    });
    const sourcePaths = files.filter((file, index) => file === resolvedPaths[index]);
    const factPage = await this.index.queryCurrentFacts({ startDate: range.startDate, endDate: range.endDate, limit: 50, sourcePaths }, signal);
    const instantDay = createInstantDayFormatter(range.timeZone);
    const hitsByFile = await mapConcurrent(sourcePaths, 4, async file => {
      const projectId = owners.get(file)!;
      const sessionId = sessionIdFromFile(file);
      signal?.throwIfAborted();
      const messages = new Map<string, { hit: DateConversationHit; day: string; canonical: boolean }>();
      const events = await readSessionEvents(file);
      signal?.throwIfAborted();
      for (const event of activeSessionEventsForPath(events)) {
        if (event.type !== "user_message" && event.type !== "assistant_message" && event.type !== "agent_message") continue;
        if (("auditOnly" in event && event.auditOnly === true) || typeof event.messageId !== "string" || !event.messageId.trim() || typeof event.time !== "string") continue;
        const content = event.type === "agent_message"
          ? event.message.role === "assistant" ? event.message.content.filter((part) => part.type === "text").map((part) => part.text).join("\n") : undefined
          : event.content;
        if (!content?.trim()) continue;
        const day = instantDay(event.time);
        if (!day) continue;
        const previous = messages.get(event.messageId);
        const canonical = event.type === "agent_message";
        if (!previous || (!previous.canonical && canonical)) messages.set(event.messageId, {
          hit: { projectId, sessionId, messageId: event.messageId, time: event.time, quote: content.slice(0, 300) }, day, canonical
        });
      }
      const hits: DateConversationHit[] = [];
      for (const { hit, day } of messages.values()) {
        if (day >= range.startDate && day < range.endDate) hits.push(hit);
      }
      return hits;
    });
    const orderedConversations = hitsByFile.flat().map((hit) => ({ hit, instant: Date.parse(hit.time) }))
      .sort((left, right) => left.instant - right.instant || left.hit.sessionId.localeCompare(right.hit.sessionId));
    const scheduled: DateScheduledHit[] = [];
    for (const automation of rows(runtime.automations)) {
      if (automation.triggerType !== "once" || typeof automation.automationId !== "string" || typeof automation.name !== "string") continue;
      const schedule = automation.schedule;
      if (typeof schedule !== "object" || schedule === null || typeof (schedule as Record<string, unknown>).at !== "string") continue;
      const dueAt = (schedule as { at: string }).at;
      const day = instantDay(dueAt);
      if (day && day >= range.startDate && day < range.endDate) scheduled.push({ automationId: automation.automationId,
        name: automation.name, dueAt, status: typeof automation.status === "string" ? automation.status : "unknown",
        fired: typeof automation.fireCount === "number" && automation.fireCount > 0 });
    }
    const runs: DateRunHit[] = [];
    for (const task of rows(runtime.tasks, "tasks")) {
      if (typeof task.taskRunId !== "string" || typeof task.createdAt !== "string") continue;
      const day = instantDay(task.createdAt);
      if (day && day >= range.startDate && day < range.endDate) runs.push({ id: task.taskRunId, occurredAt: task.createdAt,
        status: typeof task.status === "string" ? task.status : "unknown", kind: "task" });
    }
    for (const fire of rows(runtime.pendingFires)) {
      if (typeof fire.fireId !== "string" || typeof fire.scheduledAt !== "string") continue;
      const day = instantDay(fire.scheduledAt);
      if (day && day >= range.startDate && day < range.endDate) runs.push({ id: fire.fireId, occurredAt: fire.scheduledAt,
        status: typeof fire.status === "string" ? fire.status : "unknown", kind: "automation" });
    }
    const orderedScheduled = scheduled.map((hit) => ({ hit, instant: Date.parse(hit.dueAt) }))
      .sort((left, right) => left.instant - right.instant);
    const orderedRuns = runs.map((hit) => ({ hit, instant: Date.parse(hit.occurredAt) }))
      .sort((left, right) => left.instant - right.instant);
    return { range, conversations: orderedConversations.slice(0, 100).map(({ hit }) => hit), facts: factPage.facts,
      scheduled: orderedScheduled.slice(0, 100).map(({ hit }) => hit), runs: orderedRuns.slice(0, 100).map(({ hit }) => hit),
      coverage: { conversations: "有时间戳的本机 Session 用户及助手消息",
        facts: "仅显式索引的原始用户文本与原文引文", scheduled: "Host 当前一次性定时任务快照", runs: "Host 当前任务及自动化触发记录" },
      hasMore: { conversations: orderedConversations.length > 100, facts: factPage.hasMore,
        scheduled: scheduled.length > 100, runs: runs.length > 100 } };
  }
}
