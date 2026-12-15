/** 能力按钮与页签上的已选数量：自动按 0 计，0 时不显示。 */
import type { CapabilitySelectionValue } from "../../../../../agent/capabilitySelection.js";

function selectedCount(value: CapabilitySelectionValue, allNames: readonly string[]): number {
  if (value === "all") return allNames.length;
  return Array.isArray(value) ? value.length : 0;
}

/** 工具计数 = 已选工具 + 已开启的 MCP 服务器；工具为自动时整体按 0 计。 */
export function toolSelectionCount(tools: CapabilitySelectionValue, mcpServers: readonly string[], allToolNames: readonly string[]): number {
  if (tools === "auto") return 0;
  return selectedCount(tools, allToolNames) + mcpServers.length;
}

export function skillSelectionCount(skills: CapabilitySelectionValue, allSkillNames: readonly string[]): number {
  return selectedCount(skills, allSkillNames);
}
