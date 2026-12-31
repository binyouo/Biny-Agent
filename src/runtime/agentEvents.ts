import type { AgentSessionInfo } from "../agent/AgentSession.js";
import type { AgentSessionUpdate, AgentTurnStopReason, BlockedReason } from "../agent/types.js";
import type { ContextStatus } from "../agent/context/types.js";
import type { PermissionAction, PermissionGrantScope, PermissionMode } from "../permission/PermissionManager.js";
import type { SessionUsage } from "../session/metadata.js";
import type { RuntimeResourceReadiness } from "./host/resources.js";
import type { AttachmentReference } from "../attachments/store.js";
import type { SessionGoalStatus } from "./SessionGoalStore.js";

export type AgentRunStatus =
  | "thinking"
  | "running"
  | "waiting_permission"
  | "completed"
  | "blocked"
  | "incomplete"
  | "cancelled"
  | "aborted"
  | "failed";
export type AgentBlockedReason = BlockedReason;
export type RuntimeOperation =
  | "resume"
  | "draft"
  | "compact"
  | "switch_model"
  | "refresh_model"
  | "subagent"
  | "mcp"
  | "permission"
  | "memory"
  | "soul"
  | "personalization"
  | "plan"
  | "tool"
  | "verification"
  | "model_catalog"
  | "checkpoint"
  | "message_version";

export interface AgentEventBase {
  sessionId: string;
  runId: string;
  timestamp: string;
}

export interface RunStartedEvent extends AgentEventBase {
  type: "run.started";
  messageId: string;
  retryOfMessageId?: string;
  input: string;
  model: AgentRunModel;
  skills: string[];
}

export interface AgentRunModel {
  alias: string;
  provider: string;
  label: string;
  reasoning: string;
}

export type AgentHostEvent =
  | (AgentEventBase & { type: "steering.accepted"; messageId: string; content: string })
  /** 主对话忙时先回的一句：content 是用户的新消息，reply 是回复。 */
  | (AgentEventBase & { type: "message.aside"; messageId: string; content: string; reply: string })
  | RunStartedEvent
  | (AgentEventBase & { type: "session.title"; title: string })
  /** 消息上的表情变了；reactions 是这条消息现在的完整列表。 */
  | (AgentEventBase & { type: "message.reactions"; messageId: string; reactions: import("../session/reactions.js").MessageReaction[] })
  /** 提取记忆的模型出错；同一段连续失败只发一次。 */
  | (AgentEventBase & { type: "memory.extraction_failing"; failure: import("../agent/context/memoryExtractionHealth.js").MemoryExtractionFailure })
  /** 回复结束后才提取完的记忆改动。 */
  | (AgentEventBase & { type: "message.memories"; messageId: string; memories: import("../session/messageMemories.js").MessageMemories })
  | (AgentEventBase & { type: "message.user"; messageId: string; content: string; attachments?: AttachmentReference[]; delivery?: "steer" | "queue"; source?: "auto"; queuedMessageIds?: string[] })
  | (AgentEventBase & AgentSessionUpdate)
  | (AgentEventBase & { type: "permission.requested"; requestId: string; toolCallId: string; request: AgentPermissionEventRequest })
  | (AgentEventBase & { type: "permission.resolved"; requestId: string; toolCallId: string; tool: string; approved: boolean; action?: PermissionAction; scope?: PermissionGrantScope; message?: string })
  | (AgentEventBase & { type: "preparation.updated"; stage: import("../agent/context/types.js").PreparationStage; retry?: { attempt: number; maxAttempts: number } })
  | (AgentEventBase & { type: "context.updated"; context: ContextStatus })
  | (AgentEventBase & { type: "compact.started"; hint?: string })
  | (AgentEventBase & { type: "compact.completed"; summary: string; context: ContextStatus })
  | (AgentEventBase & { type: "compact.failed"; error: string; cancelled: boolean })
  | (AgentEventBase & { type: "run.completed"; durationMs: number; stopReason?: AgentTurnStopReason; finishReason?: string; steps?: number; usage?: SessionUsage; notification?: string })
  | (AgentEventBase & {
      type: "run.blocked";
      durationMs: number;
      reason: AgentBlockedReason;
      summary: string;
      requiredAction?: string;
      affectedTodoIds?: string[];
      resumable?: boolean;
      stopReason?: AgentTurnStopReason;
      finishReason?: string;
      steps?: number;
      usage?: SessionUsage;
      notification?: string;
    })
  | (AgentEventBase & { type: "run.incomplete"; durationMs: number; reason: string; resumable?: boolean; stopReason: AgentTurnStopReason; finishReason?: string; steps: number; usage?: SessionUsage })
  | (AgentEventBase & { type: "run.cancelled"; durationMs: number; reason: string; stopReason?: AgentTurnStopReason; finishReason?: string; steps?: number; usage?: SessionUsage })
  | (AgentEventBase & { type: "run.aborted"; durationMs: number; reason: string; stopReason?: AgentTurnStopReason; finishReason?: string; steps?: number })
  | (AgentEventBase & { type: "run.failed"; durationMs: number; error: string; stopReason?: AgentTurnStopReason; finishReason?: string; steps?: number })
  | (AgentEventBase & { type: "recipe.ready"; recipe: import("../session/recipes.js").RecipeSuggestion })
  | (AgentEventBase & {
    type: "skill_extraction.updated";
    stage: "analyzing" | "extracting" | "saving" | "done" | "skipped" | "failed";
    skillName?: string;
    skillDescription?: string;
    updated?: boolean;
  });

