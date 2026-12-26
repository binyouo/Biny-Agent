import type { DesktopSkillCatalogEntry, DesktopToolCatalogEntry } from "../../../../protocol.js";

import { isToolUserSelectable, toolPresentation, type ToolCapabilityGroup } from "../../../../../tools/presentation.js";

/** 菜单里的内置工具分组与顺序。其他内置、插件和技能工具不单列，自动模式或工具搜索仍可使用。 */
export const MENU_TOOL_GROUPS: ReadonlyArray<{ id: ToolCapabilityGroup; label: string; icon: "globe" | "folder-open" | "terminal" | "list-todo" }> = [
  { id: "web", label: "网络与搜索", icon: "globe" },
  { id: "workspace", label: "项目与文件", icon: "folder-open" },
  { id: "shell", label: "Shell 与进程", icon: "terminal" },
  { id: "planning", label: "规划与指令", icon: "list-todo" }
];
const MENU_GROUP_IDS = new Set(MENU_TOOL_GROUPS.map((group) => group.id));

/** 内置工具按分组出现在菜单中；MCP 工具随会话开启的服务器单独成组。 */
export function shouldShowToolInCapabilityMenu(tool: Pick<DesktopToolCatalogEntry, "name" | "source" | "exposure">): boolean {
  if (tool.source === "mcp" || !isToolUserSelectable(tool)) return false;
  const group = toolPresentation(tool.name)?.group;
  return group !== undefined && MENU_GROUP_IDS.has(group);
}

/** 会话开启的 MCP 服务器提供的、可在菜单中逐个选择的工具。 */
export function isSelectableMcpTool(tool: Pick<DesktopToolCatalogEntry, "name" | "source" | "exposure" | "namespace">, server?: string): boolean {
  return tool.source === "mcp" && isToolUserSelectable(tool) && tool.namespace !== undefined && (server === undefined || tool.namespace.name === server);
}

const TOOL_ORDER = [
  "Glob", "Grep", "Read", "Edit", "Write", "apply_patch",
  "Bash", "ProcessStatus", "KillShell",
  "BrowserOpen", "BrowserRead", "BrowserListEnvironments", "BrowserReadDom", "BrowserClick", "BrowserType", "BrowserPress", "BrowserSelectOption", "BrowserSetChecked", "BrowserScroll", "BrowserWait", "BrowserBack", "BrowserForward", "BrowserReload", "BrowserUpload", "BrowserDownload", "BrowserExport",
  "ChromeRelayStatus", "ChromeRelayListTabs", "ChromeRelayOpen", "ChromeRelaySelectTab", "ChromeRelayClose", "ChromeRelayNavigate", "ChromeRelayRead", "ChromeRelayClick", "ChromeRelayHover", "ChromeRelayType", "ChromeRelayPress", "ChromeRelaySelectOption", "ChromeRelayDrag", "ChromeRelayScroll", "ChromeRelayWait", "ChromeRelayBack", "ChromeRelayForward", "ChromeRelayReload", "ChromeRelayUpload", "ChromeRelayDownload", "ChromeRelayConsole", "ChromeRelayDialog",
  "WebFetch", "WebSearch",
  "Task", "Skill", "WidgetRenderer"
];
const TOOL_ORDER_INDEX = new Map(TOOL_ORDER.map((name, index) => [name, index]));

export function compareCapabilityTools(left: Pick<DesktopToolCatalogEntry, "name">, right: Pick<DesktopToolCatalogEntry, "name">): number {
  const leftIndex = TOOL_ORDER_INDEX.get(left.name);
  const rightIndex = TOOL_ORDER_INDEX.get(right.name);
  if (leftIndex !== undefined || rightIndex !== undefined) {
    return (leftIndex ?? Number.MAX_SAFE_INTEGER) - (rightIndex ?? Number.MAX_SAFE_INTEGER);
  }
  return left.name.localeCompare(right.name);
}

export type SkillCapabilityGroupId = "bundled" | "personal" | "claudeCode" | "codex" | "marketplace" | "project" | "external";

/** Skill 分区顺序固定；没有条目的分区不会渲染。 */
export const SKILL_CAPABILITY_GROUPS: ReadonlyArray<{ id: SkillCapabilityGroupId; label: string; icon: "package" | "person" | "terminal" | "store" | "folder-git" | "wand" }> = [
  { id: "bundled", label: "内置技能", icon: "package" },
  { id: "personal", label: "个人技能", icon: "person" },
  { id: "claudeCode", label: "Claude Code 技能", icon: "terminal" },
  { id: "codex", label: "Codex CLI 技能", icon: "terminal" },
  { id: "marketplace", label: "应用商店技能", icon: "store" },
  { id: "project", label: "项目技能", icon: "folder-git" },
  { id: "external", label: "外部 Agent 技能", icon: "wand" }
];

export function skillCapabilityGroupId(skill: Pick<DesktopSkillCatalogEntry, "scope" | "source" | "engine">): SkillCapabilityGroupId {
  if (skill.scope === "builtin" || skill.source === "builtin") return "bundled";
  if (skill.scope === "project") return "project";
  if (skill.source === "agents") {
    if (skill.engine === "claude") return "claudeCode";
    if (skill.engine === "codex") return "codex";
    return "external";
  }
  return skill.scope === "global" ? "personal" : "external";
}

export function compareCapabilitySkills(left: Pick<DesktopSkillCatalogEntry, "name" | "ref" | "id">, right: Pick<DesktopSkillCatalogEntry, "name" | "ref" | "id">): number {
  return left.name.localeCompare(right.name) || left.ref.localeCompare(right.ref) || left.id.localeCompare(right.id);
}

/** 菜单中可选的全部工具：四组内置工具在前，会话开启的 MCP 服务器的工具按服务器顺序在后。 */
export function menuToolNames(tools: readonly DesktopToolCatalogEntry[], mcpServers: readonly string[]): string[] {
  const builtin = tools.filter(shouldShowToolInCapabilityMenu).sort(compareCapabilityTools).map((tool) => tool.name);
  const mcp = mcpServers.flatMap((server) => tools.filter((tool) => isSelectableMcpTool(tool, server)).map((tool) => tool.name).sort());
  return [...builtin, ...mcp];
}
