import { projectThinkingSelectionToModel } from "../ai/capabilities.js";
import type { ReasoningEffort, ThinkingLevelMap } from "../config/schema.js";

export type ThinkingSelection = "off" | ReasoningEffort;

export interface ModelThinkingSelectionSource {
  efforts: readonly ReasoningEffort[];
  thinkingLevelMap: ThinkingLevelMap;
}

export function thinkingLabel(value: ThinkingSelection): string {
  return value;
}

export function modelThinkingSelections(model: ModelThinkingSelectionSource): ThinkingSelection[] {
  return [
    ...(model.thinkingLevelMap.off !== undefined && model.thinkingLevelMap.off !== null ? ["off" as const] : []),
    ...model.efforts
  ];
}

export function thinkingSelectionForModel(
  current: ThinkingSelection,
  model: Pick<ModelThinkingSelectionSource, "efforts"> & { defaultThinking: ThinkingSelection; thinkingLevelMap?: ThinkingLevelMap }
): ThinkingSelection | undefined {
  if (!model.efforts.length) return undefined;
  if (current === "off" && model.thinkingLevelMap?.off !== undefined && model.thinkingLevelMap.off !== null) return "off";
  if (model.efforts.includes(current as ReasoningEffort)) return current;
  if (current !== "off" && model.thinkingLevelMap) {
    const equivalent = projectThinkingSelectionToModel(model.thinkingLevelMap, model.efforts, current);
    if (equivalent) return equivalent;
  }
  return model.defaultThinking;
}