export type TerminalRunEvent = Extract<AgentHostEvent, {
  type:
    | "run.completed"
    | "run.blocked"
    | "run.incomplete"
    | "run.cancelled"
    | "run.aborted"
    | "run.failed";
}>;

export function isTerminalRunEvent(event: AgentHostEvent | undefined): event is TerminalRunEvent {
  return event?.type === "run.completed"
    || event?.type === "run.blocked"
    || event?.type === "run.incomplete"
    || event?.type === "run.cancelled"
    || event?.type === "run.aborted"
    || event?.type === "run.failed";
}

export interface AgentPermissionEventRequest {
  canRemember?: boolean;
  toolCallId: string;
  tool: string;
  title: string;
  details: string;
  requireFullYes: boolean;
  diff?: string;
  preview?: string;
  actionType: string;
  riskLevel: string;
  targetPath?: string;
  secondaryTargetPath?: string;
  command?: string;
  reason?: string;
  changeSummary?: string;
}

export interface PendingPermissionSnapshot {
  sessionId: string;
  runId: string;
  requestId: string;
  toolCallId: string;
  request: AgentPermissionEventRequest;
}

export interface ActiveRunSnapshot {
  sessionId: string;
  runId: string;
  messageId: string;
  retryOfMessageId?: string;
  /** 合并进这一轮的排队消息。 */
  queuedMessageIds?: string[];
  input: string;
  status: AgentRunStatus;
  startedAt: string;
}

export type InteractiveRunState =
  | { kind: "idle" }
  | {
    kind: "runs";
    activeRun: ActiveRunSnapshot;
    pendingPermission?: PendingPermissionSnapshot;
  }
  | { kind: "maintenance"; operation: RuntimeOperation };

export type BackgroundProcessState = "starting" | "running" | "exited" | "failed" | "stopped";

export interface BackgroundProcessReadinessSnapshot {
  type: "http" | "tcp" | "log";
  status: "pending" | "ready" | "failed" | "timed_out";
  passed: boolean;
  message?: string;
}

export interface BackgroundProcessSnapshot {
  processId: string;
  command: string;
  description?: string;
  cwd: string;
  state: BackgroundProcessState;
  startedAt: string;
  exitedAt?: string;
  exitCode?: number;
  signal?: string;
  url?: string;
  readiness?: BackgroundProcessReadinessSnapshot;
}

