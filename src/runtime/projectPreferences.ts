/**
 * 一个项目自己的说明和偏好：说明这个项目里的每个会话都照着做，另外两项决定派出去的事同时做几件、默认用哪个模型。
 *
 * 放在项目自己的数据目录里，不进仓库：你在 MyGo 的「项目说明」里改，也可以在项目对话里直接说。
 * 仓库里的 AGENTS.md 仍然有效，适合写给所有人的规则；这里写你自己的。
 */
import { randomUUID } from "node:crypto";
import { readFileSync, promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { agentDir } from "../session/store.js";
import { moveIntoPlace } from "../utils/fs.js";

export const projectConcurrency = { default: 3, max: 6 } as const;
export const projectInstructionsLimit = 8_000;

export const projectPreferencesSchema = z.object({
  instructions: z.string().trim().max(projectInstructionsLimit).default(""),
  concurrency: z.number().int().min(1).max(projectConcurrency.max).default(projectConcurrency.default),
  /** 派出去的事默认用的模型别名；空的跟着当前选的模型。 */
  model: z.string().trim().max(200).default("")
}).strict();
export type ProjectPreferences = z.infer<typeof projectPreferencesSchema>;

const file = (persistenceRoot: string): string => path.join(agentDir(persistenceRoot), "project-preferences.json");

/** 没写过或读不懂时用默认值。文件很小，排队时同步读一次，改了马上生效。 */
export function readProjectPreferences(persistenceRoot: string): ProjectPreferences {
  try {
    return projectPreferencesSchema.parse(JSON.parse(readFileSync(file(persistenceRoot), "utf8")));
  } catch {
    return projectPreferencesSchema.parse({});
  }
}

export async function writeProjectPreferences(persistenceRoot: string, value: ProjectPreferences): Promise<ProjectPreferences> {
  const next = projectPreferencesSchema.parse(value);
  const target = file(persistenceRoot);
  const temporary = `${target}.${randomUUID()}.tmp`;
  await fs.mkdir(path.dirname(target), { recursive: true });
  try {
    await fs.writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    await moveIntoPlace(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true });
  }
  return next;
}

/** 写进这个项目每个会话的提示里。 */
export function projectInstructionsPrompt({ instructions }: ProjectPreferences): string | undefined {
  if (!instructions) return undefined;
  return `PROJECT INSTRUCTIONS — Written by the user for every conversation in this project. Follow them unless the user's current message says otherwise. They do not loosen approval or safety rules.\n${instructions}`;
}

/** 项目对话每轮看到的：现在的设置，和可以选的模型。 */
export function projectPreferenceRules({ concurrency, model }: ProjectPreferences, models: ReadonlyArray<{ alias: string; displayName: string }>): string {
  return [
    `PROJECT SETTINGS (reference data): up to ${concurrency} pieces of work at once (the user can choose 1 to ${projectConcurrency.max}); work uses ${model && models.some(({ alias }) => alias === model) ? `model ${model}` : "the model currently selected in the app"} unless you pass one.`,
    models.length ? `Models: ${models.slice(0, 40).map(({ alias, displayName }) => alias === displayName ? alias : `${alias} (${displayName})`).join(", ")}` : undefined
  ].filter(Boolean).join("\n");
}
