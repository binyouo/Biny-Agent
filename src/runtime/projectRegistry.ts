/**
 * 项目清单：Desktop 把侧栏里的项目写成一份副本，各项目的 Host 和命令行据此按名字找到项目。
 *
 * 清单的主人始终是 Desktop 的状态文件；这里只有找项目和启动它的 Host 要用的几个字段。
 */
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { personalStateDir } from "./personalMain.js";

const projectSchema = z.object({
  id: z.string().min(1).max(200),
  name: z.string().min(1).max(400),
  /** 项目目录，同时是它的数据根。 */
  path: z.string().min(1).refine(value => path.isAbsolute(value)),
  attachmentRoot: z.string().optional()
}).strict();
const registrySchema = z.object({ version: z.literal(1), projects: z.array(projectSchema) }).strict();

export type RegisteredProject = z.infer<typeof projectSchema>;

const registryPath = (): string => path.join(personalStateDir(), "projects.json");

/** Desktop 写入：内容没变不改写。 */
export async function writeProjectRegistry(projects: readonly RegisteredProject[]): Promise<void> {
  const content = `${JSON.stringify(registrySchema.parse({ version: 1, projects }))}\n`;
  const target = registryPath();
  if (await fs.readFile(target, "utf8").catch(() => "") === content) return;
  await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, content, { mode: 0o600, flag: "wx" });
    await fs.rename(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

/** 还没打开过 Desktop 时为空；文件损坏时报错，不能当成没有项目。 */
export async function readProjectRegistry(): Promise<RegisteredProject[]> {
  let raw: string;
  try {
    raw = await fs.readFile(registryPath(), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  let value: unknown;
  try { value = JSON.parse(raw); } catch { value = undefined; }
  const parsed = registrySchema.safeParse(value);
  if (!parsed.success) throw new Error("The project list cannot be read; reopen Biny Desktop to rebuild it.");
  return parsed.data.projects;
}

/**
 * 按 id、路径或名字找项目：完全一致的优先，其次是唯一包含这个名字的。
 * 找不到或有几个都对得上时报错并列出候选，由对话里决定要不要问用户。
 */
export function resolveRegisteredProject(projects: readonly RegisteredProject[], reference: string): RegisteredProject {
  const wanted = reference.trim();
  if (!wanted) throw new Error("Specify a project.");
  const byId = projects.find(project => project.id === wanted || project.path === path.resolve(wanted));
  if (byId) return byId;
  const folded = wanted.toLocaleLowerCase();
  const names = (project: RegisteredProject): string[] => [project.name, path.basename(project.path)].map(name => name.toLocaleLowerCase());
  const exact = projects.filter(project => names(project).includes(folded));
  const matches = exact.length ? exact : projects.filter(project => names(project).some(name => name.includes(folded)));
  if (matches.length === 1) return matches[0]!;
  const describe = (items: readonly RegisteredProject[]): string => items.map(project => `"${project.name}" (id ${project.id}, ${project.path})`).join("; ");
  if (matches.length) throw new Error(`"${wanted}" matches several projects: ${describe(matches)}. Use the id of the right one, or ask the user which they mean.`);
  throw new Error(projects.length
    ? `No project is called "${wanted}". The user's projects: ${describe(projects)}.`
    : "No projects are registered yet; the user has to open one in Biny Desktop first.");
}
