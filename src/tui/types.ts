import type { ToolInputDisplay } from "../tools/types.js";
import type { CommandCardData } from "../runtime/commandCard.js";
import type { PermissionAction } from "../permission/PermissionManager.js";
import type { AttachmentReference } from "../attachments/store.js";

export type TuiLaunchMode = "new" | "resume-picker" | "resume-session";

export type TuiStatus = "idle" | "thinking" | "running" | "waiting_permission";

interface TranscriptItemBase {
  id: string;
}

export interface UserTranscriptItem extends TranscriptItemBase {
  kind: "user";
  content: string;
  attachments?: AttachmentReference[];
}

export interface AssistantTranscriptItem extends TranscriptItemBase {
  kind: "assistant";
  content: string;
}

export interface ActivityTranscriptItem extends TranscriptItemBase {
  kind: "activity";
  content: string;
}

export interface ReasoningTranscriptItem extends TranscriptItemBase {
  kind: "reasoning";
  content: string;
  startedAtMs?: number;
  durationMs?: number;
}

export interface NotificationTranscriptItem extends TranscriptItemBase {
  kind: "notification";
  content: string;
  tone?: "muted" | "success" | "warning";
}

export interface ErrorTranscriptItem extends TranscriptItemBase {
  kind: "error";
  content: string;
}

export interface CardTranscriptItem extends TranscriptItemBase {
  kind: "card";
  command: string;
  title: string;
  data: CommandCardData;
}

export type ToolTranscriptStatus = "pending" | "running" | "success" | "failed" | "denied" | "skipped" | "cancelled" | "unknown";

export interface ToolTranscriptItem extends TranscriptItemBase {
  kind: "tool";
  toolCallId?: string;
  tool: string;
  description?: string;
  title: string;
  argsSummary: string;
  display?: ToolInputDisplay;
  status: ToolTranscriptStatus;
  startedAtMs?: number;
  progress?: string;
  output?: string;
  details?: string;
  durationMs?: number;
  outputLines?: number;
  exitCode?: number;
  truncated?: boolean;
  operationId?: string;
  recovered?: boolean;
  evidence?: string;
  fileChange?: import("../tools/file/fileChange.js").CommittedFileChange;
}

export type TranscriptItem =
  | UserTranscriptItem
  | ReasoningTranscriptItem
  | AssistantTranscriptItem
  | ActivityTranscriptItem
  | ToolTranscriptItem
  | CardTranscriptItem
  | NotificationTranscriptItem
  | ErrorTranscriptItem;

export type ActiveTranscriptItem = ReasoningTranscriptItem | AssistantTranscriptItem | ToolTranscriptItem;

export interface TranscriptState {
  committed: TranscriptItem[];
  active: ActiveTranscriptItem[];
}

export interface TuiPermissionRequest {
  canRemember?: boolean;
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

export interface TuiState {
  cwd: string;
  provider: string;
  modelLabel: string;
  reasoningLabel: string;
  sessionId: string;
  sessionFile: string;
  viewingSessionId?: string;
  turnStartedAt?: number;
  lastWorkedMs?: number;
  transcript: TranscriptState;
  permissionDetailsExpanded: boolean;
}

export type PermissionChoice =
  PermissionAction;
