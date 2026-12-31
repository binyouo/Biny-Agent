import { confirmedLoadedSkill, scopeHistoricalLoadedSkills } from "./loadedSkills.js";
import { appendCommandOutput } from "./commandOutput.js";
import type { ToolOptimization } from "../../../session/toolOptimization.js";
import { toolDisplayName } from "../../../tools/presentation.js";
import type { ToolInputDisplay, ToolUpdate } from "../../../tools/types.js";
import type { CommittedFileChange } from "../../../tools/file/fileChange.js";
import { parseFileChange } from "../../../tools/file/fileChange.js";
import type { AgentPermissionEventRequest, AgentRunModel, AgentHostEvent } from "../../../runtime/agentEvents.js";
import type { PermissionAction } from "../../../permission/PermissionManager.js";
import { redactSecrets } from "../../../utils/redaction.js";
import { isHeartbeatQuietOutput } from "../../../agent/context/quietReply.js";
import { resolvedCapabilitySelectionSchema, type AgentCapabilitySelection } from "../../../agent/capabilitySelection.js";
import { activeSessionMessageIds, activeSessionEventsForPath, sessionMessageMetadataForIds } from "../../../session/messageTree.js";
import type { SessionEvent } from "../../../session/recorder.js";
import type { ModelRequestMetrics } from "../../../agent/core/types.js";
import type { SessionUsage } from "../../../session/metadata.js";
import type { AttachmentReference } from "../../../attachments/store.js";
import { publicAssistantMessage, publicUserMessage } from "../../../session/publicMessage.js";
import { isPartialReply } from "../../../session/partialReply.js";
import { isUndeliveredMessageNotice, savedQueuedMessages, type SavedQueuedMessage } from "../../../session/queuedMessages.js";

export type TimelineRunStatus =
  | "idle"
  | "running"
  | "waiting_permission"
  | "completed"
  | "blocked"
  | "incomplete"
  | "cancelled"
  | "aborted"
  | "failed";
export type TimelineToolStatus = "waiting" | "running" | "success" | "failed" | "denied" | "aborted" | "cancelled" | "skipped" | "unknown";

export interface TimelinePermission {
  requestId: string;
  request: AgentPermissionEventRequest;
  resolved: boolean;
  approved?: boolean;
  action?: PermissionAction;
  message?: string;
}

export interface TimelineCommand {
  command: string;
  cwd?: string;
  stdout: string;
  stderr: string;
  stdoutTruncated?: boolean;
  stderrTruncated?: boolean;
  exitCode?: number;
}

export interface TimelineTool {
  parentToolCallId?: string;
  optimization?: ToolOptimization;
  modelResult?: unknown;
  children?: TimelineTool[];
  id: string;
  runId?: string;
  tool: string;
  args: unknown;
  result?: unknown;
  status: TimelineToolStatus;
  description?: string;
  display?: ToolInputDisplay;
  updates: ToolUpdate[];
  durationMs?: number;
  error?: string;
  diff?: string;
  path?: string;
  command?: TimelineCommand;
  permission?: TimelinePermission;
  timestamp?: string;
  executionStatus?: "cancelled" | "succeeded" | "failed" | "unknown";
  recovered?: boolean;
  operationId?: string;
  evidence?: string;
  fileChange?: CommittedFileChange;
}

export interface TimelineReasoningStep {
  kind: "reasoning";
  id: string;
  content: string;
  status?: string;
  startedAt?: string;
  durationMs?: number;
  completed?: boolean;
  notice?: "compaction";
  compaction?: { count?: number; savedTokens?: number };
}

export interface TimelineAssistantStep {
  kind: "assistant";
  id: string;
  content: string;
  completed?: boolean;
  summary?: boolean;
}

export interface TimelineToolStep {
  kind: "tool";
  id: string;
  tool: TimelineTool;
}

export interface TimelineUserStep {
  kind: "user";
  id: string;
  messageId: string;
  content: string;
  attachments?: AttachmentReference[];
  delivery: "steer" | "queue";
}

export type TimelineStep = TimelineReasoningStep | TimelineAssistantStep | TimelineToolStep | TimelineUserStep;

export const executionToolLabel = toolDisplayName;

export interface TimelineModelRequest extends ModelRequestMetrics {
  output?: { messageId?: string; toolCalls: Array<{ id: string; name: string }>; textPreview: string };
}

/** 后台结论贴回主对话时带的来源：哪次后台运行或例行任务，以及它回应的是你哪句话。 */
export interface TimelineNotice {
  kind: "task" | "routine" | "heartbeat" | "message";
  title: string;
  /** 例行任务或后台运行的编号，点来源时据此打开它。 */
  sourceId?: string;
  replyTo?: { messageId: string; text: string };
  /** 为什么现在说这个、属于哪一类、可以直接点的回应；见 runtime/personalNote.ts。 */
  why?: string;
  topic?: string;
  replies?: string[];
}

export interface TimelineTurn {
  /** 这一轮是后台贴回来的结论，不是对某条消息的回复。 */
  notice?: TimelineNotice;
  pendingSteering?: { messageId: string; content: string }[];
  /** 和这条用户消息合并发送的排队消息。 */
  queuedMessageIds?: string[];
  userSteering?: boolean;
  savedMessages?: SavedQueuedMessage[];
  userAttachments?: AttachmentReference[];
  recoveryOnly?: boolean;
  modelRequests?: TimelineModelRequest[];
  preparationStage?: import("../../../agent/context/types.js").PreparationStage;
  /** 请求失败后正在等待的下一次尝试。 */
  modelRetry?: { attempt: number; maxAttempts: number };
  id: string;
  user: string;
  /** 本轮由定时任务或主动问候触发，user 是内部触发提示词，界面不当作用户消息展示。 */
  automated?: boolean;
  userMessageIndex?: number;
  userMessageId?: string;
  assistant: string;
  assistantMessageId?: string;
  versionSlotId?: string;
  versionIndex?: number;
  versionCount?: number;
  retryOfMessageId?: string;
  reasoning: string;
  reasoningStatus?: string;
  reasoningDurationMs?: number;
  reasoningStartedAt?: string;
  skills: string[];
  capabilitySelection?: AgentCapabilitySelection;
  memoryInjectedCount?: number;
  memoryInjectedSummaries?: string[];
  memoryRecallDegraded?: string;
  status: TimelineRunStatus;
  model?: AgentRunModel;
  tools: TimelineTool[];
  steps: TimelineStep[];
  error?: string;
  durationMs?: number;
  usage?: SessionUsage;
  timestamp?: string;
  resumable?: boolean;
  firstTokenAt?: string;
  startedAt?: string;
  ttftMs?: number;
  decodeMs?: number;
  decodeTokens?: number;
  finishReason?: string;
}

export interface TimelineChangedFile {
  path: string;
  operation: "write" | "edit";
  status: "writing" | "completed";
}

type LiveTextDelta = Extract<AgentHostEvent, { type: "reasoning.delta" | "assistant.delta" }>;
const liveTextChunkCharacters = 16 * 1024;

export function mergeLiveTimelineEvent(previous: AgentHostEvent | undefined, next: AgentHostEvent): LiveTextDelta | Extract<AgentHostEvent, { type: "tool.input" }> | undefined {
  if (next.type === "tool.input" && previous?.type === "tool.input" && previous.sessionId === next.sessionId
    && previous.runId === next.runId && previous.toolCallId === next.toolCallId && previous.tool === next.tool) return { ...next, timestamp: previous.timestamp };
  if ((next.type !== "reasoning.delta" && next.type !== "assistant.delta")
    || previous?.type !== next.type
    || previous.sessionId !== next.sessionId
    || previous.runId !== next.runId
    || previous.content.length + next.content.length > liveTextChunkCharacters) return undefined;
  return { ...next, content: previous.content + next.content, timestamp: previous.timestamp };
}

export function appendLiveTimelineEvents(current: AgentHostEvent[], events: AgentHostEvent[]): AgentHostEvent[] {
  if (!events.length) return current;
  const result = [...current];
  for (const event of events) {
    const merged = mergeLiveTimelineEvent(result.at(-1), event);
    if (merged) result[result.length - 1] = merged;
    else result.push(event);
  }
  return result;
}

export function liveTimelineEvents(events: AgentHostEvent[]): AgentHostEvent[] {
  return appendLiveTimelineEvents([], events);
}

/**
 * 实时事件太多时收短：合并较早的正文增量，去掉已结束工具的过程输出；仍然太多就丢掉最早的步骤，它们已经落盘。
 * 最近的事件保持原对象，读取会话时靠它判断哪些事件已经包含在内。
 */
export function compactLiveTimelineEvents(events: AgentHostEvent[]): AgentHostEvent[] {
  const recent = Math.max(0, events.length - 1_000);
  const started = new Set(events.flatMap((event) => event.type === "tool.started" ? [event.toolCallId] : []));
  const finished = new Set(events.flatMap((event) => event.type === "tool.completed" || event.type === "tool.failed" ? [event.toolCallId] : []));
  const merged = liveTimelineEvents(events.slice(0, recent).filter((event) => {
    if (event.type === "tool.input") return !started.has(event.toolCallId);
    return !(event.type === "tool.progress" && (event.update.kind === "stdout" || event.update.kind === "stderr") && finished.has(event.toolCallId));
  }));
  const dropped = Math.max(0, merged.length - 2_000);
  const start = merged.slice(0, dropped).filter((event) => event.type === "run.started" || event.type === "message.user" && !event.delivery);
  return [...start, ...merged.slice(dropped), ...events.slice(recent)];
}

function appendLiveReasoning(existing: string, next: string): string {
  return next ? existing + next : existing;
}

function isVisibleTimelineTurn(turn: TimelineTurn): boolean {
  // 自动触发且回复「无事可报」的轮次仍留在会话与模型上下文里，只是不打扰用户。
  if (turn.automated && isHeartbeatQuietOutput(turn.assistant)) return false;
  return Boolean(turn.user || turn.assistant || turn.steps.length || turn.tools.length || turn.error || turn.savedMessages?.length || turn.pendingSteering?.length);
}

function checkpointTimelineStep(checkpoint: Extract<SessionEvent, { type: "context_checkpoint" }>): TimelineReasoningStep {
  return {
    kind: "reasoning",
    id: `checkpoint:${checkpoint.createdAt}`,
    content: checkpoint.summary,
    completed: true,
    notice: "compaction",
    compaction: {
      count: checkpoint.coveredMessageCount,
      savedTokens: checkpoint.tokensAfter === undefined ? undefined : Math.max(0, checkpoint.tokensBefore - checkpoint.tokensAfter)
    }
  };
}

