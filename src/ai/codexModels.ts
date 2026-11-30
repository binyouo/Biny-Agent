import type { ThinkingLevelMap } from "../config/schema.js";

export interface OpenAiCodexCatalogModel {
  id: string;
  displayName: string;
  contextWindow: number | undefined;
}

export const openAiCodexThinkingLevelMaps: Readonly<Record<string, ThinkingLevelMap>> = {
  "gpt-5.6-luna": {
    low: "low",
    medium: "medium",
    high: "high",
    xhigh: "xhigh",
    max: "max"
  }
};

export const openAiCodexCatalogModels: readonly OpenAiCodexCatalogModel[] = [
  { id: "gpt-5.6-sol", displayName: "GPT-5.6 Sol", contextWindow: 372_000 },
  { id: "gpt-5.6-terra", displayName: "GPT-5.6 Terra", contextWindow: undefined },
  { id: "gpt-5.6-luna", displayName: "GPT-5.6 Luna", contextWindow: undefined },
  { id: "gpt-5.5", displayName: "GPT-5.5", contextWindow: 272_000 },
  { id: "gpt-5.4", displayName: "GPT-5.4", contextWindow: 272_000 },
  { id: "gpt-5.4-mini", displayName: "GPT-5.4 Mini", contextWindow: 272_000 },
  { id: "gpt-5.3-codex", displayName: "GPT-5.3 Codex", contextWindow: undefined },
  { id: "gpt-5.3-codex-spark", displayName: "GPT-5.3 Codex Spark", contextWindow: undefined }
];
