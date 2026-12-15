import { z } from "zod";
export const capabilitySelectionModeSchema = z.enum(["auto", "all", "none"]);
const capabilityNamesSchema = z.array(z.string().trim().min(1).max(240));
const customCapabilityNamesSchema = capabilityNamesSchema.max(512);
export const capabilitySelectionValueSchema = z.union([capabilitySelectionModeSchema, customCapabilityNamesSchema]);
export const agentCapabilitySelectionSchema = z.object({
  tools: capabilitySelectionValueSchema,
  skills: capabilitySelectionValueSchema
}).strict();

export const resolvedCapabilitySelectionSchema = agentCapabilitySelectionSchema.extend({
  tools: z.union([capabilitySelectionModeSchema, capabilityNamesSchema]),
  skills: z.union([capabilitySelectionModeSchema, capabilityNamesSchema])
});

/**
 * 会话保存的工具选择：工具名单、菜单里开启的 MCP 服务器与列表布局，随会话持续生效直到用户再改。
 * 技能手选只作用于下一轮回复，不在此保存。
 */
export const sessionToolSelectionSchema = z.object({
  tools: capabilitySelectionValueSchema,
  mcpServers: z.array(z.string().trim().min(1).max(240)).max(256),
  layout: z.enum(["list", "grid"]).optional()
}).strict();

export type SessionToolSelection = z.infer<typeof sessionToolSelectionSchema>;
export type CapabilitySelectionMode = z.infer<typeof capabilitySelectionModeSchema>;
export type CapabilitySelectionValue = z.infer<typeof capabilitySelectionValueSchema>;
export type AgentCapabilitySelection = z.infer<typeof agentCapabilitySelectionSchema>;

const toolCompanions = new Map<string, readonly string[]>([
  ["Bash", ["ProcessStatus", "KillShell"]],
  ["Task", ["TaskStatus"]],
  ["WebSearch", ["WebFetch"]],
  ["WebFetch", ["WebSearch"]],
  ["WidgetRenderer", ["WidgetReadme"]]
]);

export function completeToolSelection(names: Iterable<string>, availableNames: ReadonlySet<string>): Set<string> {
  const selected = new Set([...names].filter((name) => availableNames.has(name)));
  for (const name of selected) {
    for (const companion of toolCompanions.get(name) ?? []) {
      if (availableNames.has(companion)) selected.add(companion);
    }
  }
  return selected;
}

export function resolveCapabilityNames(
  selection: CapabilitySelectionValue | undefined,
  defaultSelection: CapabilitySelectionMode = "auto",
  availableNames: readonly string[]
): ReadonlySet<string> | undefined {
  const chosen = selection ?? defaultSelection;
  if (chosen === "auto" || chosen === "all") return undefined;
  if (chosen === "none") return new Set();
  const available = new Set(availableNames);
  return new Set(chosen.filter((name) => available.has(name)));
}
