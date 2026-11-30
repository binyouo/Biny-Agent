/**
 * Claude 思考参数：按模型代际选择请求形状。
 *
 * - 4.6 及之后（含 5.x、Fable、Mythos）使用自适应思考 `{type: "adaptive"}`，深度由 effort 控制；
 *   4.7 起 `budget_tokens` 直接返回 400。
 * - Opus 5.5、Sonnet 5.5、Fable、Mythos 拒绝 `{type: "disabled"}`：关闭时不发送 thinking，
 *   把 effort 降到 low，思考仍会进行但尽量少。
 * - 4.5 及更早的模型（Haiku 4.5 等）与非 Claude 的 Anthropic 兼容模型保留 budget_tokens。
 *
 * AI SDK 自带的模型表没有覆盖 Haiku 5.5、Mythos，也不知道哪些模型拒绝 disabled，因此这里自行判断。
 */
import { claudeThinkingMode } from "../ai/capabilities.js";
import type { ReasoningEffort } from "../config/schema.js";

type AnthropicEffort = "low" | "medium" | "high" | "xhigh" | "max";

const ANTHROPIC_EFFORTS = new Set<string>(["low", "medium", "high", "xhigh", "max"]);

/** 4.6 没有 xhigh 档；其余自适应模型支持 low 到 max 全部档位。 */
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
    // 新模型默认不返回思考文本；summarized 让界面能展示推理摘要。
    return { anthropic: { thinking: { type: "adaptive", display: "summarized" }, effort: anthropicEffort(modelId, effort ?? "high", nativeEffort) } };
  }
  return mode === "adaptive" ? { anthropic: { thinking: { type: "disabled" } } } : { anthropic: { effort: "low" } };
}
