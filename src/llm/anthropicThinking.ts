import { claudeThinkingMode } from "../ai/capabilities.js";
import type { ReasoningEffort } from "../config/schema.js";

type AnthropicEffort = "low" | "medium" | "high" | "xhigh" | "max";

const ANTHROPIC_EFFORTS = new Set<string>(["low", "medium", "high", "xhigh", "max"]);

function anthropicEffort(modelId: string, effort: ReasoningEffort, native: string | undefined): AnthropicEffort {
  const candidate = native !== undefined && ANTHROPIC_EFFORTS.has(native) ? native : effort === "minimal" ? "low" : effort;
  if (candidate === "xhigh" && /claude-(opus|sonnet)-4[-.]6/.test(modelId.toLowerCase())) return "high";
  return candidate as AnthropicEffort;
}

export function anthropicThinkingOptions(
  modelId: string,
  enabled: boolean,
  effort: ReasoningEffort | undefined,
  nativeEffort: string | undefined,
  budgetTokens: number
): Record<string, unknown> {
  const mode = claudeThinkingMode(modelId);
  if (mode === "budget") {
    return { anthropic: { thinking: enabled ? { type: "enabled", budgetTokens } : { type: "disabled" } } };
  }
  if (enabled) {
    return { anthropic: { thinking: { type: "adaptive", display: "summarized" }, effort: anthropicEffort(modelId, effort ?? "high", nativeEffort) } };
  }
  return mode === "adaptive" ? { anthropic: { thinking: { type: "disabled" } } } : { anthropic: { effort: "low" } };
}
