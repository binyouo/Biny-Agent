/** 能力菜单外部展示用的选择数量与状态标识计算。 */
import type { AgentCapabilitySelection, CapabilitySelectionValue } from "../../../../../agent/capabilitySelection.js";
import type { DesktopCapabilityDefaults } from "../../../../protocol.js";

function explicitNames(value: CapabilitySelectionValue): string[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

export function explicitCapabilityCount(selection: AgentCapabilitySelection): number {
  return (explicitNames(selection.tools)?.length ?? 0) + (explicitNames(selection.skills)?.length ?? 0);
}

function normalizedDefault(value: DesktopCapabilityDefaults["tools"]): CapabilitySelectionValue {
  return value === "none" ? [] : value;
}

function selectionMatchesDefault(current: CapabilitySelectionValue, fallback: CapabilitySelectionValue): boolean {
  if (Array.isArray(current) && Array.isArray(fallback)) return current.length === 0 && fallback.length === 0;
  return current === fallback;
}

/** 只要工具或技能偏离默认值（含“不使用”与“全部”），就返回清晰角标文本，避免静默关闭工具无提示。 */
export function capabilitySelectionBadge(
  selection: AgentCapabilitySelection,
  defaults: DesktopCapabilityDefaults
): string | undefined {
  const count = explicitCapabilityCount(selection);
  if (count > 0) return String(count);
  const toolsChanged = !selectionMatchesDefault(selection.tools, normalizedDefault(defaults.tools));
  const skillsChanged = !selectionMatchesDefault(selection.skills, normalizedDefault(defaults.skills));
  if (!toolsChanged && !skillsChanged) return undefined;
  const toolsOff = Array.isArray(selection.tools) && selection.tools.length === 0;
  const skillsOff = Array.isArray(selection.skills) && selection.skills.length === 0;
  if ((toolsChanged && toolsOff) || (skillsChanged && skillsOff)) return "关";
  if ((toolsChanged && selection.tools === "all") || (skillsChanged && selection.skills === "all")) return "全";
  return "自定义";
}
