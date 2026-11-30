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