function manualCheckpointTurn(checkpoint: Extract<SessionEvent, { type: "context_checkpoint" }>): TimelineTurn {
  const turn = emptyTurn(`checkpoint:${checkpoint.createdAt}`, checkpoint.time ?? checkpoint.createdAt);
  turn.status = "completed";
  turn.steps.push(checkpointTimelineStep(checkpoint));
  return turn;
}

function isSubagentNotice(event: SessionEvent): boolean {
  return event.type === "user_message"
    && Boolean(event.messageId?.startsWith("worker:") || event.messageId?.startsWith("task-result:"))
    && event.metadata?.source === "subagent";
}

export function buildSessionTimeline(events: SessionEvent[], liveEvents: AgentHostEvent[]): TimelineTurn[] {
  events = traceOutputEvents(events);
  const { history, fold } = splitTimeline(events, liveEvents);
  const liveTurns = fold.snapshot().map(attachLiveRequestMetrics(events));
  return appendSavedMessageRecovery(mergeLiveRetryTurns(history, liveTurns, activeSessionMessageIds(events)), savedQueuedMessages(events), liveTurns)
    .map((turn) => publicTimelineTurn(turn))
    .filter(isVisibleTimelineTurn);
}

function appendSavedMessageRecovery(turns: TimelineTurn[], saved: SavedQueuedMessage[], liveTurns: TimelineTurn[]): TimelineTurn[] {
  if (!saved.length) return turns;
  const activeRuns = new Map(liveTurns.filter((turn) => turn.status === "running" || turn.status === "waiting_permission" || turn.status === "idle").map((turn) => [turn.id, turn]));
  const pendingByRun = new Map<string, SavedQueuedMessage[]>();
  const byTarget = new Map<string, SavedQueuedMessage[]>();
  const detached: SavedQueuedMessage[] = [];
  const users = new Set(turns.flatMap((turn) => turn.userMessageId ? [turn.userMessageId] : []));
  for (const message of saved) {
    const run = message.runId ? activeRuns.get(message.runId) : undefined;
    if (liveTurns.some(turn => turn.userMessageId === message.messageId || turn.queuedMessageIds?.includes(message.messageId) || turn.steps.some(step => step.kind === "user" && step.messageId === message.messageId))) continue;
    if (run) {
      if (message.delivery === "steer" && !run.pendingSteering?.some(item => item.messageId === message.messageId)) {
        const pending = pendingByRun.get(run.id) ?? [];
        pending.push(message); pendingByRun.set(run.id, pending);
      }
      continue;
    }
    if (message.targetMessageId && users.has(message.targetMessageId)) {
      const messages = byTarget.get(message.targetMessageId) ?? [];
      messages.push(message);
      byTarget.set(message.targetMessageId, messages);
    } else detached.push(message);
  }
  const result = turns.map((turn) => {
    const runId = turn.retryOfMessageId ? liveTurns.findLast(item => item.retryOfMessageId === turn.retryOfMessageId)?.id : turn.id;
    const pending = runId ? pendingByRun.get(runId) : undefined;
    if (pending?.length) return { ...turn, pendingSteering: [...(turn.pendingSteering ?? []), ...pending] };
    const savedMessages = turn.userMessageId === undefined ? undefined : byTarget.get(turn.userMessageId);
    return savedMessages ? { ...turn, savedMessages } : turn;
  });
  if (detached.length) result.push({ ...emptyTurn("saved-message-recovery"), recoveryOnly: true, savedMessages: detached });
  return result;
}

const asideStepId = (messageId: string): string => `aside:${messageId}`;

function asideStep(messageId: string, content: string): TimelineAssistantStep {
  return { kind: "assistant", id: asideStepId(messageId), content, completed: true };
}

/** 插进本轮的消息如果忙时先回过一句，那句随消息保存，显示在它下面。 */
function savedAside(event: Extract<SessionEvent, { type: "user_message" }>): TimelineAssistantStep[] {
  const reply = event.metadata?.aside;
  return event.messageId && typeof reply === "string" && reply.trim() ? [asideStep(event.messageId, reply)] : [];
}

function publicTimelineStep(step: TimelineStep): TimelineStep {
  if (step.kind !== "assistant") return step;
  const content = publicAssistantMessage(step.content).trimEnd();
  return content === step.content ? step : { ...step, content };
}

function publicTimelineTurn(turn: TimelineTurn, steps = turn.steps.map(publicTimelineStep)): TimelineTurn {
  const assistant = publicAssistantMessage(turn.assistant).trimEnd();
  let changed = assistant !== turn.assistant || steps.some((step, index) => step !== turn.steps[index]);
  const visibleSteps = turn.status === "completed" && assistant
    ? steps.filter((step) => !(step.kind === "assistant" && step.summary && step.content.trim() === assistant.trim()))
    : steps;
  changed ||= visibleSteps.length !== steps.length;
  return changed ? { ...turn, assistant, steps: visibleSteps } : turn;
}

function hasVersionMetadata(events: SessionEvent[]): boolean {
  return events.some((event) => (
    event.type === "agent_message"
    && event.message.role === "assistant"
    && event.slotId !== undefined
  ) || (
    event.type === "assistant_message"
    && (event.messageId !== undefined || event.slotId !== undefined || event.replyToMessageId !== undefined)
  ));
}

/** 已结束的回合来自磁盘，进行中的回合来自实时事件。 */
function splitTimeline(events: SessionEvent[], liveEvents: AgentHostEvent[]): { history: TimelineTurn[]; fold: LiveTimelineFold } {
  const recorded = events.filter((event) => !isUndeliveredMessageNotice(event));
  const resumed = resumeSavedRun(recorded, liveEvents);
  const prefix = resumed ? recorded.slice(0, resumed.start) : historicalPrefix(recorded, liveEvents);
  const history = hasVersionMetadata(prefix) ? buildVersionedHistoricalTurns(prefix) : buildHistoricalTurns(prefix);
  const users = prefix.filter(isTurnMessage).length;
  if (resumed?.turn.userMessageIndex !== undefined) resumed.turn.userMessageIndex += users;
  const fold = createLiveTimelineFold(users + (resumed?.users ?? 0), resumed?.turn);
  for (const event of resumed?.live ?? liveEvents) fold.apply(event);
  return { history, fold };
}

function isTurnMessage(event: SessionEvent): boolean {
  return event.type === "user_message" && !event.auditOnly && !isSubagentNotice(event);
}

/**
 * 实时事件可能缺了回合的前半段：应用在执行中途重新打开，或回合太长、较早的事件已经丢弃。
 * 缺的部分从磁盘补上，之后的实时事件接在同一轮后面。
 */
function resumeSavedRun(events: SessionEvent[], liveEvents: AgentHostEvent[]): { start: number; users: number; turn: TimelineTurn; live: AgentHostEvent[] } | undefined {
  const runId = liveEvents.find(isConversationLiveEvent)?.runId;
  const start = runId === undefined ? -1 : events.findIndex((event) => event.runtime?.runId === runId);
  if (runId === undefined || start < 0) return undefined;
  const end = events.findIndex((event, index) => index > start && event.runtime?.runId !== undefined && event.runtime.runId !== runId);
  const saved = events.slice(start, end < 0 ? undefined : end);
  const received = new Set<string>();
  let begun = false;
  for (const event of liveEvents) {
    if (event.runId !== runId) continue;
    if ("toolCallId" in event) received.add(event.toolCallId);
    else if (event.type === "message.user" && !event.delivery) begun = true;
  }
  const complete = (begun || !saved.some(isTurnMessage))
    && saved.every((event) => event.type !== "tool_call" || event.auditOnly || event.toolCallId === undefined || received.has(event.toolCallId));
  if (complete) return undefined;

  const [first, ...inserted] = scopeHistoricalLoadedSkills(saved, createHistoricalTimelineFold(saved, runId).append(saved));
  if (!first) return undefined;
  const turn: TimelineTurn = {
    ...first, id: runId, startedAt: saved[0]?.time, assistantMessageId: undefined, usage: undefined, durationMs: undefined,
    status: saved.some((event) => event.type === "turn_status") ? (inserted.at(-1) ?? first).status : "running"
  };
  // 执行中途插入的消息留在同一轮里，与实时画面一致。
  for (const part of inserted) {
    if (part.userMessageId !== undefined) turn.steps.push({
      kind: "user", id: `${runId}:user:${part.userMessageId}`, messageId: part.userMessageId, content: part.user, attachments: part.userAttachments,
      delivery: part.userSteering ? "steer" : "queue"
    });
    turn.steps.push(...part.steps);
    turn.tools.push(...part.tools);
    turn.skills = [...new Set([...turn.skills, ...part.skills])];
  }
  const finished = new Set(saved.flatMap((event) => event.type === "tool_result" ? [event.toolCallId] : []));
  const messages = new Set(saved.flatMap((event) => event.type === "user_message" && !event.auditOnly ? [event.messageId] : []));
  // 一步的正文和思考在它发起工具时一起落盘，此前的增量都已包含在内。
  const writtenAt = saved.findLast((event) => event.type === "tool_call" || event.type === "assistant_message")?.time;
  const live = liveEvents.filter((event) => {
    if (event.runId !== runId) return true;
    if ("toolCallId" in event) return !finished.has(event.toolCallId);
    if (event.type === "message.user" || event.type === "steering.accepted" || event.type === "message.aside") return !messages.has(event.messageId);
    return writtenAt === undefined || event.timestamp > writtenAt || !savedWithStep.has(event.type);
  });
  return { start, users: saved.filter(isTurnMessage).length, turn, live };
}

const savedWithStep: ReadonlySet<AgentHostEvent["type"]> = new Set([
  "assistant.delta", "assistant.completed", "reasoning.started", "reasoning.delta", "reasoning.completed", "context.retrying"
]);

function historicalPrefix(events: SessionEvent[], liveEvents: AgentHostEvent[]): SessionEvent[] {
  const firstLiveUser = liveEvents.find((event): event is Extract<AgentHostEvent, { type: "message.user" }> => event.type === "message.user");
  if (firstLiveUser) {
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index];
      if (event?.type === "user_message" && !event.auditOnly && event.messageId === firstLiveUser.messageId) return events.slice(0, index);
    }
    const liveTimestamp = Date.parse(firstLiveUser.timestamp);
    if (!Number.isNaN(liveTimestamp)) {
      let matchingIndex = -1;
      for (let index = 0; index < events.length; index += 1) {
        const event = events[index];
        if (event?.type !== "user_message" || publicUserMessage(event.content) !== publicUserMessage(firstLiveUser.content)) continue;
        const eventTimestamp = event.time ? Date.parse(event.time) : Number.NaN;
        if (!Number.isNaN(eventTimestamp) && eventTimestamp >= liveTimestamp) matchingIndex = index;
      }
      if (matchingIndex >= 0) return events.slice(0, matchingIndex);
    }
  }
  const liveRunIds = new Set(liveEvents.filter(isConversationLiveEvent).map((event) => event.runId));
  if (liveRunIds.size === 0) return events;
  const firstLiveRunEvent = events.findIndex((event) => {
    const runId = event.runtime?.runId;
    return runId !== undefined && liveRunIds.has(runId);
  });
  return firstLiveRunEvent < 0 ? events : events.slice(0, firstLiveRunEvent);
}