export interface InteractiveRuntimeSnapshot {
  revision: number;
  info: AgentSessionInfo;
  permissionMode: PermissionMode;
  state: InteractiveRunState;
  queuedMessages?: QueuedRunMessageSnapshot[];
  resourceReadiness?: RuntimeResourceReadiness;
  sessionGoal?: { objective: string; status: SessionGoalStatus };
  backgroundProcesses?: BackgroundProcessSnapshot[];
}

export interface QueuedRunMessageSnapshot {
  messageId: string;
  content: string;
  attachmentCount: number;
  /** 已经当场回过，只等本轮结束写进会话；界面不再当成排队的消息显示。 */
  answered?: true;
}

export interface AgentRuntimeUpdate {
  event?: AgentHostEvent;
  snapshot: InteractiveRuntimeSnapshot;
  /** 此前可能漏了事件，执行中的回合要从磁盘补齐。 */
  resync?: boolean;
}

export function activeRun(snapshot: InteractiveRuntimeSnapshot | undefined): ActiveRunSnapshot | undefined {
  return snapshot?.state.kind === "runs" ? snapshot.state.activeRun : undefined;
}

/** 后台还会发送或正在发送的排队消息，不算未投递。 */
export function queuedMessageIds(snapshot: InteractiveRuntimeSnapshot | undefined): string[] {
  return [...snapshot?.queuedMessages?.map((message) => message.messageId) ?? [], ...activeRun(snapshot)?.queuedMessageIds ?? []];
}

export function pendingPermission(snapshot: InteractiveRuntimeSnapshot | undefined): PendingPermissionSnapshot | undefined {
  return snapshot?.state.kind === "runs" ? snapshot.state.pendingPermission : undefined;
}

export function runtimeIsBusy(snapshot: InteractiveRuntimeSnapshot | undefined): boolean {
  return snapshot !== undefined && snapshot.state.kind !== "idle";
}

export function reduceInteractiveRunState(
  state: InteractiveRunState,
  event: AgentHostEvent
): InteractiveRunState {
  if (event.type === "run.started") {
    return {
      kind: "runs",
      activeRun: {
        sessionId: event.sessionId,
        runId: event.runId,
        messageId: event.messageId,
        retryOfMessageId: event.retryOfMessageId,
        input: event.input,
        status: "thinking",
        startedAt: event.timestamp
      }
    };
  }
  if (state.kind !== "runs") return state;
  const currentRuns = state;
  if (
    event.type === "reasoning.started"
    || event.type === "reasoning.delta"
  ) {
    return updateActiveRunStatus(currentRuns, event.runId, "thinking");
  }
  if (
    event.type === "tool.started"
    || event.type === "tool.progress"
    || event.type === "tool.change_committed"
    || event.type === "tool.completed"
    || event.type === "tool.failed"
  ) {
    return updateActiveRunStatus(currentRuns, event.runId, "running");
  }
  if (event.type === "permission.requested") {
    return {
      ...updateActiveRunStatus(currentRuns, event.runId, "waiting_permission"),
      pendingPermission: {
        sessionId: event.sessionId,
        runId: event.runId,
        requestId: event.requestId,
        toolCallId: event.toolCallId,
        request: event.request
      }
    };
  }
  if (event.type === "permission.resolved") {
    if (currentRuns.pendingPermission?.requestId !== event.requestId) return state;
    return { ...updateActiveRunStatus(currentRuns, event.runId, "running"), pendingPermission: undefined };
  }
  if (isTerminalRunEvent(event)) {
    return currentRuns.activeRun.runId === event.runId ? { kind: "idle" } : state;
  }
  return state;
}

function updateActiveRunStatus(
  state: Extract<InteractiveRunState, { kind: "runs" }>,
  runId: string,
  status: AgentRunStatus
): Extract<InteractiveRunState, { kind: "runs" }> {
  if (state.activeRun.runId !== runId) return state;
  return { ...state, activeRun: { ...state.activeRun, status } };
}
