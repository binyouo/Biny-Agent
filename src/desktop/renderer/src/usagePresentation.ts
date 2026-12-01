import type { ModelChoice } from "../../../llm/ModelRegistry.js";
import type { InteractiveRuntimeSnapshot } from "../../../runtime/agentEvents.js";
import type { ContextTokenBreakdown, SessionContextUsage, UsageSummary } from "../../../session/metadata.js";
import type { SessionEvent } from "../../../session/recorder.js";
import type { DesktopSessionDocument } from "../../protocol.js";
import { lastReportedInputTokens } from "./app/desktopState.js";

export interface ContextUsage {
  usedTokens: number;
  contextWindow: number;
  contextWindowIsFallback?: boolean;
  source?: "estimated" | "provider";
  breakdown?: ContextTokenBreakdown;
  cacheHitRate?: number;
}

export function resolveSessionContextUsage({ sessionId, document, runtimeInfo, models, liveBudget }: {
  sessionId: string | undefined;
  document?: DesktopSessionDocument;
  runtimeInfo?: Pick<InteractiveRuntimeSnapshot["info"], "sessionId" | "modelAlias" | "contextWindow" | "contextWindowIsFallback">;
  models: readonly Pick<ModelChoice, "alias" | "provider" | "providerType" | "model" | "contextWindow" | "contextWindowIsFallback">[];
  liveBudget?: SessionContextUsage;
}): ContextUsage | undefined {
  const info = sessionId === undefined || runtimeInfo?.sessionId === sessionId ? runtimeInfo : undefined;
  const currentDocument = document?.session.id === sessionId ? document : undefined;
  const events = currentDocument?.events ?? [];
  let persisted: Extract<SessionEvent, { type: "assistant_message" | "user_message" }> | undefined;
  let checkpoint: Extract<SessionEvent, { type: "context_checkpoint" }> | undefined;
  let assistant: Extract<SessionEvent, { type: "assistant_message" }> | undefined;
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]!;
    if (event.type === "context_checkpoint") checkpoint ??= event;
    if ((event.type === "assistant_message" || event.type === "user_message") && !event.auditOnly) {
      if (event.type === "assistant_message") assistant ??= event;
      if (event.contextState !== undefined) {
        persisted = event;
        break;
      }
    }
  }
  const budget = liveBudget ?? (persisted && "contextState" in persisted ? persisted.contextState?.budget : undefined);
  let budgetModelAlias = budget?.modelAlias;
  const usageEvent = persisted ?? assistant;
  if (!liveBudget && !budgetModelAlias && usageEvent?.type === "assistant_message") {
    const { usage, contextState } = usageEvent;
    if (usage?.operation === "agent" && (!contextState || (usage.provider === contextState.promptProvider && usage.model === contextState.promptModel))) {
      const matching = models.filter((model) => model.providerType === usage.provider && model.model === usage.model
        && (model.alias === usage.modelAlias || `${model.provider}/${model.model}` === usage.modelAlias));
      if (matching.length === 1) budgetModelAlias = matching[0]!.alias;
    }
  }
  const activeModelAlias = info?.modelAlias ?? budgetModelAlias;
  const selectedModel = models.find((model) => model.alias === activeModelAlias);
  const sameModel = !info?.modelAlias || info.modelAlias === budgetModelAlias;
  const capacity = resolveContextCapacity(info, selectedModel, sameModel ? budget : undefined);
  const contextWindow = capacity?.contextWindow;
  if (!contextWindow) return undefined;
  if (!liveBudget && checkpoint) {
    if (checkpoint.tokensAfter === undefined) return undefined;
    return { usedTokens: checkpoint.tokensAfter, contextWindow, contextWindowIsFallback: capacity?.contextWindowIsFallback ?? true, source: "estimated" };
  }
  const reportedInputTokens = !budget && sameModel && usageEvent ? lastReportedInputTokens({ events: [usageEvent] }) : undefined;
  const usedTokens = (sameModel ? budget?.usedTokens : budget?.estimatedTokens) ?? reportedInputTokens;
  if (usedTokens === undefined && usageEvent) return undefined;
  return {
    usedTokens: usedTokens ?? 0,
    contextWindow,
    contextWindowIsFallback: capacity?.contextWindowIsFallback ?? true,
    source: sameModel ? budget?.source ?? (reportedInputTokens === undefined ? undefined : "provider") : "estimated",
    breakdown: budget?.breakdown,
    cacheHitRate: budget?.cacheHitRate
  };
}