function isConversationLiveEvent(event: AgentHostEvent): boolean {
  return event.type !== "skill_extraction.updated" && event.type !== "recipe.ready" && event.type !== "memory.extraction_failing";
}

function buildHistoricalTurns(events: SessionEvent[]): TimelineTurn[] {
  return scopeHistoricalLoadedSkills(events, createHistoricalTimelineFold(events).append(events));
}

function createHistoricalToolLookup(): (turn: TimelineTurn, id: string) => TimelineTool | undefined {
  const indexes = new WeakMap<TimelineTurn, { count: number; firstById: Map<string, TimelineTool> }>();
  return (turn, id) => {
    let index = indexes.get(turn);
    if (!index) {
      index = { count: 0, firstById: new Map() };
      indexes.set(turn, index);
    }
    while (index.count < turn.tools.length) {
      const tool = turn.tools[index.count++]!;
      if (!index.firstById.has(tool.id)) index.firstById.set(tool.id, tool);
    }
    return index.firstById.get(id);
  };
}

function applyHistoricalToolResult(turn: TimelineTurn, event: Extract<SessionEvent, { type: "tool_result" }>): void {
  // 同名调用可能交错返回。先匹配明确的编号，只有找不到对应调用时才兼容旧记录。
  const tool = turn.tools.findLast((candidate) => candidate.id === event.toolCallId)
    ?? turn.tools.findLast((candidate) => candidate.tool === event.tool && candidate.result === undefined);
  if (!tool) return;
  applyToolResult(tool, event.result);
  tool.durationMs = elapsedMs(tool.timestamp, event.time);
  tool.optimization = event.optimization;
  tool.modelResult = event.modelResult;
  tool.status = timelineToolStatus(event.result, event.executionStatus);
  tool.error = resultError(event.result);
  tool.executionStatus = event.executionStatus;
  tool.recovered = event.recovered;
  tool.operationId = event.operationId;
  tool.evidence = event.evidence;
  appendLoadedSkill(turn, tool);
}

function createHistoricalTimelineFold(initialEvents: SessionEvent[], idPrefix = "history"): { append(events: SessionEvent[]): TimelineTurn[] } {
  const appendAssistant = createHistoricalAssistantAppender();
  const appendModelRequest = createHistoricalModelRequestAppender();
  const findExecutionTool = createHistoricalToolLookup();
  const metadataById = historicalUserMetadata(initialEvents, initialEvents);
  const turns: TimelineTurn[] = [];
  let current: TimelineTurn | undefined;
  let anonymousIndex = 0;
  let userMessageIndex = 0;
  const ensureTurn = (timestamp?: string): TimelineTurn => {
    if (current) return current;
    anonymousIndex += 1;
    current = emptyTurn(`${idPrefix}-${String(anonymousIndex)}`, timestamp);
    turns.push(current);
    return current;
  };

  let priorEventAt: string | undefined;

  return {
    append(events) {
      for (const event of events) {
        const reasoningStartedAt = priorEventAt;
        priorEventAt = event.time ?? priorEventAt;
        if (event.type === "tool_result" && event.auditOnly && event.recovered && resultString(event.result, "status") !== "skipped") continue;
        if (event.type === "user_message") {
          if (event.auditOnly || isSubagentNotice(event)) continue;
          priorEventAt = undefined;
          anonymousIndex += 1;
          current = emptyTurn(`${idPrefix}-${String(anonymousIndex)}`, event.time);
          current.user = publicUserMessage(event.content);
          current.userAttachments = event.type === "user_message" ? event.attachments : undefined;
          current.userMessageIndex = userMessageIndex;
          current.userMessageId = event.messageId;
          current.userSteering = event.metadata?.queuedDelivery === "steer";
          current.automated = event.metadata?.source === "auto" || undefined;
          current.capabilitySelection = selectedCapabilities(metadataById, event.messageId);
          current.skills = loadedSkillNames(metadataById, event.messageId);
          current.steps.push(...savedAside(event));
          userMessageIndex += 1;
          turns.push(current);
          continue;
        }
        if (event.type === "assistant_message") {
          if (event.auditOnly) continue;
          const notice = timelineNotice(event.metadata);
          if (notice) {
            // 后台结论自成一轮：没有用户消息，不能并进上一轮的回复里。
            anonymousIndex += 1;
            current = emptyTurn(`${idPrefix}-${String(anonymousIndex)}`, event.time);
            current.automated = true;
            current.notice = notice;
            turns.push(current);
          }
          const turn = ensureTurn(event.time);
          turn.assistant = event.content || turn.assistant;
          const memoryCount = event.metadata?.memoryInjectedCount;
          if (typeof memoryCount === "number" && Number.isInteger(memoryCount) && memoryCount >= 0) turn.memoryInjectedCount = memoryCount;
          const memorySummaries = injectedMemorySummaries(event.metadata?.memoryInjectedSummaries);
          if (memorySummaries) turn.memoryInjectedSummaries = memorySummaries;
          const memoryRecallDegraded = event.metadata?.memoryRecallDegraded;
          if (typeof memoryRecallDegraded === "string" && memoryRecallDegraded.trim()) turn.memoryRecallDegraded = memoryRecallDegraded.trim();
          appendHistoricalReasoning(turn, event.reasoningContent, reasoningStartedAt, event.time);
          appendAssistant(turn, event.content);
          turn.durationMs = elapsedMs(turn.timestamp, event.time) ?? turn.durationMs;
          turn.timestamp = event.time ?? turn.timestamp;
          turn.status = "completed";
          turn.usage = event.usage;
          turn.assistantMessageId = event.messageId ?? turn.assistantMessageId;
          turn.versionSlotId = event.slotId ?? turn.versionSlotId;
          if (event.usage) {
            turn.model = {
              alias: event.usage.modelAlias,
              provider: event.usage.provider,
              label: modelLabel(event.usage.provider, event.usage.model),
              reasoning: ""
            };
          }
          continue;
        }
        if (event.type === "turn_status") {
          const turn = ensureTurn(event.time);
          turn.status = event.status;
          turn.timestamp = event.time ?? turn.timestamp;
          turn.resumable = event.resumable;
          turn.finishReason = event.finishReason ?? event.stopReason;
          turn.error = event.status === "completed"
            ? undefined
            : historicalTurnStatusSummary(event);
          for (const tool of turn.tools) {
            if (tool.status !== "running" && tool.status !== "waiting") continue;
            tool.status = event.status === "failed" ? "failed" : event.status === "cancelled" ? "cancelled" : "unknown";
          }
          continue;
        }
        if (event.type === "tool_call") {
          if (event.auditOnly && !event.parentToolCallId && !event.toolCallId?.includes(":nested:")) continue;
          const turn = ensureTurn(event.time);
          const toolName = event.tool;
          const projection = historicalToolProjection(toolName, event.args);
          appendHistoricalReasoning(turn, event.reasoningContent, reasoningStartedAt, event.time);
          appendAssistant(turn, event.assistantContent, true);
          const tool: TimelineTool = {
            id: event.toolCallId ?? `history-tool-${String(turn.tools.length)}`,
            runId: event.runtime?.runId,
            parentToolCallId: event.parentToolCallId,
            tool: toolName,
            args: event.args,
            status: "running",
            display: projection.display,
            path: projection.path,
            updates: [],
            timestamp: event.time
          };
          turn.tools.push(tool);
          turn.steps.push({ kind: "tool", id: tool.id, tool });
          continue;
        }
        if (event.type === "tool_result") {
          applyHistoricalToolResult(ensureTurn(event.time), event);
          continue;
        }
        if (event.type === "agent_message") continue;
        if (event.type === "tool_execution") {
          const tool = findExecutionTool(ensureTurn(event.time), event.toolCallId);
          if (tool && event.change) applyCommittedChange(tool, event.change, event.operationId);
          continue;
        }
        if (event.type === "context_checkpoint") {
          if (event.reason === "manual") {
            turns.push(manualCheckpointTurn(event));
            current = undefined;
          } else {
            ensureTurn(event.time).steps.push(checkpointTimelineStep(event));
          }
          continue;
        }
        if (event.type === "model_request") { appendModelRequest(ensureTurn(event.time), event.metrics); continue; }
        if (event.type === "message_version_selected") continue;
        if (event.type === "message_metadata") continue;
        if (event.type === "turn_interrupted") continue;
        const turn = ensureTurn(event.time);
        turn.error = event.message;
        turn.durationMs = elapsedMs(turn.timestamp, event.time) ?? turn.durationMs;
        turn.timestamp = event.time ?? turn.timestamp;
        const aborted = /abort|中止|interrupted/i.test(event.message);
        turn.status = aborted ? "aborted" : "failed";
        if (aborted) {
          for (const tool of turn.tools) {
            if (tool.status === "running" || tool.status === "failed") tool.status = "unknown";
          }
        }
      }
      return turns;
    }
  };
}

interface HistoricalVersionRecord {
  messageId: string;
  slotId: string;
  eventIndex: number;
}

