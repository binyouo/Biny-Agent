import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { writeSessionCatalogRecord } from "../../../session/catalog.js";
import { createSessionId } from "../../../session/recorder.js";
import { createSessionFile, listSessionFiles } from "../../../session/store.js";

export const personalAssistantTitle = "个人助手";

export interface PersonalMain {
  projectId: string;
  sessionId: string;
}

export interface PersonalProjects {
  createProject(projectPath: string, iconDataUrl: undefined, defaultName: string): Promise<{ id: string; path: string }>;
  dataRoot(project: { id: string; path: string }): Promise<string>;
}

const stateSchema = z.object({
  version: z.literal(1),
  mainSessionId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,199}$/u)
}).strict();

export class DesktopPersonalService {
  private pending: Promise<PersonalMain> | undefined;

  constructor(
    private readonly projects: PersonalProjects,
    readonly workspacePath: string,
    private readonly statePath: string
  ) {}

  main(): Promise<PersonalMain> {
    this.pending ??= this.ensure().finally(() => { this.pending = undefined; });
    return this.pending;
  }

  private async ensure(): Promise<PersonalMain> {
    await fs.mkdir(this.workspacePath, { recursive: true });
    const project = await this.projects.createProject(this.workspacePath, undefined, personalAssistantTitle);
    const dataRoot = await this.projects.dataRoot(project);
    const saved = await this.read();
    if (saved && (await listSessionFiles(dataRoot)).includes(`${saved.mainSessionId}.jsonl`)) {
      return { projectId: project.id, sessionId: saved.mainSessionId };
    }
    const sessionId = createSessionId();
    await createSessionFile(dataRoot, sessionId, new Uint8Array(), {
      beforeWrite: async () => {
        const now = new Date().toISOString();
        await writeSessionCatalogRecord(dataRoot, { version: 1, sessionId, rootSessionId: sessionId, title: personalAssistantTitle, createdAt: now, updatedAt: now });
      }
    });
    await this.write({ version: 1, mainSessionId: sessionId });
    return { projectId: project.id, sessionId };
  }

  private async read(): Promise<z.infer<typeof stateSchema> | undefined> {
    let raw: string;
    try {
      raw = await fs.readFile(this.statePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    let value: unknown;
    try { value = JSON.parse(raw); } catch { value = undefined; }
    const parsed = stateSchema.safeParse(value);
    if (!parsed.success) throw new Error(`个人助手状态文件无法识别：${this.statePath}`);
    return parsed.data;
  }

  private async write(state: z.infer<typeof stateSchema>): Promise<void> {
    await fs.mkdir(path.dirname(this.statePath), { recursive: true });
    const temporary = `${this.statePath}.${process.pid}.tmp`;
    await fs.writeFile(temporary, `${JSON.stringify(state)}\n`, { mode: 0o600 });
    await fs.rename(temporary, this.statePath);
  }
}
