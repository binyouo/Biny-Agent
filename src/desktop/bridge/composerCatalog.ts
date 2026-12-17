import { toolDisplayName, toolPresentation } from "../../tools/presentation.js";
import type { DesktopSkillCatalogEntry, DesktopSkillSettings, DesktopToolCatalogEntry } from "../protocol.js";
import {
  compareCapabilitySkills, compareCapabilityTools, isSelectableMcpTool, shouldShowToolInCapabilityMenu, skillCapabilityGroupId
} from "../renderer/src/components/composer/capabilityVisibility.js";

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
        return { name: tool.name, label: tool.name.startsWith(`${server}__`) ? tool.name.slice(server.length + 2) : tool.name, detail: tool.description || "MCP 工具", server };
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
