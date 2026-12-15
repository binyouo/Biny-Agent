import type { AgentUsage } from "../agent/core/types.js";
import type { PromptEpochReason } from "../llm/promptCache.js";

export interface PersonalizationMetadata {
  personality?: string;
  configVersion?: number;
  instructionsHash?: string;
}

export type UsageOperation = "agent" | "plan" | "compaction" | "memory" | "subagent" | "vision";
export type ContextBudgetSource = "estimated" | "provider";
export type ContextTokenBreakdown = Record<"messages" | "mcpTools" | "systemTools" | "skills" | "systemPrompt" | "other", number>;

export type ContextComponentDisposition = "included" | "trimmed" | "omitted";

export interface ContextComponentUsage {
  id: string;
  requestedTokens: number;
  usedTokens: number;
  disposition: ContextComponentDisposition;
}

export interface SessionContextUsage {
  breakdown?: ContextTokenBreakdown;
  cacheHitRate?: number;
  maxTokens: number;
  usedTokens: number;
  contextWindow?: number;
  contextWindowIsFallback?: boolean;
  effectiveContextWindow?: number;
  effectiveContextWindowPercent?: number;
  contextReserveTokens?: number;
  autoCompactTokenLimit?: number;
  maxOutputTokens?: number;
  modelAlias?: string;
  requestedTokens?: number;
  estimatedTokens?: number;
  providerInputTokens?: number;
  reserveTokens?: number;
  omitted: string[];
  autoCompacted: boolean;
  source?: ContextBudgetSource;
  measuredAt?: string;
  components?: ContextComponentUsage[];
  outputReserveTokens?: number;
  reasoningReserveTokens?: number;
  toolSchemaReserveTokens?: number;
  systemPromptReserveTokens?: number;
  protocolSafetyMarginTokens?: number;
}

export interface SessionContextCheckpoint {
  summary: string;
  firstKeptMessageId?: string;
  firstKeptMessageIndex: number;
  tokensBefore: number;
  compactedMessages: number;
  createdAt: string;
  formatVersion?: 1;
  state?: SessionContextCheckpointState;
  evidence?: SessionContextClaimEvidence[];
  parentCreatedAt?: string;
  coveredMessageCount?: number;
  tokensAfter?: number;
  summaryProvider?: string;
  summaryModel?: string;
  summaryPromptVersion?: number;
}

export interface SessionContextCheckpointState {
  goal: string[];
  constraints: string[];
  done: string[];
  inProgress: string[];
  blocked: string[];
  decisions: string[];
  errorsAndFixes: string[];
  userMessages: string[];
  nextSteps: string[];
  criticalContext: string[];
  /** 答应了还没做的事；做完或取消前每次压缩都要带上。旧检查点没有这一栏，读取时按空列表补齐。 */
  promises: string[];
  /** 在等谁、等什么（回复、快递、后台运行、审批、某个日期）。旧检查点同样按空列表补齐。 */
  waitingOn: string[];
}

export const sessionContextCheckpointFields = [
  "goal",
  "constraints",
  "done",
  "inProgress",
  "blocked",
  "decisions",
  "errorsAndFixes",
  "userMessages",
  "nextSteps",
  "criticalContext",
  "promises",
  "waitingOn"
] as const satisfies readonly (keyof SessionContextCheckpointState)[];

export type SessionContextCheckpointField = typeof sessionContextCheckpointFields[number];

export interface SessionContextClaimEvidence {
  field: SessionContextCheckpointField;
  itemIndex: number;
  references: SessionContextEvidenceReference[];
}

export interface SessionContextEvidenceReference {
  kind: "message" | "tool_call" | "tool_result" | "archive" | "checkpoint";
  messageId?: string;
  messageIndex?: number;
  toolCallId?: string;
  tool?: string;
  archivePath?: string;
  checkpointCreatedAt?: string;
  role?: "user" | "assistant" | "toolResult";
}

export interface SessionUsageAnchor {
  fixedFingerprint: string;
  messageFingerprints: string[];
  inputTokens: number;
  measuredAt: string;
}

export interface SessionCompactionFailure {
  inputFingerprint: string;
  kind: "invalid_structure" | "invalid_evidence" | "empty_checkpoint" | "output_truncated" | "incomplete_response" | "input_budget" | "no_savings" | "provider_error";
  failedAt: number;
  retryAfter: number;
}

