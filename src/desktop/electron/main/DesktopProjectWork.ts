/**
 * 项目对话和项目里的事（MyGo）：你手动新建项目时建好它的固定对话，打开目录不会自动建；进展直接读项目数据目录里的记录，
 * 补充要求、停下、收下和合并交给这个项目的 Host。
 */
import { promises as fs } from "node:fs";
import type { DesktopAttachment, DesktopProject } from "../../protocol.js";
import { attentionKey, listProjectWork, nextRelay, projectWorkActive, watchesPullRequest, type ProjectWork } from "../../../runtime/projectWork.js";
import type { PullRequestNote } from "../../../runtime/projectPullRequest.js";
import { readProjectMain, readProjectMainPointer, removeProjectMainPointer, writeProjectMainPointer } from "../../../runtime/projectMain.js";
import { readProjectPreferences, writeProjectPreferences, type ProjectPreferences } from "../../../runtime/projectPreferences.js";
import { readSessionCatalogRecord, updateSessionCatalogMetadata, writeSessionCatalogRecord } from "../../../session/catalog.js";
import { createSessionId } from "../../../session/recorder.js";
import { createSessionFile, ensureAgentDirs, sessionFilePath } from "../../../session/store.js";
import { redactSecrets } from "../../../utils/secrets.js";

export type ProjectWorkAction = "stop" | "accept" | "merge" | "handle";

/** 侧栏里一个项目那一行要显示的内容。 */
export interface DesktopProjectWorkSummary {
  projectId: string;
  /** 项目的名字；没有就是还没新建成项目，只是一个目录。 */
  name?: string;
  pinned?: boolean;
  mainSessionId?: string;
  /** 正在做和排队的。 */
  working: number;
  /** 等你处理的：要你同意、等你看、没做完、被重启打断的。 */
  attention: number;
  /** 最该让你知道的一句。 */
  line?: string;
  /** 每件停在你这里的事；key 不变就是同一次，界面据此只提醒一回。 */
  needs: Array<{ key: string; workId: string; title: string; status: ProjectWork["status"]; pr?: PullRequestNote["kind"] }>;
}

/** 界面看到的一件事。 */
export interface DesktopProjectWorkItem extends Omit<ProjectWork, "pending" | "pendingFiles"> {
  key?: string;
  /** 正在等你同意的请求，内容和会话里的审批卡片一样；Host 没连上时为空。 */
  approval?: unknown;
}

interface Projects {
  list(): readonly Pick<DesktopProject, "id" | "name" | "path">[];
  dataRoot(projectId: string): Promise<string>;
  deleteSession(projectId: string, sessionId: string): Promise<void>;
}

interface Hosts {
  connected(projectId: string): boolean;
  connect(projectId: string): Promise<void>;
  message(projectId: string, workId: string, text: string, attachments: DesktopAttachment[]): Promise<unknown>;
  act(projectId: string, action: ProjectWorkAction, workId: string): Promise<unknown>;
  approval(projectId: string, sessionId: string): unknown;
  models(projectId: string): Promise<Array<{ alias: string; label: string }>>;
}

const attentionText: Partial<Record<ProjectWork["status"], string>> = { waiting: "等你定", failed: "没做完", interrupted: "中断了", review: "等你看" };
const attentionOrder = ["waiting", "failed", "interrupted", "review"] as const;

export class DesktopProjectWork {
  private readonly pending = new Map<string, Promise<string>>();
  /** 上次退出时还有没做完的事：连上一次 Host，让排队的接着开始、做到一半的标成中断。 */
  private readonly recovered = new Set<string>();

  constructor(private readonly projects: Projects, private readonly hosts: Hosts) {}

  /** 这个项目的对话；fresh 时另起一个，原来那个改名留在目录的会话里。还没新建成项目的目录会报错，不会顺手建一个。 */
  main(projectId: string, fresh = false): Promise<{ projectId: string; sessionId: string }> {
    return this.queue(projectId, async () => {
      if (!await readProjectMain(await this.projects.dataRoot(projectId))) throw new Error("这个目录还没有新建项目。");
      return await this.ensure(projectId, fresh);
    });
  }

