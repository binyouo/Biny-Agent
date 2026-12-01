import type { DesktopSkillCatalogEntry, DesktopToolCatalogEntry } from "../../../../protocol.js";

import { isToolUserSelectable } from "../../../../../tools/presentation.js";

export function shouldShowToolInCapabilityMenu(tool: Pick<DesktopToolCatalogEntry, "name" | "source" | "exposure">): boolean {
  return tool.source !== "mcp" && isToolUserSelectable(tool);
}

const TOOL_ORDER = [
  "Glob", "Grep", "Read", "Edit", "Write", "apply_patch",
  "Bash", "ProcessStatus", "KillShell",
  "BrowserOpen", "BrowserRead", "BrowserListEnvironments", "BrowserReadDom", "BrowserClick", "BrowserType", "BrowserPress", "BrowserSelectOption", "BrowserSetChecked", "BrowserScroll", "BrowserWait", "BrowserBack", "BrowserForward", "BrowserReload", "BrowserUpload", "BrowserDownload", "BrowserExport",
  "ChromeRelayStatus", "ChromeRelayListTabs", "ChromeRelayOpen", "ChromeRelayNavigate", "ChromeRelayRead", "ChromeRelayClick", "ChromeRelayType", "ChromeRelayPress", "ChromeRelayScroll", "ChromeRelayWait", "ChromeRelayBack", "ChromeRelayForward", "ChromeRelayUpload", "ChromeRelayDownload",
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

export const SKILL_CAPABILITY_GROUPS: ReadonlyArray<{ id: SkillCapabilityGroupId; label: string; icon: "folder-open" | "person" | "terminal" | "wand" }> = [
  { id: "bundled", label: "内置技能", icon: "wand" },
  { id: "personal", label: "个人技能", icon: "person" },
  { id: "claudeCode", label: "Claude Code 技能", icon: "terminal" },
  { id: "codex", label: "Codex CLI 技能", icon: "terminal" },
  { id: "marketplace", label: "Marketplace 技能", icon: "wand" },
  { id: "project", label: "项目技能", icon: "folder-open" },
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
