/**
 * 主对话交给各个项目的任务在桌面端要做的两件事：把项目清单写给各 Host 用；有任务在跑时连上那些项目的 Host，
 * 侧栏里的新会话、授权横幅和通知才会跟着更新。任务本身由项目的 Host 执行，这里断开也不影响它。
 */
import path from "node:path";
import { writeProjectRegistry } from "../../../runtime/projectRegistry.js";
import { isActiveProjectTask, listProjectTasks } from "../../../runtime/projectTasks.js";
import { redactSecrets } from "../../../utils/secrets.js";

export interface DesktopProjectTasksOptions {
  projects(): Array<{ id: string; name: string; path: string; missing?: boolean }>;
  attachmentRoot(projectId: string): string;
  /** 主对话所在的项目；没用过个人助手时为空。 */
  mainProject(): Promise<string | undefined>;
  connect(projectId: string): Promise<void>;
  intervalMs?: number;
}

const retryMs = 30_000;

export class DesktopProjectTasks {
  private timer: ReturnType<typeof setInterval> | undefined;
  private published: string | undefined;
  private publishing: Promise<void> = Promise.resolve();
  private checking = false;
  private readonly retryAt = new Map<string, number>();

  constructor(private readonly options: DesktopProjectTasksOptions) {}

  start(): void {
    this.publish();
    this.timer = setInterval(() => { void this.connectActive(); }, this.options.intervalMs ?? 3_000);
    this.timer.unref?.();
    void this.connectActive();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** 项目增删、改名后调用；内容没变时什么也不做。 */
  publish(): void {
    const projects = this.options.projects().filter(project => !project.missing)
      .map(project => ({ id: project.id, name: project.name, path: path.resolve(project.path), attachmentRoot: this.options.attachmentRoot(project.id) }));
    const content = JSON.stringify(projects);
    if (content === this.published) return;
    this.published = content;
    this.publishing = this.publishing.then(async () => { await writeProjectRegistry(projects); }).catch((error: unknown) => {
      this.published = undefined;
      warn("项目清单没有写下", error);
    });
  }

  async connectActive(now = Date.now()): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      const roots = new Set((await listProjectTasks()).filter(isActiveProjectTask).map(task => path.resolve(task.persistenceRoot)));
      if (!roots.size) return;
      const targets = new Set(this.options.projects().filter(project => !project.missing && roots.has(path.resolve(project.path))).map(project => project.id));
      const main = await this.options.mainProject();
      if (main !== undefined) targets.add(main);
      await Promise.all([...targets].filter(id => (this.retryAt.get(id) ?? 0) <= now).map(async (id) => {
        try {
          await this.options.connect(id);
          this.retryAt.delete(id);
        } catch (error) {
          this.retryAt.set(id, now + retryMs);
          warn("项目任务所在的 Host 连接失败", error);
        }
      }));
    } catch (error) {
      warn("查看项目任务失败", error);
    } finally {
      this.checking = false;
    }
  }
}

function warn(label: string, error: unknown): void {
  console.warn(`[biny] ${label}：${redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 300)}`);
}