  /** 把一个目录新建成项目，默认置顶。已经建过的直接打开，名字不变。 */
  create(projectId: string, name: string): Promise<{ projectId: string; sessionId: string }> {
    return this.queue(projectId, async () => await this.ensure(projectId, false, name));
  }

  async update(projectId: string, change: { name?: string; pinned?: boolean }): Promise<void> {
    await this.queue(projectId, async () => {
      const dataRoot = await this.projects.dataRoot(projectId);
      const current = await readProjectMain(dataRoot);
      if (!current) throw new Error("这个项目已经移除。");
      const { sessionId, ...details } = current;
      await writeProjectMainPointer(dataRoot, sessionId, { ...details, ...change });
      return sessionId;
    });
  }

  /** 只移除项目：目录、文件和会话都留着，说过话的项目对话变回目录里的普通会话。 */
  async remove(projectId: string): Promise<void> {
    await this.queue(projectId, async () => {
      const dataRoot = await this.projects.dataRoot(projectId);
      if ((await listProjectWork(dataRoot)).some(projectWorkActive)) throw new Error("项目里还有事没做完，先停下再移除。");
      await this.discard(projectId, dataRoot);
      return "";
    });
  }

  /**
   * 早先打开目录就会自动建项目对话。没用过的清掉，用过的留成项目，免得正在做的事没了去处。
   * 这种记录没有名字；只在 2026-12-27 至 2027-01-01 的开发版里产生过，MyGo 版首次发布后可以移除。
   */
  async migrate(): Promise<void> {
    await Promise.all(this.projects.list().map(async ({ id, name }) => {
      try {
        const dataRoot = await this.projects.dataRoot(id);
        const main = await readProjectMain(dataRoot);
        if (!main || main.name) return;
        if (!await sessionSize(dataRoot, main.sessionId) && !(await listProjectWork(dataRoot)).length) await this.discard(id, dataRoot);
        else await writeProjectMainPointer(dataRoot, main.sessionId, { name: name.slice(0, 120), pinned: true });
      } catch (error) {
        console.warn("[biny] 旧的项目对话没有整理：", redactSecrets(error instanceof Error ? error.message : String(error)));
      }
    }));
  }

  private async discard(projectId: string, dataRoot: string): Promise<void> {
    const main = await readProjectMain(dataRoot);
    await removeProjectMainPointer(dataRoot);
    if (main && await sessionSize(dataRoot, main.sessionId) === 0) await this.projects.deleteSession(projectId, main.sessionId);
  }

  private queue(projectId: string, run: () => Promise<string>): Promise<{ projectId: string; sessionId: string }> {
    const previous = this.pending.get(projectId) ?? Promise.resolve("");
    const next = previous.catch(() => "").then(run);
    this.pending.set(projectId, next);
    void next.catch(() => undefined).finally(() => { if (this.pending.get(projectId) === next) this.pending.delete(projectId); });
    return next.then((sessionId) => ({ projectId, sessionId }));
  }

  async overview(): Promise<DesktopProjectWorkSummary[]> {
    return await Promise.all(this.projects.list().map(async ({ id: projectId, name }): Promise<DesktopProjectWorkSummary> => {
      try {
        const dataRoot = await this.projects.dataRoot(projectId);
        const main = await readProjectMain(dataRoot);
        if (!main) return { projectId, working: 0, attention: 0, needs: [] };
        const [mainSessionId, works] = await Promise.all([readProjectMainPointer(dataRoot), listProjectWork(dataRoot)]);
        this.recover(projectId, works);
        return { projectId, name: main.name ?? name, pinned: main.pinned ?? true, mainSessionId, ...summarize(works) };
      } catch {
        // 一个项目的磁盘没接上，不影响其它项目。
        return { projectId, working: 0, attention: 0, needs: [] };
      }
    }));
  }

  async work(projectId: string): Promise<{ mainSessionId?: string; items: DesktopProjectWorkItem[] }> {
    const dataRoot = await this.projects.dataRoot(projectId);
    const [mainSessionId, items] = await Promise.all([readProjectMainPointer(dataRoot), listProjectWork(dataRoot)]);
    return { mainSessionId, items: items.map(({ pending: _pending, pendingFiles: _files, ...item }) => ({
      ...item, pr: item.pr && { ...item.pr, note: item.pr.note && { kind: item.pr.note.kind, text: item.pr.note.text } }, key: attentionKey(item), approval: item.status === "waiting" && item.sessionId ? this.hosts.approval(projectId, item.sessionId) : undefined
    })) };
  }