function buildVersionedHistoricalTurns(events: SessionEvent[]): TimelineTurn[] {
  const appendAssistant = createHistoricalAssistantAppender();
  const appendModelRequest = createHistoricalModelRequestAppender();
  const findExecutionTool = createHistoricalToolLookup();
  const activeEvents = activeSessionEventsForPath(events);
  const metadataById = historicalUserMetadata(events, activeEvents);
  const turns: TimelineTurn[] = [];
  const turnsByUserId = new Map<string, TimelineTurn>();
  const turnsByRunId = new Map<string, TimelineTurn>();
  const runToUserId = new Map<string, string>();
  const versionsBySlot = new Map<string, HistoricalVersionRecord[]>();
  const partialSteps = new Map<TimelineTurn, TimelineStep[]>();
  const userIndexes = new Map<string, number>();
  let rawUserIndex = 0;
  for (const event of events) {
    if (event.type !== "user_message" || event.auditOnly || isSubagentNotice(event)) continue;
    if (event.messageId) userIndexes.set(event.messageId, rawUserIndex);
    rawUserIndex += 1;
  }
  for (const [eventIndex, event] of events.entries()) {
    if (event.type !== "assistant_message" || !event.messageId || !event.slotId) continue;
    const records = versionsBySlot.get(event.slotId) ?? [];
    records.push({ messageId: event.messageId, slotId: event.slotId, eventIndex });
    versionsBySlot.set(event.slotId, records);
  }
  for (const records of versionsBySlot.values()) records.sort((left, right) => left.eventIndex - right.eventIndex);
  for (const event of events) {
    if (event.runtime?.runId === undefined) continue;
    if (event.type === "user_message" && !event.auditOnly && !isSubagentNotice(event) && event.messageId) runToUserId.set(event.runtime.runId, event.messageId);
    if (event.type === "assistant_message" && event.replyToMessageId) runToUserId.set(event.runtime.runId, event.replyToMessageId);
    if (event.type === "agent_message" && event.replyToMessageId) runToUserId.set(event.runtime.runId, event.replyToMessageId);
  }

  let current: TimelineTurn | undefined;
  let anonymousIndex = 0;
  let activeUserIndex = 0;
  const ensureTurn = (timestamp?: string): TimelineTurn => {
    if (current) return current;
    anonymousIndex += 1;
    current = emptyTurn(`history-${String(anonymousIndex)}`, timestamp);
    turns.push(current);
    return current;
  };
  const turnForEvent = (event: SessionEvent, timestamp?: string): TimelineTurn => {
    const runId = event.runtime?.runId ?? (event.type === "model_request" ? event.metrics.requestContext?.runId : undefined);
    const runTurn = runId === undefined ? undefined : turnsByRunId.get(runId);
    if (runTurn) return runTurn;
    const runUserId = runId === undefined ? undefined : runToUserId.get(runId);
    const mappedRunTurn = runUserId === undefined ? undefined : turnsByUserId.get(runUserId);
    if (mappedRunTurn) {
      turnsByRunId.set(runId!, mappedRunTurn);
      return mappedRunTurn;
    }
    if (event.type === "assistant_message" && event.replyToMessageId) {
      const replyTurn = turnsByUserId.get(event.replyToMessageId);
      if (replyTurn) {
        if (runId) turnsByRunId.set(runId, replyTurn);
        return replyTurn;
      }
    }
    return ensureTurn(timestamp);
  };

  let priorEventAt: string | undefined;

  for (const event of activeEvents) {
    const reasoningStartedAt = priorEventAt;
    priorEventAt = event.time ?? priorEventAt;
    if (event.type === "tool_result" && event.auditOnly && event.recovered && resultString(event.result, "status") !== "skipped") continue;
    if (event.type === "user_message") {
      if (event.auditOnly || isSubagentNotice(event)) continue;
      priorEventAt = undefined;
      anonymousIndex += 1;
      current = emptyTurn(`history-${String(anonymousIndex)}`, event.time);
      current.user = publicUserMessage(event.content);
      current.userAttachments = event.type === "user_message" ? event.attachments : undefined;
      current.userMessageIndex = event.messageId === undefined ? activeUserIndex : userIndexes.get(event.messageId) ?? activeUserIndex;
      current.userMessageId = event.messageId;
      current.userSteering = event.metadata?.queuedDelivery === "steer";
      current.automated = event.metadata?.source === "auto" || undefined;
      current.capabilitySelection = selectedCapabilities(metadataById, event.messageId);
      current.skills = loadedSkillNames(metadataById, event.messageId);
      current.steps.push(...savedAside(event));
      activeUserIndex += 1;
      turns.push(current);
      if (event.messageId) turnsByUserId.set(event.messageId, current);
      if (event.runtime?.runId) turnsByRunId.set(event.runtime.runId, current);
      continue;
    }
    if (event.type === "assistant_message") {
      if (event.auditOnly) continue;
      if (!event.content && !event.reasoningContent) continue;
      const notice = timelineNotice(event.metadata);
      if (notice) {
        // 后台结论自成一轮：没有用户消息，不能并进上一轮的回复里。
        anonymousIndex += 1;
        current = emptyTurn(`history-${String(anonymousIndex)}`, event.time);
        current.automated = true;
        current.notice = notice;
        turns.push(current);
        if (event.runtime?.runId) turnsByRunId.set(event.runtime.runId, current);
      }
      const turn = turnForEvent(event, event.time);
      if (event.retryOfMessageId !== undefined) {
        // 重新生成已经给出新回答，上次没写完的内容不再显示。
        const abandoned = partialSteps.get(turn);
        if (abandoned) turn.steps = turn.steps.filter((step) => !abandoned.includes(step));
        partialSteps.delete(turn);
      }
      turn.assistant = event.content || turn.assistant;
      const memoryCount = event.metadata?.memoryInjectedCount;
      if (typeof memoryCount === "number" && Number.isInteger(memoryCount) && memoryCount >= 0) turn.memoryInjectedCount = memoryCount;
      const memorySummaries = injectedMemorySummaries(event.metadata?.memoryInjectedSummaries);
      if (memorySummaries) turn.memoryInjectedSummaries = memorySummaries;
      const memoryRecallDegraded = event.metadata?.memoryRecallDegraded;
      if (typeof memoryRecallDegraded === "string" && memoryRecallDegraded.trim()) turn.memoryRecallDegraded = memoryRecallDegraded.trim();
      appendHistoricalReasoning(turn, event.reasoningContent, reasoningStartedAt, event.time);
      if (isPartialReply(event)) {
        // 不参与正文去重，否则之后内容相同的完整回答会被当成重复而不显示。
        if (event.content.trim()) {
          const partials = partialSteps.get(turn) ?? [];
          const step: TimelineStep = { kind: "assistant", id: `${turn.id}:partial:${String(partials.length)}`, content: event.content };
          turn.steps.push(step);
          partialSteps.set(turn, [...partials, step]);
        }
      } else appendAssistant(turn, event.content);
      turn.durationMs = elapsedMs(turn.timestamp, event.time) ?? turn.durationMs;
      turn.timestamp = event.time ?? turn.timestamp;
      turn.status = "completed";
      turn.usage = event.usage;
      turn.assistantMessageId = event.messageId ?? turn.assistantMessageId;
      turn.versionSlotId = event.slotId ?? turn.versionSlotId;
      if (event.usage) {
        turn.model = {
          alias: event.usage.modelAlias,
          provider: event.usage.provider,
          label: modelLabel(event.usage.provider, event.usage.model),
          reasoning: ""
        };
      }
      continue;
    }
    if (event.type === "turn_status") {
      const turn = turnForEvent(event, event.time);
      turn.status = event.status;
      turn.timestamp = event.time ?? turn.timestamp;
      turn.resumable = event.resumable;
      turn.finishReason = event.finishReason ?? event.stopReason;
      turn.error = event.status === "completed" ? undefined : historicalTurnStatusSummary(event);
      for (const tool of turn.tools) {
        if (tool.status !== "running" && tool.status !== "waiting") continue;
        tool.status = event.status === "failed" ? "failed" : event.status === "cancelled" ? "cancelled" : "unknown";
      }
      continue;
    }
    if (event.type === "tool_call") {
      if (event.auditOnly && !event.parentToolCallId && !event.toolCallId?.includes(":nested:")) continue;
      const turn = turnForEvent(event, event.time);
      const toolName = event.tool;
      const projection = historicalToolProjection(toolName, event.args);
      appendHistoricalReasoning(turn, event.reasoningContent, reasoningStartedAt, event.time);
      appendAssistant(turn, event.assistantContent, true);
      const tool: TimelineTool = {
        id: event.toolCallId ?? `history-tool-${String(turn.tools.length)}`,
        runId: event.runtime?.runId,
        parentToolCallId: event.parentToolCallId,
        tool: toolName,
        args: event.args,
        status: "running",
        display: projection.display,
        path: projection.path,
        updates: [],
        timestamp: event.time
      };
      turn.tools.push(tool);
      turn.steps.push({ kind: "tool", id: tool.id, tool });
      continue;
    }
    if (event.type === "tool_result") {
      applyHistoricalToolResult(turnForEvent(event, event.time), event);
      continue;
    }
    if (event.type === "tool_execution") {
      const tool = findExecutionTool(turnForEvent(event, event.time), event.toolCallId);
      if (tool && event.change) applyCommittedChange(tool, event.change, event.operationId);
      continue;
    }
    if (event.type === "model_request") { appendModelRequest(turnForEvent(event, event.time), event.metrics); continue; }
    if (event.type === "context_checkpoint") {
      if (event.reason === "manual") {
        turns.push(manualCheckpointTurn(event));
        current = undefined;
      } else {
        turnForEvent(event, event.time).steps.push(checkpointTimelineStep(event));
      }
      continue;
    }
    if (event.type === "agent_message" || event.type === "message_version_selected" || event.type === "message_metadata" || event.type === "turn_interrupted") continue;
    const turn = turnForEvent(event, event.time);
    turn.error = event.message;
    turn.durationMs = elapsedMs(turn.timestamp, event.time) ?? turn.durationMs;
    turn.timestamp = event.time ?? turn.timestamp;
    const aborted = /abort|中止|interrupted/i.test(event.message);
    turn.status = aborted ? "aborted" : "failed";
    if (aborted) {
      for (const tool of turn.tools) {
        if (tool.status === "running" || tool.status === "failed") tool.status = "unknown";
      }
    }
  }

  for (const turn of turns) {
    if (!turn.assistantMessageId) continue;
    const slotId = turn.versionSlotId;
    const records = slotId === undefined ? undefined : versionsBySlot.get(slotId);
    if (!records?.length) continue;
    const index = records.findIndex((record) => record.messageId === turn.assistantMessageId);
    if (index < 0) continue;
    turn.versionSlotId = slotId;
    turn.versionIndex = index;
    turn.versionCount = records.length;
  }
  return scopeHistoricalLoadedSkills(events, turns);
}

interface LiveTimelineFold {
  apply(event: AgentHostEvent): void;
  snapshot(): TimelineTurn[];
}

