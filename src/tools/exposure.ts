import type { Tool, ToolExposure } from "./types.js";

export function getToolExposure(tool: Pick<Tool, "exposure">): ToolExposure {
  return tool.exposure ?? "direct";
}

export function isToolModelVisible(tool: Pick<Tool, "exposure">): boolean {
  const exposure = getToolExposure(tool);
  return exposure !== "hidden" && exposure !== "codemode";
}

export function isToolModelVisibleInMode(tool: Pick<Tool, "name" | "exposure">, mode: "direct" | "code_mode"): boolean {
  return isToolModelVisible(tool) && (mode !== "code_mode" || tool.name !== "ToolSearch");
}

export function isToolScriptCallable(tool: Pick<Tool, "exposure">, selected: boolean): boolean {
  switch (getToolExposure(tool)) {
    case "direct": return selected;
    case "codemode":
    case "deferred": return true;
    case "model-only":
    case "hidden": return false;
  }
}