export function resolveContextCapacity(
  runtime: Partial<Pick<ContextUsage, "contextWindow" | "contextWindowIsFallback">> | undefined,
  model: Partial<Pick<ContextUsage, "contextWindow" | "contextWindowIsFallback">> | undefined,
  historical: Partial<Pick<ContextUsage, "contextWindow" | "contextWindowIsFallback">> | undefined
) {
  const current = [runtime, model].filter((value) => value?.contextWindow !== undefined && value.contextWindow > 0);
  return current.find((value) => value?.contextWindowIsFallback !== true) ?? current[0] ?? historical;
}

export function formatUsageCost(summary: Pick<UsageSummary, "calls" | "costUsd" | "pricingKnown">): string {
  if (!summary.calls) return "—";
  if (!summary.pricingKnown || summary.costUsd === undefined) return "未知";
  return formatUsd(summary.costUsd);
}

export function formatTokenCount(tokens: number): string {
  return tokens.toLocaleString("zh-CN");
}

export function formatContextUsage(usage?: ContextUsage) {
  if (!usage || !Number.isFinite(usage.contextWindow) || usage.contextWindow <= 0 || !Number.isFinite(usage.usedTokens)) return undefined;
  const usedTokens = Math.max(0, usage.usedTokens);
  const capacityKnown = usage.contextWindowIsFallback !== true;
  const denominator = capacityKnown ? usage.contextWindow : usedTokens;
  const usedTenths = denominator ? Math.round((usedTokens / denominator) * 1_000) : 0;
  const percent = capacityKnown ? usedTenths / 10 : undefined;
  const fillPercent = denominator ? Math.min(100, usedTokens / denominator * 100) : 0;
  const categories = [
    ["messages", "消息"], ["mcpTools", "MCP 工具"], ["systemTools", "系统工具"],
    ["skills", "技能"], ["systemPrompt", "系统提示词"], ["other", "其他"]
  ] as const;
  const counts = categories.map(([id]) => {
    const value = usage.breakdown?.[id] ?? 0;
    return Number.isFinite(value) ? Math.max(0, value) : 0;
  });
  const estimatedTotal = counts.reduce((total, count) => total + count, 0);
  const shares = counts.map((count) => estimatedTotal && denominator ? count / estimatedTotal * usedTokens / denominator * 1_000 : 0);
  const tenths = shares.map(Math.floor);
  const remainders = shares.map((share, index) => ({ index, remainder: share - (tenths[index] ?? 0) }))
    .sort((left, right) => right.remainder - left.remainder);
  const missing = estimatedTotal ? usedTenths - tenths.reduce((total, value) => total + value, 0) : 0;
  for (const { index } of remainders.slice(0, missing)) tenths[index] = (tenths[index] ?? 0) + 1;
  const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
  return {
    percent,
    fillPercent: capacityKnown ? fillPercent : undefined,
    used: usedTokens.toLocaleString("zh-CN"),
    max: usage.contextWindow.toLocaleString("zh-CN"),
    compactUsed: compact.format(usedTokens),
    compactMax: compact.format(usage.contextWindow),
    contextWindowIsFallback: usage.contextWindowIsFallback,
    estimated: usage.source !== "provider",
    categories: estimatedTotal && usedTokens ? categories.map(([id, label], index) => ({
      id, label,
      percent: ((tenths[index] ?? 0) / 10).toFixed(1),
      width: (counts[index] ?? 0) / estimatedTotal * fillPercent
    })) : [],
    cacheHitRate: usage.cacheHitRate === undefined || !Number.isFinite(usage.cacheHitRate)
      ? "未提供"
      : `${(Math.min(1, Math.max(0, usage.cacheHitRate)) * 100).toFixed(1)}%`
  };
}

export function formatCacheHitRate(rate: number | undefined): string {
  if (rate === undefined) return "—";
  return `${String(Math.round(Math.min(1, Math.max(0, rate)) * 100))}%`;
}

function formatUsd(value: number): string {
  return `$${value.toFixed(value >= 0.01 ? 2 : 6)}`;
}