export interface SessionContextState {
  usageAnchor?: SessionUsageAnchor;
  compactionFailure?: SessionCompactionFailure;
  summary?: string;
  compactedMessages: number;
  lastCompactedAt?: string;
  budget: SessionContextUsage;
  checkpoint?: SessionContextCheckpoint;
  personalization?: PersonalizationMetadata;
  promptEpoch?: number;
  promptEpochReason?: PromptEpochReason;
  promptEpochCreatedAt?: string;
  promptProvider?: string;
  promptModel?: string;
  toolSchemaHash?: string;
}

export interface ReportedCacheTokenCounts {
  version: 1;
  inputTokens?: number;
  cacheReadTokens?: number;
  inputTokensComplete?: boolean;
  cacheReadTokensComplete?: boolean;
}

export interface ReportedSessionCacheUsage extends ReportedCacheTokenCounts {
  latestRequestRecorded?: true;
  latestRequestInputTokens?: number;
  latestRequestCacheReadTokens?: number;
}

export interface ReportedCacheUsageSummary extends ReportedCacheTokenCounts {
  latestCacheHitRate?: number;
  sessionCacheHitRate?: number;
  epochCacheHitRates?: Record<string, number | null>;
}

export function readReportedCacheUsage<T extends ReportedCacheTokenCounts>(usage: { reportedCacheUsage?: T }): T | undefined {
  const projection = usage.reportedCacheUsage;
  return projection !== null && typeof projection === "object" && projection.version === 1 ? projection : undefined;
}

export function reportedCacheTokenValue(value: number | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

export function readReportedCacheRates(summary: { reportedCacheUsage?: ReportedCacheUsageSummary }): Pick<ReportedCacheUsageSummary, "latestCacheHitRate" | "sessionCacheHitRate" | "epochCacheHitRates"> | undefined {
  const projection = readReportedCacheUsage(summary);
  if (!projection) return undefined;
  const validRate = (value: number | undefined | null): number | undefined =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1 ? value : undefined;
  const input = reportedCacheTokenValue(projection.inputTokens);
  const read = reportedCacheTokenValue(projection.cacheReadTokens);
  const usableCounts = input !== undefined && input > 0 && read !== undefined;
  const epochs = projection.epochCacheHitRates;
  return {
    latestCacheHitRate: usableCounts ? validRate(projection.latestCacheHitRate) : undefined,
    sessionCacheHitRate: usableCounts && projection.inputTokensComplete === true && projection.cacheReadTokensComplete === true
      ? validRate(projection.sessionCacheHitRate) : undefined,
    epochCacheHitRates: epochs !== null && typeof epochs === "object" && !Array.isArray(epochs)
      ? Object.fromEntries(Object.entries(epochs).map(([id, rate]) => [id, validRate(rate) ?? null])) : undefined
  };
}

export interface SessionUsage {
  operation: UsageOperation;
  modelAlias: string;
  provider: string;
  model: string;
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  reasoningTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  cacheMissTokens?: number;
  promptEpochId?: string;
  stablePrefixHash?: string;
  latestRequestInputTokens?: number;
  latestRequestCacheReadTokens?: number;
  reportedCacheUsage?: ReportedSessionCacheUsage;
  costUsd?: number;
  pricingKnown: boolean;
  time?: string;
}

export interface UsageSummary {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  reasoningTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cacheMissTokens?: number;
  costUsd?: number;
  pricingKnown: boolean;
  pricedCalls: number;
  unpricedCalls: number;
  latestCacheHitRate?: number;
  sessionCacheHitRate?: number;
  epochCacheHitRates?: Record<string, number | null>;
  reportedCacheUsage?: ReportedCacheUsageSummary;
}

export function usageSnapshot(usage: AgentUsage): Omit<SessionUsage,
  | "operation"
  | "modelAlias"
  | "provider"
  | "model"
  | "latestRequestInputTokens"
  | "latestRequestCacheReadTokens"
  | "costUsd"
  | "pricingKnown"
  | "time"
> {
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    totalTokens: usage.totalTokens,
    reasoningTokens: usage.reasoningTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
    cacheMissTokens: usage.cacheMissTokens
  };
}