/** resumed 是已从磁盘读出前半段的回合，它的事件继续加在后面。 */
function createLiveTimelineFold(initialUserMessageIndex: number, resumed?: TimelineTurn): LiveTimelineFold {
  const turns = new Map<string, TimelineTurn>();
  const order: string[] = [];
  const toolMaps = new Map<string, Map<string, TimelineTool>>();
  const stepCounts = new Map<string, { reasoning: number; assistant: number }>();
  const addTurn = (turn: TimelineTurn): TimelineTurn => {
    turns.set(turn.id, turn);
    toolMaps.set(turn.id, new Map(turn.tools.map((tool) => [tool.id, tool])));
    stepCounts.set(turn.id, { reasoning: 0, assistant: 0 });
    order.push(turn.id);
    return turn;
  };
  if (resumed) addTurn(resumed);
  const activeReasoning = new Map<string, TimelineReasoningStep>();
  const activeAssistant = new Map<string, TimelineAssistantStep>();
  let userMessageIndex = initialUserMessageIndex;
  const dirtyTurns = new Set<string>();
  const dirtyTools = new Set<string>();
  const dirtySteps = new Set<TimelineStep>();
  const publishedTurns = new Map<string, TimelineTurn>();
  const publishedTools = new Map<string, TimelineTool>();
  const publishedSteps = new WeakMap<TimelineStep, TimelineStep>();
  const turnFor = (event: AgentHostEvent): TimelineTurn => {
    return turns.get(event.runId) ?? addTurn(emptyTurn(event.runId, event.timestamp));
  };
  const toolFor = (event: AgentHostEvent & { toolCallId: string }, toolName = "tool"): TimelineTool => {
    const turn = turnFor(event);
    const tools = toolMaps.get(event.runId);
    if (!tools) throw new Error("Timeline tool map is missing.");
    finishAssistantBeforeTool(turn, event.runId);
    const current = tools.get(event.toolCallId);
    if (current) {
      dirtyTools.add(current.id);
      return current;
    }
    const tool: TimelineTool = {
      id: event.toolCallId,
      runId: event.runId,
      tool: toolName,
      args: {},
      status: "waiting",
      updates: [],
      timestamp: event.timestamp
    };
    tools.set(event.toolCallId, tool);
    turn.tools.push(tool);
    turn.steps.push({ kind: "tool", id: tool.id, tool });
    dirtyTools.add(tool.id);
    return tool;
  };

  const finishReasoning = (runId: string, timestamp: string): void => {
    const step = activeReasoning.get(runId);
    const turn = turns.get(runId);
    if (!step || !turn) return;
    dirtySteps.add(step);
    step.completed = true;
    step.durationMs = elapsedMs(step.startedAt, timestamp);
    turn.reasoningDurationMs = addReasoningDuration(turn.reasoningDurationMs, turn.reasoningStartedAt, timestamp);
    turn.reasoningStartedAt = undefined;
    activeReasoning.delete(runId);
  };

  const noteFirstToken = (turn: TimelineTurn, timestamp: string): void => {
    if (!turn.firstTokenAt) turn.firstTokenAt = timestamp;
  };

  const settleMetrics = (turn: TimelineTurn): void => {
    const start = Date.parse(turn.startedAt ?? turn.timestamp ?? "");
    const firstToken = turn.firstTokenAt ? Date.parse(turn.firstTokenAt) : Number.NaN;
    if (!Number.isNaN(start) && !Number.isNaN(firstToken) && firstToken >= start) {
      turn.ttftMs = firstToken - start;
    }
    if (turn.durationMs !== undefined && turn.ttftMs !== undefined && turn.durationMs > turn.ttftMs) {
      turn.decodeMs = turn.durationMs - turn.ttftMs;
    }
    turn.decodeTokens = turn.usage?.outputTokens;
  };

  const startReasoning = (event: Extract<AgentHostEvent, { type: "reasoning.started" }>): TimelineReasoningStep => {
    finishReasoning(event.runId, event.timestamp);
    const turn = turnFor(event);
    const status = event.phase === "initial" ? "正在分析任务" : "正在继续处理";
    const step: TimelineReasoningStep = {
      kind: "reasoning",
      id: `${event.runId}:reasoning:${String(stepCounts.get(turn.id)!.reasoning++)}`,
      content: "",
      status,
      startedAt: event.timestamp
    };
    turn.steps.push(step);
    activeReasoning.set(event.runId, step);
    turn.reasoningStatus = status;
    turn.reasoningStartedAt = event.timestamp;
    return step;
  };

  const reasoningStepFor = (event: Extract<AgentHostEvent, { type: "reasoning.delta" }>): TimelineReasoningStep => {
    const existing = activeReasoning.get(event.runId);
    if (existing) return existing;
    return startReasoning({ ...event, type: "reasoning.started", phase: "continuing" });
  };

  const appendAssistant = (turn: TimelineTurn, content: string): void => {
    if (!content) return;
    const active = activeAssistant.get(turn.id);
    if (active) {
      dirtySteps.add(active);
      active.content += content;
      return;
    }
    const step: TimelineAssistantStep = {
      kind: "assistant",
      id: `${turn.id}:assistant:${String(stepCounts.get(turn.id)!.assistant++)}`,
      content
    };
    turn.steps.push(step);
    activeAssistant.set(turn.id, step);
  };

  const finishAssistantBeforeTool = (turn: TimelineTurn, runId: string): void => {
    const step = activeAssistant.get(runId);
    if (!step) return;
    dirtySteps.add(step);
    const content = redactSecrets(publicAssistantMessage(step.content)).trimEnd();
    const index = turn.steps.indexOf(step);
    if (!content) {
      if (index >= 0) {
        turn.steps.splice(index, 1);
        stepCounts.get(turn.id)!.assistant--;
      }
    } else {
      step.content = content;
      step.summary = true;
      step.completed = true;
    }
    activeAssistant.delete(runId);
  };

  /** 忙时先回过的消息成了单独的一轮，原来夹在上一轮里的那份去掉。 */
  const dropAsides = (messageId: string): void => {
    for (const turn of turns.values()) {
      if (!turn.steps.some(step => step.id === asideStepId(messageId))) continue;
      turn.steps = turn.steps.filter(step => step.id !== asideStepId(messageId) && !(step.kind === "user" && step.messageId === messageId));
      dirtyTurns.add(turn.id);
    }
  };

  const apply = (event: AgentHostEvent): void => {
    if (!isConversationLiveEvent(event)) return;
    const turn = turnFor(event);
    dirtyTurns.add(turn.id);
    if (event.type === "run.started" || event.type === "run.completed" || event.type === "run.failed"
      || event.type === "run.cancelled" || event.type === "run.aborted" || event.type === "assistant.delta"
      || event.type === "reasoning.started" || event.type === "tool.started") turn.preparationStage = undefined;
    if (event.type === "steering.accepted") {
      if ((turn.status === "running" || turn.status === "waiting_permission" || turn.status === "idle") && !turn.steps.some(step => step.kind === "user" && step.messageId === event.messageId) && turn.userMessageId !== event.messageId && !turn.pendingSteering?.some(item => item.messageId === event.messageId)) {
        turn.pendingSteering = [...(turn.pendingSteering ?? []), { messageId: event.messageId, content: event.content }];
      }
    } else if (event.type === "message.aside") {
      // 正在写的那段话接着写在它原来的位置：从中间截断的话，这一段写完时会重复，或在断开处丢掉空格。
      turn.steps.push({ kind: "user", id: `${event.runId}:user:${event.messageId}`, messageId: event.messageId, content: publicUserMessage(event.content), delivery: "queue" },
        asideStep(event.messageId, event.reply));
    } else if (event.type === "message.user") {
      if (turn.pendingSteering?.length) turn.pendingSteering = turn.pendingSteering.filter(item => item.messageId !== event.messageId);
      const content = publicUserMessage(event.content);
      if (!event.delivery) dropAsides(event.messageId);
      if (event.delivery && turn.steps.some(step => step.kind === "user" && step.messageId === event.messageId)) {
        // 忙时已经先回过、当时就显示了的消息，插进本轮时不再显示一遍；之后的回复另起一段。
        finishReasoning(event.runId, event.timestamp);
        activeAssistant.delete(event.runId);
      } else if (event.delivery && (turn.user || turn.userMessageId || turn.retryOfMessageId)) {
        finishReasoning(event.runId, event.timestamp);
        activeAssistant.delete(event.runId);
        turn.steps.push({
          kind: "user",
          id: `${event.runId}:user:${event.messageId}`,
          messageId: event.messageId,
          content,
          attachments: event.attachments,
          delivery: event.delivery
        });
      } else {
        turn.user = content;
        turn.userAttachments = event.attachments;
        turn.userMessageIndex = userMessageIndex;
        turn.userMessageId = event.messageId;
        turn.queuedMessageIds = "queuedMessageIds" in event ? event.queuedMessageIds : undefined;
        turn.userSteering = event.delivery === "steer";
        turn.automated = ("source" in event && event.source === "auto") || undefined;
      }
      userMessageIndex += 1;
      turn.status = "running";
    } else if (event.type === "run.started") {
      turn.status = "running";
      turn.model = event.model;
      turn.startedAt = event.timestamp;
      turn.retryOfMessageId = event.retryOfMessageId;
      if (event.retryOfMessageId !== undefined) turn.assistantMessageId = event.messageId;
    } else if (event.type === "preparation.updated") {
      turn.preparationStage = event.stage === "ready" ? undefined : event.stage;
      turn.modelRetry = event.retry;
    } else if (event.type === "context.updated") {
      turn.memoryInjectedCount = event.context.memoryInjectedCount;
      turn.memoryInjectedSummaries = event.context.memoryInjectedSummaries.length ? [...event.context.memoryInjectedSummaries] : undefined;
      turn.memoryRecallDegraded = event.context.memoryRecallDegraded;
      if (event.context.capabilitySelection) turn.capabilitySelection = event.context.capabilitySelection;
      if (event.context.loadedSkills !== undefined) turn.skills = [...new Set([...turn.skills, ...loadedSkillNamesFromValue(event.context.loadedSkills)])];
    } else if (event.type === "context.retrying") {
      stepCounts.get(turn.id)!.reasoning++;
      turn.steps.push({
        kind: "reasoning",
        id: `${event.runId}:${event.reason === "image_rejected" ? "image" : "context"}-retry:${String(event.attempt)}`,
        content: "",
        status: event.reason === "image_rejected" ? "当前模型不接受图片，正在去掉图片重试" : `已压缩 ${String(event.compactedMessages)} 条消息，正在恢复请求`,
        completed: true,
        notice: "compaction"
      });
    } else if (event.type === "assistant.delta") {
      finishReasoning(event.runId, event.timestamp);
      noteFirstToken(turn, event.timestamp);
      appendAssistant(turn, event.content);
    } else if (event.type === "assistant.completed") {
      finishReasoning(event.runId, event.timestamp);
      const active = activeAssistant.get(event.runId);
      if (active) {
        dirtySteps.add(active);
        if (event.content) active.content = event.content;
        active.completed = true;
        activeAssistant.delete(event.runId);
      } else if (event.content && latestAssistantContent(turn) !== event.content) {
        appendAssistant(turn, event.content);
        const completed = activeAssistant.get(event.runId);
        if (completed) completed.completed = true;
        activeAssistant.delete(event.runId);
      }
      turn.timestamp = event.timestamp;
    } else if (event.type === "reasoning.started") {
      startReasoning(event);
    } else if (event.type === "reasoning.delta") {
      const step = reasoningStepFor(event);
      dirtySteps.add(step);
      noteFirstToken(turn, event.timestamp);
      step.content = appendLiveReasoning(step.content, event.content);
      turn.reasoning = appendLiveReasoning(turn.reasoning, event.content);
    } else if (event.type === "reasoning.completed") {
      turn.reasoningStatus = "分析完成";
      const step = activeReasoning.get(event.runId);
      if (step) {
        step.status = "分析完成";
        finishReasoning(event.runId, event.timestamp);
      }
    } else if (event.type === "tool.input") {
      const tool = toolFor(event, event.tool);
      tool.args = event.args;
      noteFirstToken(turn, event.timestamp);
    } else if (event.type === "tool.started") {
      finishReasoning(event.runId, event.timestamp);
      const tool = toolFor(event, event.tool);
      tool.tool = event.tool;
      tool.args = event.args;
      tool.parentToolCallId = event.parentToolCallId;
      tool.status = "running";
      tool.description = event.description;
      tool.display = event.display;
      if (event.display?.kind === "file_io") tool.path = event.display.path;
      if (event.display?.kind === "command") {
        tool.command = { command: event.display.command, cwd: event.display.cwd, stdout: "", stderr: "" };
      }
      turn.reasoningStatus = toolStatus(event.tool, event.display);
    } else if (event.type === "tool.progress") {
      const tool = toolFor(event, event.tool);
      tool.updates.push(event.update);
      if (tool.command && event.update.text) {
        if (event.update.kind === "stdout" || event.update.kind === "stderr") appendCommandOutput(tool.command, event.update.kind, event.update.text);
      }
    } else if (event.type === "tool.change_committed") {
      applyCommittedChange(toolFor(event, event.tool), event.change, event.operationId);
    } else if (event.type === "tool.completed") {
      const tool = toolFor(event, event.tool);
      applyToolResult(tool, event.result);
      tool.optimization = event.optimization;
      tool.modelResult = event.modelResult;
      tool.status = timelineToolStatus(event.result, event.executionStatus);
      tool.error = resultError(event.result);
      tool.executionStatus = event.executionStatus;
      tool.recovered = event.recovered;
      tool.operationId = event.operationId;
      tool.evidence = event.evidence;
      tool.durationMs = event.durationMs;
      appendLoadedSkill(turn, tool);
    } else if (event.type === "tool.failed") {
      const tool = toolFor(event, event.tool);
      if (event.result !== undefined) applyToolResult(tool, event.result);
      tool.optimization = event.optimization;
      tool.modelResult = event.modelResult;
      tool.status = timelineToolStatus(event.result ?? { error: event.error }, event.executionStatus === "unknown" ? "unknown" : event.executionStatus === "cancelled" ? "cancelled" : "failed");
      tool.executionStatus = event.executionStatus;
      tool.recovered = event.recovered;
      tool.operationId = event.operationId;
      tool.evidence = event.evidence;
      tool.error = event.error;
      tool.durationMs = event.durationMs;
    } else if (event.type === "permission.requested") {
      const tool = toolFor(event, event.request.tool);
      tool.status = "running";
      tool.permission = { requestId: event.requestId, request: event.request, resolved: false };
      turn.status = "waiting_permission";
    } else if (event.type === "permission.resolved") {
      const tool = toolFor(event, event.tool);
      tool.permission = {
        requestId: event.requestId,
        request: tool.permission?.request ?? permissionFallback(event.toolCallId, event.tool),
        resolved: true,
        approved: event.approved,
        action: event.action,
        message: event.message
      };
      if (!event.approved) tool.status = "denied";
      turn.status = "running";
    } else if (event.type === "run.completed") {
      turn.status = "completed";
      turn.resumable = undefined;
      turn.timestamp = event.timestamp;
      turn.durationMs = event.durationMs;
      finishReasoning(event.runId, event.timestamp);
      turn.usage = event.usage;
      turn.finishReason = event.finishReason ?? event.stopReason;
      settleMetrics(turn);
    } else if (event.type === "run.blocked") {
      turn.status = "blocked";
      turn.resumable = event.resumable;
      turn.timestamp = event.timestamp;
      turn.error = event.requiredAction
        ? `${event.summary}\nRequired action: ${event.requiredAction}`
        : event.summary;
      turn.durationMs = event.durationMs;
      finishReasoning(event.runId, event.timestamp);
      turn.usage = event.usage;
      turn.finishReason = event.finishReason ?? event.stopReason;
      for (const tool of turn.tools) {
        if (tool.status !== "running" && tool.status !== "waiting") continue;
        tool.status = "unknown";
        dirtyTools.add(tool.id);
      }
    } else if (event.type === "run.incomplete") {
      turn.status = "incomplete";
      turn.resumable = event.resumable;
      turn.timestamp = event.timestamp;
      turn.error = event.reason;
      turn.durationMs = event.durationMs;
      finishReasoning(event.runId, event.timestamp);
      turn.usage = event.usage;
      settleMetrics(turn);
      for (const tool of turn.tools) {
        if (tool.status !== "running" && tool.status !== "waiting") continue;
        tool.status = "unknown";
        dirtyTools.add(tool.id);
      }
    } else if (event.type === "run.cancelled") {
      turn.status = "cancelled";
      turn.resumable = undefined;
      turn.timestamp = event.timestamp;
      turn.error = event.reason;
      turn.durationMs = event.durationMs;
      finishReasoning(event.runId, event.timestamp);
      turn.usage = event.usage;
      settleMetrics(turn);
      for (const tool of turn.tools) {
        if (tool.status !== "running" && tool.status !== "waiting") continue;
        tool.status = "unknown";
        dirtyTools.add(tool.id);
      }
    } else if (event.type === "run.aborted") {
      turn.status = "aborted";
      turn.resumable = undefined;
      turn.timestamp = event.timestamp;
      turn.error = event.reason;
      turn.durationMs = event.durationMs;
      finishReasoning(event.runId, event.timestamp);
      for (const tool of turn.tools) {
        if (tool.status !== "running" && tool.status !== "waiting") continue;
        tool.status = "unknown";
        dirtyTools.add(tool.id);
      }
    } else if (event.type === "run.failed") {
      turn.status = "failed";
      turn.resumable = undefined;
      turn.timestamp = event.timestamp;
      turn.error = event.error;
      turn.durationMs = event.durationMs;
      finishReasoning(event.runId, event.timestamp);
      settleMetrics(turn);
      for (const tool of turn.tools) {
        if (tool.status !== "running" && tool.status !== "waiting") continue;
        tool.status = "failed";
        dirtyTools.add(tool.id);
      }
    }
  };

  const snapshot = (): TimelineTurn[] => {
    const result: TimelineTurn[] = [];
    for (const runId of order) {
      const working = turns.get(runId);
      if (!working) continue;
      const previous = publishedTurns.get(runId);
      if (previous && !dirtyTurns.has(runId)) {
        result.push(previous);
        continue;
      }
      const tools = previous && previous.tools.length === working.tools.length && !working.tools.some(tool => dirtyTools.has(tool.id))
        ? previous.tools
        : working.tools.map((tool) => {
          const publishedTool = publishedTools.get(tool.id);
          const next = publishedTool && !dirtyTools.has(tool.id) ? publishedTool
            : { ...tool, updates: [...tool.updates], command: tool.command ? { ...tool.command } : undefined };
          publishedTools.set(tool.id, next);
          return next;
        });
      const nextSteps = working.steps.map((step) => {
        const previousStep = publishedSteps.get(step);
        const tool = step.kind === "tool" ? publishedTools.get(step.tool.id)! : undefined;
        if (previousStep && !dirtySteps.has(step)
          && (previousStep.kind !== "tool" || previousStep.tool === tool)) return previousStep;
        const next = publicTimelineStep(step.kind === "tool" ? { ...step, tool: tool! } : { ...step });
        publishedSteps.set(step, next);
        return next;
      });
      const steps = previous && previous.steps.length === nextSteps.length && nextSteps.every((step, index) => step === previous.steps[index])
        ? previous.steps : nextSteps;
      const published = publicTimelineTurn({ ...working, assistant: liveAssistantText(working), tools, steps, skills: [...working.skills] }, steps);
      publishedTurns.set(runId, published);
      result.push(published);
    }
    dirtyTurns.clear();
    dirtyTools.clear();
    dirtySteps.clear();
    return result;
  };

  return { apply, snapshot };
}

