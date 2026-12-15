/** 工具与技能菜单的选择状态转换。 */
import type { CapabilitySelectionValue, SessionToolSelection } from "../../../../../agent/capabilitySelection.js";

/** 「全部 / 不使用」默认值在逐项操作前展开成名单；自动没有名单。 */
function expandedNames(value: CapabilitySelectionValue, allNames: readonly string[]): string[] {
  if (value === "all") return [...allNames];
  if (value === "auto" || value === "none") return [];
  return value;
}

/** 名单按菜单顺序排列；已不在菜单里的旧名称保留在末尾，由 Runtime 按注册目录过滤。 */
function orderedNames(names: ReadonlySet<string>, allNames: readonly string[]): string[] {
  const known = new Set(allNames);
  return [...allNames.filter((name) => names.has(name)), ...[...names].filter((name) => !known.has(name))];
}

/** 批量勾选或取消；结果总是显式名单，取消到空即为「全不选」。 */
export function applyCapabilityNames(value: CapabilitySelectionValue, names: readonly string[], allNames: readonly string[], add: boolean): string[] {
  const next = new Set(expandedNames(value, allNames));
  for (const name of names) {
    if (add) next.add(name);
    else next.delete(name);
  }
  return orderedNames(next, allNames);
}

/** 自动模式下勾选任一项只保留这一项，之后逐项增减。 */
export function toggleCapabilityName(value: CapabilitySelectionValue, name: string, allNames: readonly string[]): string[] {
  if (value === "auto") return [name];
  return applyCapabilityNames(value, [name], allNames, !isCapabilitySelected(value, name));
}

export function isCapabilitySelected(value: CapabilitySelectionValue, name: string): boolean {
  if (value === "all") return true;
  return Array.isArray(value) && value.includes(name);
}

/** 分组勾选状态；自动模式下不显示勾选。 */
export function groupSelectionState(value: CapabilitySelectionValue, names: readonly string[]): "all" | "some" | "none" {
  const selected = names.filter((name) => isCapabilitySelected(value, name)).length;
  if (selected === 0) return "none";
  return selected === names.length ? "all" : "some";
}

/**
 * 开关会话里的 MCP 服务器。关闭时从工具名单移除该服务器的工具；
 * `allToolNames` 是变更前菜单中的全部工具（含该服务器），用于展开「全部」默认值。
 */
export function setMcpServersEnabled(
  selection: SessionToolSelection,
  servers: readonly string[],
  enabled: boolean,
  serverToolNames: readonly string[],
  allToolNames: readonly string[]
): SessionToolSelection {
  const current = new Set(selection.mcpServers);
  for (const server of servers) {
    if (enabled) current.add(server);
    else current.delete(server);
  }
  const tools = enabled || selection.tools === "auto" || selection.tools === "none" || serverToolNames.length === 0
    ? selection.tools
    : applyCapabilityNames(selection.tools, serverToolNames, allToolNames, false);
  return { ...selection, tools, mcpServers: [...current] };
}
