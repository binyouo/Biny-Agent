import { toolDisplayName, toolPresentation } from "../../tools/presentation.js";
import type { DesktopSkillCatalogEntry, DesktopSkillSettings, DesktopToolCatalogEntry } from "../protocol.js";
import {
  compareCapabilitySkills, compareCapabilityTools, isSelectableMcpTool, shouldShowToolInCapabilityMenu, skillCapabilityGroupId
} from "../renderer/src/components/composer/capabilityVisibility.js";

function mcpToolLabel(name: string, server: string): string {
  if (!server) return name;
  if (name.startsWith(`${server}__`)) return name.slice(server.length + 2);
  if (name.startsWith(`mcp__${server}__`)) return name.slice(`mcp__${server}__`.length);
  const serverPart = server.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  if (serverPart && name.startsWith(`mcp_${serverPart}_`)) return name.slice(`mcp_${serverPart}_`.length);
  if (serverPart && name.startsWith(`mcp__${serverPart}_`)) {
    return name.slice(`mcp__${serverPart}_`.length).replace(/_[0-9a-f]{16}$/i, "");
  }
  return name;
}

/** 输入区能力菜单和技能补全需要的目录，已按菜单顺序排好；选择状态由界面保存。 */
export function composerCatalog(tools: readonly DesktopToolCatalogEntry[], skills: readonly DesktopSkillCatalogEntry[], settings: DesktopSkillSettings): unknown {
  const disabled = new Set(settings.activations.filter((activation) => !activation.enabled).map((activation) => activation.id));
  return {
    tools: [
      ...tools.filter(shouldShowToolInCapabilityMenu).sort(compareCapabilityTools).map((tool) => {
        const presentation = toolPresentation(tool.name);
        return { name: tool.name, label: toolDisplayName(tool.name), detail: presentation?.detail ?? tool.description, group: presentation?.group };
      }),
      ...tools.filter((tool) => isSelectableMcpTool(tool)).sort((left, right) => left.name.localeCompare(right.name)).map((tool) => {
        const server = tool.namespace?.name ?? "";
        return { name: tool.name, label: mcpToolLabel(tool.name, server), detail: tool.description || "MCP 工具", server };
      })
    ],
    skills: skills.filter((skill) => !disabled.has(skill.id)).sort(compareCapabilitySkills).map((skill) => {
      const license = skill.frontmatter.license;
      return {
        ref: skill.ref, name: skill.name, description: skill.description, group: skillCapabilityGroupId(skill),
        badge: typeof license === "string" && license.length <= 15 ? license : undefined
      };
    })
  };
}
