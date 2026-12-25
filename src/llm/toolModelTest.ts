import { z } from "zod";
import type { AgentModel } from "../agent/core/types.js";
import type { ModelAliasConfig } from "../config/schema.js";
import { generateNativeText, parseNativeJson } from "./nativeJson.js";

const testTimeoutMs = 90_000;
const responseSchema = z.object({ tools: z.array(z.string()) });
const testTools = [
  { name: "Bash", description: "运行命令并返回输出" },
  { name: "Glob", description: "按通配符查找文件和文件夹" },
  { name: "WebSearch", description: "搜索互联网" },
  { name: "ComputerObserve", description: "查看桌面应用的画面" }
];
/** 数文件夹用命令或查找都对，考察的是能不能想到用工具，不是挑中某一个。 */
const acceptedTools = new Set(["Bash", "Glob"]);

export interface ToolModelTestResult {
  ok: boolean;
  message: string;
  model: string;
  latencyMs?: number;
  tools?: string[];
  inputPerMillionTokens?: number;
  outputPerMillionTokens?: number;
  /** slow 会拖慢每轮回复，unusable 慢到不适合后台任务，expensive 单价偏高。 */
  concern?: "slow" | "unusable" | "expensive";
}

/** 用真实的选工具请求检查工具模型，比只确认能连上更接近它的日常工作。 */
export async function testToolModel(model: AgentModel, pricing: ModelAliasConfig["pricing"]): Promise<ToolModelTestResult> {
  const startedAt = Date.now();
  const result = await generateNativeText(model, [{ role: "user", content: "~/Downloads 下有多少文件夹" }], {
    systemPrompt: [
      "根据用户请求选择需要的工具。只输出 JSON：{\"tools\":[工具名称]}。不需要工具时返回空数组，不输出目录里没有的名称。",
      `工具目录：${JSON.stringify(testTools)}`
    ].join("\n"),
    maxOutputTokens: 2048, reasoning: "off", timeoutMs: testTimeoutMs, maxRetries: 0
  });
  const latencyMs = Date.now() - startedAt;
  const facts = { model: model.modelId, latencyMs, inputPerMillionTokens: pricing?.inputPerMillionTokens, outputPerMillionTokens: pricing?.outputPerMillionTokens };
  let tools: string[];
  try { tools = responseSchema.parse(parseNativeJson(result.text)).tools; }
  catch { return { ...facts, ok: false, message: "模型没有按要求返回 JSON，请换一个模型。" }; }
  if (!tools.some((name) => acceptedTools.has(name))) {
    return { ...facts, ok: false, tools, message: "模型没有选对工具，请换一个能力更强的模型。" };
  }
  return { ...facts, ok: true, tools, message: "测试通过", concern: concernOf(latencyMs, pricing) };
}

export function concernOf(latencyMs: number, pricing: ModelAliasConfig["pricing"]): ToolModelTestResult["concern"] {
  if (latencyMs > 5_000) return "unusable";
  if ((pricing?.inputPerMillionTokens ?? 0) > 0.8 || (pricing?.outputPerMillionTokens ?? 0) > 4) return "expensive";
  return latencyMs > 2_000 ? "slow" : undefined;
}