function liveAssistantText(turn: TimelineTurn): string {
  return turn.steps
    .filter((step): step is TimelineAssistantStep => step.kind === "assistant" && !step.summary)
    .map((step) => step.content)
    .join("\n\n");
}

function mergeLiveRetryTurns(history: TimelineTurn[], live: TimelineTurn[], activeIds: ReadonlySet<string>): TimelineTurn[] {
  const result = [...history];
  for (const liveTurn of live) {
    const targetId = liveTurn.retryOfMessageId;
    if (!targetId) {
      result.push(liveTurn);
      continue;
    }
    const targetIndex = result.findIndex((turn) => turn.assistantMessageId === targetId || turn.userMessageId === targetId);
    if (targetIndex < 0) {
      result.push(liveTurn);
      continue;
    }
    const target = result[targetIndex];
    if (!target) {
      result.push(liveTurn);
      continue;
    }
    const hasReplacementUser = liveTurn.userMessageId !== undefined
      && liveTurn.userMessageId !== target.userMessageId;
    result[targetIndex] = {
      ...liveTurn,
      id: target.id,
      user: hasReplacementUser ? liveTurn.user : target.user,
      automated: hasReplacementUser ? liveTurn.automated : target.automated,
      userMessageIndex: target.userMessageIndex,
      userMessageId: hasReplacementUser ? liveTurn.userMessageId : target.userMessageId,
      versionSlotId: target.versionSlotId ?? target.userMessageId,
      versionIndex: target.versionCount ?? 1,
      versionCount: (target.versionCount ?? 1) + 1
    };
    result.splice(targetIndex + 1);
  }
  return result.map(turn => turn.retryOfMessageId !== undefined && turn.assistantMessageId !== undefined
    && !["running", "waiting_permission", "thinking"].includes(turn.status) && !activeIds.has(turn.assistantMessageId)
    ? { ...turn, assistantMessageId: undefined } : turn);
}

export type TimelineActivityEvent =
  | Pick<Extract<SessionEvent, { type: "user_message" }>, "type" | "content" | "time">
  | Pick<Extract<SessionEvent, { type: "assistant_message" }>, "type" | "content" | "reasoningContent" | "time">
  | Pick<Extract<SessionEvent, { type: "tool_call" }>, "type" | "tool" | "toolCallId" | "parentToolCallId" | "args" | "time">
  | Pick<Extract<SessionEvent, { type: "tool_result" }>, "type" | "tool" | "toolCallId" | "result" | "executionStatus" | "operationId" | "time">
  | Extract<SessionEvent, { type: "tool_execution" }>;

export interface SessionTimelineProjector {
  /** queued 是后台仍会发送的排队消息编号，不算未投递。 */
  update(input: { sessionId: string; events: SessionEvent[]; liveEvents: AgentHostEvent[]; queued?: readonly string[] }): TimelineTurn[];
  appendHistory(events: TimelineActivityEvent[]): TimelineTurn[];
}

