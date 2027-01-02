import type { ToolOptimization } from "../session/toolOptimization.js";
import type { AgentConfig } from "../config/schema.js";
import type { AgentModel } from "./core/types.js";
import type { SessionRecorder } from "../session/recorder.js";
import type { ToolRegistry } from "../tools/registry.js";
import type { ToolExecutionResultStatus, ToolInputDisplay, ToolOutcomeUnknownReason, ToolUpdate } from "../tools/types.js";
import type { PermissionManager, PermissionPrompt, PermissionResult } from "../permission/PermissionManager.js";
import type { SessionUsage } from "../session/metadata.js";
import type { ContextStatus } from "./context/types.js";
import type { ContextMemory } from "./context/ContextMemory.js";
import type { CapabilityStore } from "../runtime/CapabilityStore.js";
import type { AttachmentReference } from "../attachments/store.js";

export type AgentPermissionRequest = PermissionPrompt;
export type AgentPermissionResult = PermissionResult;

export type AgentTurnStatus = "completed" | "incomplete" | "blocked" | "cancelled" | "failed" | "aborted";

export type AgentTurnCancellationReason = "interrupted" | "replaced" | "cancelled" | "paused" | "host_shutdown";

export class AgentTurnCancellationError extends Error {
  readonly reason: AgentTurnCancellationReason;

  constructor(reason: AgentTurnCancellationReason) {
    super(reason === "paused"
      ? "任务已暂停，可继续上次任务。"
      : reason === "host_shutdown"
        ? "Runtime Host is shutting down."
        : reason === "interrupted"
          ? "Current turn interrupted by the user."
          : reason === "replaced"
            ? "Current turn replaced by newer user input."
            : "Current turn cancelled.");
    this.name = "AgentTurnCancellationError";
    this.reason = reason;
  }
}

export type BlockedReason =
  | "missing_user_input"
  | "waiting_for_approval"
  | "permission_denied"
  | "missing_dependency"
  | "environment_unavailable"
  | "external_service_failure"
  | "unsafe_action_required";

export type AgentTurnStopReason =
  | "model_stop"
  | "step_limit"
  | "hard_step_limit"
  | "tool_call_limit"
  | "repeated_action_limit"
  | "timeout"
  | "model_length"
  | "content_filter"
  | "provider_error"
  | "missing_terminal_event"
  | "blocked"
  | "interrupted"
  | "replaced"
  | "cancelled"
  | "paused"
  | "host_shutdown"
  | "aborted"
  | "budget_exhausted";

export interface AgentTurnOutcome {
  status: AgentTurnStatus;
  stopReason: AgentTurnStopReason;
  finishReason?: string;
  steps: number;
  output: string;
  usage?: SessionUsage;
  error?: string;
  resumable?: boolean;
  blockedReason?: string;
  requiredAction?: string;
  affectedTodoIds?: string[];
  notification?: string;
}

/** 后台已经写好的结论，原样作为一条助手消息贴进会话；metadata 记录来源，供时间线和送达记录使用。 */
export interface AssistantNotice {
  content: string;
  metadata: Record<string, unknown>;
  /** 之前贴过一次但没成功：上次若已写进模型历史、只缺界面记录，补上那一条，不再追加新消息。 */
  retry?: boolean;
}

export type AgentSessionUpdate =
  | { type: "preparation.updated"; stage: import("./context/types.js").PreparationStage; retry?: { attempt: number; maxAttempts: number } }
  | { type: "context.updated"; context: ContextStatus }
  | { type: "message.user"; messageId: string; content: string; attachments?: AttachmentReference[]; delivery: "steer" | "queue" }
  | { type: "context.retrying"; reason: "context_overflow" | "image_rejected"; attempt: number; compactedMessages: number }
  | { type: "assistant.delta"; content: string }
  | { type: "assistant.completed"; content: string; notification?: string }
  | { type: "reasoning.started"; phase: "initial" | "continuing" }
  | { type: "reasoning.delta"; content: string }
  | { type: "reasoning.completed" }
  | AgentToolEvent;

export type AgentToolEvent =
  | { type: "tool.input"; toolCallId: string; tool: string; args: unknown }
  | { type: "tool.started"; parentToolCallId?: string; toolCallId: string; tool: string; args: unknown; description?: string; display?: ToolInputDisplay; operationId?: string }
  | { type: "tool.progress"; toolCallId: string; tool: string; update: ToolUpdate }
  | { type: "tool.change_committed"; toolCallId: string; tool: string; operationId: string; change: import("../tools/file/fileChange.js").CommittedFileChange }
  | { type: "tool.completed"; optimization?: ToolOptimization; modelResult?: unknown; toolCallId: string; tool: string; result: unknown; durationMs?: number; executionStatus?: ToolExecutionResultStatus; outcomeUnknownReason?: ToolOutcomeUnknownReason; recovered?: boolean; operationId?: string; evidence?: string }
  | { type: "tool.failed"; optimization?: ToolOptimization; modelResult?: unknown; toolCallId: string; tool: string; error: string; result?: unknown; durationMs?: number; executionStatus?: ToolExecutionResultStatus; outcomeUnknownReason?: ToolOutcomeUnknownReason; recovered?: boolean; operationId?: string; evidence?: string };

export type AgentSessionEvent =
  | { type: "status"; status: AgentStatus }
  | AgentSessionUpdate
  | { type: "error"; message: string; recorded?: boolean; fatal?: boolean }
  | { type: "done"; content: string; usage?: SessionUsage; outcome: AgentTurnOutcome };

export interface AgentRuntimeContext {
  workspaceRoot: string;
  config: AgentConfig;
  model?: AgentModel;
  recorder: SessionRecorder;
  contextMemory?: ContextMemory;
  toolRegistry: ToolRegistry;
  /** 按编辑模式重建 Read 时交给它，见 ToolContext.readPage。 */
  readPage?: import("../tools/types.js").ReadPageProvider;
  prepareToolDiscovery?: (query?: string, signal?: AbortSignal) => Promise<{ pending: string[]; timedOut: boolean }>;
  permissionManager?: PermissionManager;
  confirmPermission?: (request: AgentPermissionRequest) => Promise<AgentPermissionResult>;
  createCheckpoint?: (label: string) => Promise<unknown>;
  quarantineExternalTool?: (tool: string, toolCallId: string, settlement: Promise<unknown>) => void;
  abortSignal?: AbortSignal;
  capabilities?: CapabilityStore;
  runId?: string;
  turnId?: string;
  /**
   * 用户不看着的回合（个人助手的定时与后台回合）对工具调用的额外限制；返回 undefined 时只按普通权限判断。
   * 它只能收紧：deny 直接拒绝，ask 即使普通权限已放行也要逐次询问。
   */
  toolGate?: (toolName: string, capability: string | undefined, args: unknown) => Promise<{ decision: "ask" | "deny"; reason: string; grant?: () => void } | undefined>;
}

export type AgentStatus =
  | "thinking"
  | "running"
  | "waiting_permission"
  | "completed"
  | "incomplete"
  | "blocked"
  | "cancelled"
  | "aborted"
  | "error";
