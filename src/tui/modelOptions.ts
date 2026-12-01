import { modelThinkingSelections, thinkingLabel, thinkingSelectionForModel, type ThinkingSelection } from "../llm/modelThinking.js";
import type { ModelChoice } from "../llm/ModelRegistry.js";

export interface ModelThinkingOption {
  value: ThinkingSelection;
  label: string;
}

export function modelThinkingOptions(model: Pick<ModelChoice, "efforts" | "thinkingLevelMap">): ModelThinkingOption[] {
  return modelThinkingSelections(model).map((value) => ({
    value,
    label: thinkingLabel(value)
  }));
}

export function selectedThinkingForModel(
  currentModelAlias: string,
  currentThinking: ThinkingSelection,
  model: Pick<ModelChoice, "alias" | "defaultThinking" | "efforts" | "thinkingLevelMap">
): ThinkingSelection {
  if (currentModelAlias === model.alias) return currentThinking;
  return thinkingSelectionForModel(currentThinking, model) ?? model.defaultThinking;
}