export function createSessionTimelineProjector(): SessionTimelineProjector {
  let sessionId: string | undefined;
  let eventsRef: SessionEvent[] | undefined;
  let firstLiveUser: AgentHostEvent | undefined;
  let historyTurns: TimelineTurn[] = [];
  let activeIds: ReadonlySet<string> = new Set();
  let fold: LiveTimelineFold | undefined;
  let processedLive = 0;
  let processedTail: AgentHostEvent | undefined;
  let attachRequests = attachLiveRequestMetrics([]);
  let savedMessages: SavedQueuedMessage[] = [];
  let queuedIds: readonly string[] = [];
  let published: TimelineTurn[] = [];
  const activityFold = createHistoricalTimelineFold([]);
  const publishedActivity = new WeakMap<object, object>();
  let activityTurns: TimelineTurn[] = [];
  const publishActivity = <Value extends object>(source: Value, value: Value): Value => {
    const previous = publishedActivity.get(source) as Value | undefined;
    if (previous && Object.keys(previous).length === Object.keys(value).length
      && Object.entries(value).every(([key, entry]) => (previous as Record<string, unknown>)[key] === entry)) return previous;
    const snapshot = { ...value };
    publishedActivity.set(source, snapshot);
    return snapshot;
  };

  const rebuild = (events: SessionEvent[], liveEvents: AgentHostEvent[]): void => {
    events = traceOutputEvents(events);
    activeIds = activeSessionMessageIds(events);
    savedMessages = savedQueuedMessages(events);
    const source = splitTimeline(events, liveEvents);
    attachRequests = attachLiveRequestMetrics(events);
    historyTurns = source.history.map((turn) => publicTimelineTurn(turn)).filter(isVisibleTimelineTurn);
    fold = source.fold;
    processedLive = liveEvents.length;
    processedTail = liveEvents.at(-1);
  };

  return {
    appendHistory(events): TimelineTurn[] {
      if (!events.length) return activityTurns;
      activityTurns = activityFold.append(events).map(turn => {
        const tools = turn.tools.map(tool => publishActivity(tool, tool));
        const steps = turn.steps.map(step => publishActivity(step, step.kind === "tool"
          ? { ...step, tool: publishedActivity.get(step.tool) as TimelineTool }
          : step));
        return publicTimelineTurn({ ...turn, tools, steps, skills: [...turn.skills] });
      }).filter(isVisibleTimelineTurn);
      return activityTurns;
    },
    update({ sessionId: nextSessionId, events, liveEvents, queued = [] }): TimelineTurn[] {
      const firstUser = liveEvents.find((event) => event.type === "message.user");
      const nextTail = liveEvents[processedLive - 1];
      const changedTail = processedTail !== nextTail;
      const widgetTail = changedTail && nextTail?.type === "tool.input" && processedTail?.type === "tool.input"
        && nextTail.sessionId === processedTail.sessionId && nextTail.runId === processedTail.runId
        && nextTail.toolCallId === processedTail.toolCallId && nextTail.tool === processedTail.tool ? nextTail : undefined;
      const tailSuffix = changedTail && processedTail !== undefined && nextTail !== undefined
        && (processedTail.type === "reasoning.delta" || processedTail.type === "assistant.delta")
        && (nextTail.type === "reasoning.delta" || nextTail.type === "assistant.delta")
        && processedTail.type === nextTail.type
        && processedTail.sessionId === nextTail.sessionId
        && processedTail.runId === nextTail.runId
        && nextTail.content.startsWith(processedTail.content)
        ? { ...nextTail, content: nextTail.content.slice(processedTail.content.length) }
        : undefined;
      const mustReset = fold === undefined
        || nextSessionId !== sessionId
        || events !== eventsRef
        || liveEvents.length < processedLive
        || firstUser !== firstLiveUser
        // 第一条实时事件可能接在磁盘上已有的回合后面。
        || processedLive === 0 && liveEvents.length > 0
        || (changedTail && tailSuffix === undefined && widgetTail === undefined);
      const sameQueue = queued.length === queuedIds.length && queued.every((id, index) => id === queuedIds[index]);
      if (!mustReset && !changedTail && liveEvents.length === processedLive && sameQueue) return published;
      queuedIds = queued;
      if (mustReset) {
        sessionId = nextSessionId;
        eventsRef = events;
        firstLiveUser = firstUser;
        rebuild(events, liveEvents);
      } else if (fold !== undefined) {
        if (widgetTail) fold.apply(widgetTail);
        if (tailSuffix) fold.apply(tailSuffix);
        for (let index = processedLive; index < liveEvents.length; index += 1) {
          const event = liveEvents[index];
          if (event) fold.apply(event);
        }
        processedLive = liveEvents.length;
        processedTail = liveEvents.at(-1);
      }
      const liveTurns = (fold ? fold.snapshot() : []).filter(isVisibleTimelineTurn);
      const liveWithMetrics = liveTurns.map(attachRequests);
      // 普通实时回合只追加到已筛选的历史。重试和消息恢复可能修改已有轮次的可见内容。
      if (!savedMessages.length && !liveTurns.some(turn => turn.retryOfMessageId !== undefined)) {
        published = historyTurns.concat(liveWithMetrics);
      } else {
        const undelivered = savedMessages.filter((message) => !queuedIds.includes(message.messageId));
        published = appendSavedMessageRecovery(mergeLiveRetryTurns(historyTurns, liveWithMetrics, activeIds), undelivered, liveTurns).filter(isVisibleTimelineTurn);
      }
      return published;
    }
  };
}

function latestAssistantContent(turn: TimelineTurn): string | undefined {
  return [...turn.steps].reverse().find((step): step is TimelineAssistantStep => step.kind === "assistant" && !step.summary)?.content;
}

function timelineNotice(metadata: Record<string, unknown> | undefined): TimelineNotice | undefined {
  const notice = metadata?.notice;
  if (typeof notice !== "object" || notice === null) return undefined;
  const { kind, title, sourceId, replyTo, why, topic, replies } = notice as Partial<Record<"kind" | "title" | "sourceId" | "replyTo" | "why" | "topic" | "replies", unknown>>;
  if (kind !== "task" && kind !== "routine" && kind !== "heartbeat" && kind !== "message") return undefined;
  const reply = typeof replyTo === "object" && replyTo !== null ? replyTo as { messageId?: unknown; text?: unknown } : undefined;
  return {
    kind,
    title: typeof title === "string" ? title : "",
    ...(typeof sourceId === "string" && sourceId ? { sourceId } : {}),
    replyTo: typeof reply?.messageId === "string" && typeof reply.text === "string" ? { messageId: reply.messageId, text: reply.text } : undefined,
    ...(typeof why === "string" && why ? { why } : {}),
    ...(typeof topic === "string" && topic ? { topic } : {}),
    ...(Array.isArray(replies) && replies.length ? { replies: replies.filter((reply): reply is string => typeof reply === "string") } : {})
  };
}

function emptyTurn(id: string, timestamp?: string): TimelineTurn {
  return { id, user: "", assistant: "", reasoning: "", skills: [], status: "idle", tools: [], steps: [], timestamp };
}

function historicalTurnStatusSummary(event: Extract<SessionEvent, { type: "turn_status" }>): string {
  const summary = event.summary ?? `Task ended with status ${event.status} (${event.stopReason}).`;
  return event.requiredAction ? `${summary}\nRequired action: ${event.requiredAction}` : summary;
}

function appendHistoricalReasoning(turn: TimelineTurn, content: string | undefined, startedAt?: string, finishedAt?: string): void {
  if (!content || turn.reasoning.endsWith(content)) return;
  turn.reasoning = appendReasoning(turn.reasoning, content);
  const windowMs = elapsedMs(startedAt ?? turn.timestamp, finishedAt);
  const previous = turn.steps.at(-1);
  if (previous?.kind === "reasoning") {
    previous.content = appendReasoning(previous.content, content);
    previous.durationMs = elapsedMs(previous.startedAt ?? startedAt ?? turn.timestamp, finishedAt) ?? previous.durationMs;
  } else {
    turn.steps.push({
      kind: "reasoning",
      id: `${turn.id}:reasoning:${String(turn.steps.filter((step) => step.kind === "reasoning").length)}`,
      content,
      completed: true,
      startedAt: startedAt ?? turn.timestamp,
      durationMs: windowMs
    });
  }
  if (windowMs !== undefined) turn.reasoningDurationMs = (turn.reasoningDurationMs ?? 0) + windowMs;
}

function createHistoricalAssistantAppender(): (turn: TimelineTurn, content: string | undefined, summary?: boolean) => void {
  const byTurn = new Map<TimelineTurn, { summaries: Set<string>; messages: Set<string> }>();
  return (turn, content, summary = false) => {
    const visibleContent = summary ? redactSecrets(publicAssistantMessage(content ?? "")).trimEnd() : content;
    if (!visibleContent?.trim()) return;
    let seen = byTurn.get(turn);
    if (!seen) {
      seen = { summaries: new Set(), messages: new Set() };
      byTurn.set(turn, seen);
    }
    const contents = summary ? seen.summaries : seen.messages;
    if (contents.has(visibleContent)) return;
    const index = seen.summaries.size + seen.messages.size;
    contents.add(visibleContent);
    turn.steps.push({ kind: "assistant", id: `${turn.id}:assistant:${String(index)}`, content: visibleContent, summary: summary || undefined });
  };
}

function appendReasoning(existing: string, next: string | undefined): string {
  if (!next) return existing;
  if (!existing) return next;
  if (existing.endsWith(next)) return existing;
  return `${existing}\n\n${next}`;
}

function appendLoadedSkill(turn: TimelineTurn, tool: TimelineTool): void {
  const skill = confirmedLoadedSkill(tool);
  if (skill && !turn.skills.includes(skill)) turn.skills = [...turn.skills, skill];
}

function addReasoningDuration(total: number | undefined, startedAt: string | undefined, endedAt: string): number | undefined {
  if (!startedAt) return total;
  const start = Date.parse(startedAt);
  const end = Date.parse(endedAt);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return total;
  return (total ?? 0) + end - start;
}

function elapsedMs(startedAt: string | undefined, endedAt: string | undefined): number | undefined {
  if (!startedAt || !endedAt) return undefined;
  const start = Date.parse(startedAt);
  const end = Date.parse(endedAt);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return undefined;
  return end - start;
}

function permissionFallback(toolCallId: string, tool: string): AgentPermissionEventRequest {
  return {
    toolCallId,
    tool,
    title: `允许执行 ${tool}`,
    details: "此权限请求已恢复。",
    requireFullYes: false,
    actionType: "unknown",
    riskLevel: "unknown"
  };
}

