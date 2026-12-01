/**
 * 个人助手：一条不属于任何用户项目的固定主对话，手机主页与 Mac 侧栏入口共用。
 * 主对话放在桌面数据目录下的专用工作区里，会话本身仍走普通项目会话链路，写入由该项目的 Host 仲裁。
 */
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
  /** 同一路径重复登记时沿用原项目 id 与名称。 */
  createProject(projectPath: string, iconDataUrl: undefined, defaultName: string): Promise<{ id: string; path: string }>;
  dataRoot(project: { id: string; path: string }): Promise<string>;
}

const stateSchema = z.object({
  version: z.literal(1),
  mainSessionId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,199}$/u)
}).strict();

export class DesktopPersonalService {
  private pending: Promise<PersonalMain> | undefined;

  /**
   * @param workspacePath 个人助手工作区；助手生成的文件也落在这里。
   * @param statePath 主对话指针；放在工作区之外，避免被工作区里的工具改写。
   */
  constructor(
    private readonly projects: PersonalProjects,
    readonly workspacePath: string,
    private readonly statePath: string
  ) {}

  /** 返回主对话，首次调用时创建工作区与空会话。手机与桌面同时首次进入时共用同一次创建。 */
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
    // 主对话被删除或从未创建：新建一条空会话。空文件是合法的会话起点，
    // 桌面端能直接打开，Host 也会把它当作已有会话恢复，而不是另起一个随机 id。
    // 空会话没有可汇总的事件，目录记录必须在文件出现前写好，列表和标题才能找到它。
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
    // 指针损坏时不静默新建，否则原主对话会被悄悄换掉。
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
