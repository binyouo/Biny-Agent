import { createHash } from "node:crypto";

export type SkillRefScope = "builtin" | "global" | "project";

export interface SkillRefInput {
  scope: SkillRefScope;
  name: string;
  projectRoot?: string;
  source?: string;
}

export function createSkillRef(input: SkillRefInput): string {
  const normalizedName = normalizeSkillName(input.name);
  const source = input.source === undefined ? "" : `${input.source}:`;
  if (input.scope === "builtin") return `builtin:${normalizedName}`;
  if (input.scope === "global") return `global:${source}${normalizedName}`;
  const projectKey = createHash("sha256").update(input.projectRoot ?? "").digest("hex").slice(0, 16);
  return `project-${projectKey}:${source}${normalizedName}`;
}

export function createSkillId(ref: string): string {
  return createHash("sha256").update(ref).digest("hex").slice(0, 32);
}

export function createProjectSkillKey(projectRoot: string): string {
  return createHash("sha256").update(projectRoot).digest("hex").slice(0, 32);
}

export function normalizeSkillName(name: string): string {
  return name.trim().toLocaleLowerCase();
}
