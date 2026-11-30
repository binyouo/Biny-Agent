import type { ModelChoice } from "../../../../llm/ModelManager.js";

/** 模型能力徽标的数据口径；聊天模型面板、设置模型选择与服务商模型列表共用。 */
export interface ModelCapabilities {
  vision: boolean;
  tools: boolean;
  reasoning: boolean;
  /** 只放服务商声明的真实窗口；回退估值不能伪装成声明值。 */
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