function resultFailed(result: unknown): boolean {
  if (typeof result !== "object" || result === null) return false;
  const record = result as Record<string, unknown>;
  return typeof record.error === "string"
    || (typeof record.exitCode === "number" && record.exitCode !== 0)
    || record.status === "failed"
    || record.status === "timed_out"
    || record.status === "aborted"
    || record.status === "denied";
}

function timelineToolStatus(
  result: unknown,
  executionStatus: "cancelled" | "succeeded" | "failed" | "unknown" | undefined
): TimelineToolStatus {
  if (executionStatus === "unknown") return "unknown";
  if (executionStatus === "cancelled") {
    return resultString(result, "status") === "skipped" ? "skipped" : "cancelled";
  }
  if (resultString(result, "status") === "skipped") return "skipped";
  if (executionStatus === "failed") return "failed";
  if (executionStatus === "succeeded") return "success";
  if (resultString(result, "status") === "recovered-success") return "success";
  return resultFailed(result) ? "failed" : "success";
}

function resultError(result: unknown): string | undefined {
  return resultString(result, "error");
}

function resultString(result: unknown, key: string): string | undefined {
  if (typeof result !== "object" || result === null) return undefined;
  const value = (result as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

function resultNumber(result: unknown, key: string): number | undefined {
  if (typeof result !== "object" || result === null) return undefined;
  const value = (result as Record<string, unknown>)[key];
  return typeof value === "number" ? value : undefined;
}

function resultFileChange(result: unknown): CommittedFileChange | undefined {
  if (typeof result !== "object" || result === null) return undefined;
  return parseFileChange((result as Record<string, unknown>).change);
}

function applyCommittedChange(tool: TimelineTool, value: unknown, operationId?: string): void {
  const change = parseFileChange(value);
  if (!change) return;
  tool.fileChange = change;
  tool.diff = change.diff;
  tool.operationId = operationId ?? tool.operationId;
  if (!change.server) tool.path = change.destinationPath ?? change.path;
}

function applyToolResult(tool: TimelineTool, result: unknown): void {
  tool.result = result;
  if (!tool.fileChange) {
    const change = resultFileChange(result);
    if (change && typeof result === "object" && result !== null && (result as { recovered?: boolean }).recovered === true) applyCommittedChange(tool, change);
  }
  if (tool.command) tool.command.exitCode = resultNumber(result, "exitCode");
}

function toolStatus(tool: string, display: ToolInputDisplay | undefined): string {
  if (display?.kind === "command") return "正在运行命令";
  if (display?.kind === "file_io") {
    if (display.operation === "read") return "正在读取文件";
    if (["write", "update", "delete", "move"].includes(display.operation)) return "正在修改文件";
    if (display.operation === "search" || display.operation === "grep") return "正在搜索项目";
    if (display.operation === "git") return "正在检查 Git 状态";
  }
  return `正在执行 ${tool}`;
}

function modelLabel(provider: string, model: string): string {
  return model === provider || model.startsWith(`${provider}-`) ? model : `${provider}/${model}`;
}

function historicalToolProjection(tool: string, args: unknown): { display?: ToolInputDisplay; path?: string } {
  const record = typeof args === "object" && args !== null ? args as Record<string, unknown> : undefined;
  const path = typeof record?.path === "string" ? record.path : undefined;
  const query = typeof record?.query === "string" ? record.query : undefined;
  if (tool === "Read" || tool === "Write" || tool === "Edit") {
    const operation = tool === "Read" ? "read" : tool === "Write" ? "write" : "update";
    return { path, display: { kind: "file_io", operation, path } };
  }
  if (tool === "Grep") {
    return {
      path: undefined,
      display: { kind: "file_io", operation: "grep", path: ".", detail: query }
    };
  }
  if (tool === "WebSearch") {
    return { path: undefined, display: query ? { kind: "generic", summary: query, detail: args } : undefined };
  }
  if (tool === "Glob") return { path: undefined, display: { kind: "file_io", operation: "list", path: "." } };
  return { path: undefined, display: undefined };
}

/** 分页时首屏至少显示的轮数，以及最多显示的轮数（检查点之后的回合很多时也只先显示这么多）。 */
const checkpointPageMin = 20;
const checkpointPageMax = 80;

/**
 * 个人助手主对话分页显示的第一轮：最近一个检查点（压缩分隔）那一轮，夹在最少和最多轮数之间，再往前多展开 earlier 轮。
 * 只裁渲染，不裁事件：编辑消息、版本切换按完整历史里的序号定位。
 */
export function checkpointPageStart(turns: readonly TimelineTurn[], earlier: number): number {
  const checkpoint = turns.findLastIndex((turn) => !turn.user && turn.steps.some((step) => step.kind === "reasoning" && step.notice === "compaction"));
  const latest = Math.max(0, turns.length - checkpointPageMin);
  const oldest = Math.max(0, turns.length - checkpointPageMax);
  const start = checkpoint < 0 ? oldest : Math.min(Math.max(checkpoint, oldest), latest);
  return Math.max(0, start - earlier);
}

export function listChangedFiles(turn: TimelineTurn): TimelineChangedFile[] {
  const files = new Map<string, TimelineChangedFile>();
  for (const tool of turn.tools) {
    const operation = changedFileOperation(tool);
    const path = tool.path ?? (tool.display?.kind === "file_io" ? tool.display.path : undefined);
    if (!operation || !path || !tool.fileChange && ["failed", "denied", "aborted", "cancelled", "skipped", "unknown"].includes(tool.status)) continue;
    files.set(path, {
      path,
      operation,
      status: tool.fileChange ? "completed" : "writing"
    });
  }
  return [...files.values()];
}

function changedFileOperation(tool: TimelineTool): TimelineChangedFile["operation"] | undefined {
  if (tool.fileChange?.server || tool.fileChange?.operation === "delete") return undefined;
  if (tool.fileChange?.operation === "create") return "write";
  if (tool.fileChange?.operation === "update" || tool.fileChange?.operation === "move") return "edit";
  if (tool.status !== "running" && tool.status !== "waiting") return undefined;
  if (tool.display?.kind === "file_io" && tool.display.operation === "write") return "write";
  if (tool.display?.kind === "file_io" && (tool.display.operation === "update" || tool.display.operation === "move")) return "edit";
  return undefined;
}

function historicalUserMetadata(events: SessionEvent[], projectedEvents: SessionEvent[]): ReadonlyMap<string, Record<string, unknown>> {
  const userIds = new Set<string>();
  for (const event of projectedEvents) {
    if (event.type === "user_message" && !event.auditOnly && !isSubagentNotice(event) && event.messageId) userIds.add(event.messageId);
  }
  return sessionMessageMetadataForIds(events, userIds);
}

function selectedCapabilities(metadataById: ReadonlyMap<string, Record<string, unknown>>, messageId?: string): AgentCapabilitySelection | undefined {
  if (!messageId) return undefined;
  const selected = resolvedCapabilitySelectionSchema.safeParse(metadataById.get(messageId)?.capabilitySelection);
  return selected.success ? selected.data : undefined;
}

function loadedSkillNames(metadataById: ReadonlyMap<string, Record<string, unknown>>, messageId?: string): string[] {
  return messageId ? loadedSkillNamesFromValue(metadataById.get(messageId)?.loadedSkills) : [];
}

function loadedSkillNamesFromValue(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item): item is string => typeof item === "string").map((item) => item.trim()).filter(Boolean))];
}

function injectedMemorySummaries(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const summaries = value.filter((item): item is string => typeof item === "string" && Boolean(item.trim()));
  return summaries.length ? summaries : undefined;
}

function createHistoricalModelRequestAppender(): (turn: TimelineTurn, metrics: TimelineModelRequest) => void {
  const byTurn = new WeakMap<TimelineTurn, Map<string, TimelineModelRequest>>();
  return (turn, metrics) => {
    if (metrics.requestContext?.operation && metrics.requestContext.operation !== "agent") return;
    let requests = byTurn.get(turn);
    if (!requests) { requests = new Map(); byTurn.set(turn, requests); }
    const existing = requests.get(metrics.requestId);
    if (existing) { if (!existing.output && metrics.output) existing.output = metrics.output; return; }
    const entry = { ...metrics };
    requests.set(metrics.requestId, entry);
    (turn.modelRequests ??= []).push(entry);
  };
}

function attachLiveRequestMetrics(events: SessionEvent[]): (turn: TimelineTurn) => TimelineTurn {
  const byRun = new Map<string, { requests: NonNullable<TimelineTurn["modelRequests"]>; positions: Map<string, number> }>();
  for (const event of events) {
    if (event.type !== "model_request") continue;
    const runId = event.runtime?.runId ?? event.metrics.requestContext?.runId;
    const operation = event.metrics.requestContext?.operation;
    if (!runId || (operation && operation !== "agent")) continue;
    let indexed = byRun.get(runId);
    if (!indexed) {
      indexed = { requests: [], positions: new Map() };
      byRun.set(runId, indexed);
    }
    const metrics = event.metrics as TimelineModelRequest;
    const existing = indexed.positions.get(metrics.requestId);
    if (existing === undefined) {
      indexed.positions.set(metrics.requestId, indexed.requests.length);
      indexed.requests.push(metrics);
    } else if (metrics.output) indexed.requests[existing] = metrics;
  }
  const cache = new WeakMap<TimelineTurn, TimelineTurn>();
  return (turn) => {
    const metrics = byRun.get(turn.id)?.requests;
    if (!metrics) return turn;
    let result = cache.get(turn);
    if (!result) { result = { ...turn, modelRequests: metrics }; cache.set(turn, result); }
    return result;
  };
}

function traceOutputEvents(events: SessionEvent[]): SessionEvent[] {
  const result = [...events];
  const pending = new Map<string, number>();
  for (const [index, event] of events.entries()) {
    const runId = event.runtime?.runId ?? (event.type === "model_request" ? event.metrics.requestContext?.runId : undefined);
    if (!runId) continue;
    if (event.type === "model_request") {
      if (event.metrics.requestContext?.operation && event.metrics.requestContext.operation !== "agent") continue;
      if (event.metrics.error) { pending.delete(runId); continue; }
      pending.set(runId, index);
    } else if (event.type === "agent_message" && event.message.role === "assistant") {
      const requestIndex = pending.get(runId);
      if (requestIndex === undefined) continue;
      pending.delete(runId);
      const request = result[requestIndex];
      if (request?.type !== "model_request") continue;
      const metrics: TimelineModelRequest = { ...request.metrics, output: {
        messageId: event.messageId,
        toolCalls: event.message.content.flatMap((part) => part.type === "toolCall" ? [{ id: part.id, name: part.name }] : []),
        textPreview: publicAssistantMessage(event.message.content.filter((part) => part.type === "text").map((part) => part.text).join("\n")).slice(0, 400)
      } };
      result[requestIndex] = { ...request, metrics };
    }
  }
  return result;
}
