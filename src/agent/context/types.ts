import type { ProjectContext } from "../../project/ProjectContext.js";
import type { SessionCompactionFailure, SessionContextCheckpointField, SessionContextCheckpointState, SessionContextUsage } from "../../session/metadata.js";

export interface LoadedInstruction {
  path: string;
  content: string;
  bytes: number;
}

export interface ProjectSnapshot {
  context: ProjectContext;
  refreshedAt: string;
  revision: number;
}

export type RepoMapRole = "entry" | "test" | "source" | "config" | "other";

export interface RepoMapEntry {
  path: string;
  role: RepoMapRole;
  symbols: string[];
  imports: string[];
  exports: string[];
}

export interface RecentWorkspaceActivity {
  paths: string[];
  summaries: string[];
}

export interface WorkspaceTurnData {
  instructions: LoadedInstruction[];
  snapshot: ProjectSnapshot;
  explicitPaths: string[];
  recentActivity: RecentWorkspaceActivity;
  repoMapCandidates: RepoMapEntry[];
}

export type ContextBudgetStatus = SessionContextUsage;

export interface CompactionStatus {
  lastFailure?: SessionCompactionFailure;
  summaryPresent: boolean;
  compactedMessages: number;
  lastCompactedAt?: string;
}

export interface CompactionResult {
  compacted: boolean;
  compactedMessageCount: number;
  retainedMessageCount: number;
  tokensBefore: number;
  summary?: string;
  checkpoint?: CompactionCheckpointDraft;
}

export interface CompactionEvidenceDraft {
  role?: "user" | "assistant" | "toolResult";
  kind: "message" | "tool_call" | "tool_result" | "archive" | "checkpoint";
  relativeMessageIndex?: number;
  messageId?: string;
  messageIndex?: number;
  toolCallId?: string;
  tool?: string;
  archivePath?: string;
  checkpointCreatedAt?: string;
}

export interface CompactionClaimEvidenceDraft {
  field: SessionContextCheckpointField;
  itemIndex: number;
  references: CompactionEvidenceDraft[];
}

export interface CompactionCheckpointDraft {
  formatVersion: 1;
  state: SessionContextCheckpointState;
  evidence: CompactionClaimEvidenceDraft[];
  tokensAfter: number;
  summaryProvider: string;
  summaryModel: string;
  summaryPromptVersion: number;
}

export type PreparationStage = "memory" | "skills" | "tools" | "workspace" | "compacting" | "waiting" | "retrying" | "ready";

export interface ContextStatus {
  capabilitySelection?: import("../capabilitySelection.js").AgentCapabilitySelection;
  loadedSkills?: string[];
  loadedInstructions: string[];
  instructionBytes: number;
  instructionCapBytes: number;
  snapshotRefreshedAt?: string;
  snapshotDirty: boolean;
  repoMapRefreshedAt?: string;
  repoMapDirty: boolean;
  repoMapEntries: number;
  activePaths: string[];
  recentActivity: RecentWorkspaceActivity;
  compaction: CompactionStatus;
  budget: ContextBudgetStatus;
  memoryEnabled: boolean;
  memoryInjectedCount?: number;
  memoryInjectedSummaries: string[];
  memoryRecallDegraded?: string;
  memoryOverviewChars?: number;
}

export type MemoryMatch = import("./memoryTypes.js").MemoryMatch;