  async message(projectId: string, workId: string, text: string, attachments: DesktopAttachment[]): Promise<void> {
    await this.hosts.message(projectId, workId, text, attachments);
  }

  async act(projectId: string, action: ProjectWorkAction, workId: string): Promise<void> {
    await this.hosts.act(projectId, action, workId);
  }

  /** 「项目说明」窗口的内容；模型配置读不到时照样能改说明。 */
  async preferences(projectId: string): Promise<ProjectPreferences & { models: Array<{ alias: string; label: string }> }> {
    const [dataRoot, models] = await Promise.all([this.projects.dataRoot(projectId), this.hosts.models(projectId).catch(() => [])]);
    return { ...readProjectPreferences(dataRoot), models };
  }

  async savePreferences(projectId: string, preferences: ProjectPreferences): Promise<void> {
    await writeProjectPreferences(await this.projects.dataRoot(projectId), preferences);
  }

  private recover(projectId: string, works: readonly ProjectWork[]): void {
    if (this.recovered.has(projectId) || !works.some(projectWorkActive) && !nextRelay(works) && !works.some((work) => watchesPullRequest(work))) return;
    this.recovered.add(projectId);
    if (this.hosts.connected(projectId)) return;
    void this.hosts.connect(projectId).catch((error: unknown) => {
      this.recovered.delete(projectId);
      console.warn("[biny] 项目里没做完的事没有恢复：", redactSecrets(error instanceof Error ? error.message : String(error)));
    });
  }

  private async ensure(projectId: string, fresh: boolean, newName?: string): Promise<string> {
    const project = this.projects.list().find(({ id }) => id === projectId);
    if (!project) throw new Error("项目已移除。");
    const dataRoot = await this.projects.dataRoot(projectId);
    const [saved, current] = await Promise.all([readProjectMain(dataRoot), readProjectMainPointer(dataRoot)]);
    if (current && !fresh) return current;
    const name = saved?.name ?? newName ?? project.name.slice(0, 120);
    await ensureAgentDirs(dataRoot);
    const sessionId = createSessionId();
    // 空文件是合法的会话起点；目录记录先写好，列表和标题才能找到它。
    await createSessionFile(dataRoot, sessionId, new Uint8Array(), {
      beforeWrite: async () => {
        const now = new Date().toISOString();
        await writeSessionCatalogRecord(dataRoot, { version: 1, sessionId, rootSessionId: sessionId, title: name, createdAt: now, updatedAt: now });
      }
    });
    await writeProjectMainPointer(dataRoot, sessionId, { name, pinned: saved?.pinned ?? true });
    if (current) {
      const record = await readSessionCatalogRecord(dataRoot, current).catch(() => undefined);
      const today = new Date();
      // 只改没被用户改过的名字，方便在目录的会话里认出来。
      if (record?.title === name) await updateSessionCatalogMetadata(dataRoot, current, { title: `${name}（到 ${today.getMonth() + 1} 月 ${today.getDate()} 日）` }).catch(() => undefined);
    }
    return sessionId;
  }
}

/** 会话文件的大小，已经删掉的为 undefined；还没说过话的是 0。 */
async function sessionSize(dataRoot: string, sessionId: string): Promise<number | undefined> {
  try {
    return (await fs.stat(sessionFilePath(dataRoot, sessionId))).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export function summarize(works: readonly ProjectWork[]): Pick<DesktopProjectWorkSummary, "working" | "attention" | "line" | "needs"> {
  const working = works.filter(projectWorkActive).filter(({ status }) => status !== "waiting");
  const attention = attentionOrder.flatMap((status) => works.filter((work) => work.status === status));
  const [first] = attention;
  const line = first ? `${attentionText[first.status] ?? ""}：${first.title}` : working[0] && `在做：${working.find(({ status }) => status === "running")?.title ?? working[0].title}`;
  return { working: working.length, attention: attention.length, line, needs: attention.map((work) => ({ key: attentionKey(work)!, workId: work.workId, title: work.title, status: work.status, ...work.pr?.note ? { pr: work.pr.note.kind } : {} })) };
}
