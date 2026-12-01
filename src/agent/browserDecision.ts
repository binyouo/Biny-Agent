import { z } from "zod";

const option = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/u),
  title: z.string().trim().min(1).max(160),
  detail: z.string().trim().min(1).max(2400),
  preview: z.string().trim().max(12000).optional()
}).strict();
export const decisionSchema = z.object({
  title: z.string().trim().min(1).max(200),
  options: z.array(option).min(2).max(6),
  recommended: z.string().optional()
}).strict().refine(value => {
  const ids = new Set(value.options.map(item => item.id));
  return ids.size === value.options.length && (value.recommended === undefined || ids.has(value.recommended));
});
export type BrowserDecision = z.infer<typeof decisionSchema>;
export interface BrowserDecisionOffer { runId: string; decision: BrowserDecision }

export const decisionPrompt = [
  "When offering concrete alternatives for the user to choose in this Desktop conversation, present 2–6 distinct options in the user's language.",
  "Use PresentChoices if available. Otherwise end your reply with exactly one fenced biny-choices block containing JSON:",
  '{"title":"Question","options":[{"id":"a","title":"Option A","detail":"Benefit and tradeoff"},{"id":"b","title":"Option B","detail":"Benefit and tradeoff"}],"recommended":"a"}.',
  "For visual alternatives you may include a self-contained static SVG string in each option's preview. Wait for the user's selection before implementing.",
  "Use ordinary chat for simple clarifications, factual comparisons and already settled decisions. Never emit example choice blocks when explaining the protocol."
].join("\n");

export function isComparisonRequest(input: string): boolean {
  return /^\/compare(?:\s|$)/iu.test(input.trim()) ||
    /(?:给我|提供|列出|比较|对比|展示|选一下).{0,28}(?:方案|布局|方向|选项)|(?:方案|布局|方向|选项).{0,14}(?:选一下|供我选|让我选)|\b(?:compare (?:the )?(?:options|approaches|layouts)|(?:give|show) me .{0,24}(?:options|alternatives|layouts))\b/iu.test(input);
}

export function decisionFromText(text: string): BrowserDecision | undefined {
  const marker = "```biny-choices";
  const index = text.lastIndexOf(marker);
  if (index < 0 || index !== text.indexOf(marker) || (index > 0 && text[index - 1] !== "\n")) return;
  const block = text.slice(index).trimEnd();
  if (block.length > 100000 || !block.endsWith("\n```")) return;
  try {
    return decisionSchema.safeParse(JSON.parse(block.slice(marker.length, -3))).data;
  } catch { return; }
}

/** 仅在用户明确要选方案时，尝试一次本地格式修复。无法确认选项边界时保留原回复。 */
export function repairDecisionText(text: string): BrowserDecision | undefined {
  if (text.length > 100000) return;
  const json = /^(?:\s*```(?:json|biny-choices)?\s*)?(\{[\s\S]*\})(?:\s*```)?\s*$/u.exec(text);
  if (json) {
    try { return decisionSchema.safeParse(JSON.parse(json[1]!)).data; } catch { return; }
  }
  if (text.includes("```")) return;
  const headings = [...text.matchAll(/^(?:#{1,4}\s+|\*\*)?(?:方案\s*|Option\s+)([A-Fa-f1-6一二三四五六])[：:.、)\s]+([^\n]+)$/gimu)];
  const options = headings.map((match, i) => ({
    id: String(i + 1), title: match[2]!.replace(/\*\*/gu, "").trim(),
    detail: text.slice(match.index! + match[0].length, headings[i + 1]?.index ?? text.length).trim()
  }));
  return decisionSchema.safeParse({ title: "选择方案", options }).data;
}
