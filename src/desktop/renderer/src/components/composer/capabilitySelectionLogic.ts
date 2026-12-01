import type { CapabilitySelectionValue } from "../../../../../agent/capabilitySelection.js";

export function applyCapabilityNames(value: CapabilitySelectionValue, names: string[], allNames: string[], add: boolean): CapabilitySelectionValue {
  const base = value === "all" ? allNames : value === "auto" || value === "none" ? [] : value;
  const next = new Set(base);
  for (const name of names) {
    if (add) next.add(name);
    else next.delete(name);
  }
  if (next.size === 0 && value !== "none") return "auto";
  return allNames.filter((candidate) => next.has(candidate));
}

export function toggleCapabilityName(value: CapabilitySelectionValue, name: string, allNames: string[]): CapabilitySelectionValue {
  const selected = value === "all" || (Array.isArray(value) && value.includes(name));
  return applyCapabilityNames(value, [name], allNames, !selected);
}
