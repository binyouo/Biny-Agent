import type { SkillRef } from "./skillTypes.js";

export type SkillActivationSource = "default" | "global" | "project";

export interface SkillActivationInput {
  ref: SkillRef;
  globalDefaults?: Readonly<Record<string, boolean>>;
  projectOverrides?: Readonly<Record<string, boolean>>;
}

export interface SkillActivationState {
  enabled: boolean;
  globalEnabled: boolean;
  projectOverride: boolean | undefined;
  source: SkillActivationSource;
}

export function resolveSkillActivation(input: SkillActivationInput): SkillActivationState {
  const globalValue = input.globalDefaults?.[input.ref];
  const projectValue = input.projectOverrides?.[input.ref];
  return {
    enabled: projectValue ?? globalValue ?? true,
    globalEnabled: globalValue ?? true,
    projectOverride: projectValue,
    source: projectValue !== undefined ? "project" : globalValue !== undefined ? "global" : "default"
  };
}
