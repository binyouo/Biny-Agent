import type { ModelChoice } from "../../../../llm/ModelManager.js";

export interface ModelCapabilities {
  vision: boolean;
  tools: boolean;
  reasoning: boolean;
  contextWindow?: number;
}

export function modelChoiceCapabilities(model: ModelChoice): ModelCapabilities {
  const capabilities = model.capabilities;
  return {
    vision: capabilities?.vision === true,
    tools: model.supportsTools !== false && capabilities?.tools !== false,
    reasoning: capabilities?.reasoning === true || model.efforts.length > 0,
    contextWindow: model.contextWindowIsFallback === true ? undefined : model.contextWindow
  };
}
