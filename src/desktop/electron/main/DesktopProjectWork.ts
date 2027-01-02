/**
 * 项目对话和项目里的事（MyGo）：每个项目一个固定对话，第一次进入时建好；进展直接读项目数据目录里的记录，
 * 补充要求、停下、收下和合并交给这个项目的 Host。
 */
import type { DesktopAttachment, DesktopProject } from "../../protocol.js";
import { attentionKey, listProjectWork, nextRelay, projectWorkActive, watchesPullRequest, type ProjectWork } from "../../../runtime/projectWork.js";
import type { PullRequestNote } from "../../../runtime/projectPullRequest.js";
import { readProjectMainPointer, writeProjectMainPointer } from "../../../runtime/projectMain.js";
import { readProjectPreferences, writeProjectPreferences, type ProjectPreferences } from "../../../runtime/projectPreferences.js";
import { readSessionCatalogRecord, updateSessionCatalogMetadata, writeSessionCatalogRecord } from "../../../session/catalog.js";
import { createSessionId } from "../../../session/recorder.js";
import { createSessionFile, ensureAgentDirs } from "../../../session/store.js";
import { redactSecrets } from "../../../utils/secrets.js";

export type ProjectWorkAction = "stop" | "accept" | "merge" | "handle";

/** 侧栏里一个项目那一行要显示的内容。 */
export interface DesktopProjectWorkSummary {
  projectId: string;
  mainSessionId?: string;
  /** 正在做和排队的。 */
  working: number;
  /** 等你处理的：要你同意、等你看、没做完、被重启打断的。 */
  attention: number;
  /** 最该让你知道的一句。 */
  line?: string;
  /** 每件停在你这里的事；key 不变就是同一次，界面据此只提醒一回。 */
  needs: Array<{ key: string; workId: string; title: string; status: ProjectWork["status"]; pr?: PullRequestNote["kind"] }>;
  /** 还没了结的事，等你处理的在前，侧栏列在项目下面。 */
  open: Array<{ workId: string; title: string; status: ProjectWork["status"]; pr?: PullRequestNote["kind"] }>;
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

  /** 这个项目的对话；fresh 时另起一个，原来那个改名留在「以前的会话」里。 */
  main(projectId: string, fresh = false): Promise<{ projectId: string; sessionId: string }> {
    const previous = this.pending.get(projectId) ?? Promise.resolve("");
    const next = previous.catch(() => "").then(async () => await this.ensure(projectId, fresh));
    this.pending.set(projectId, next);
    void next.catch(() => undefined).finally(() => { if (this.pending.get(projectId) === next) this.pending.delete(projectId); });
    return next.then((sessionId) => ({ projectId, sessionId }));
  }

  async overview(): Promise<DesktopProjectWorkSummary[]> {
    return await Promise.all(this.projects.list().map(async ({ id: projectId }): Promise<DesktopProjectWorkSummary> => {
      try {
        const dataRoot = await this.projects.dataRoot(projectId);
        const [mainSessionId, works] = await Promise.all([readProjectMainPointer(dataRoot), listProjectWork(dataRoot)]);
        this.recover(projectId, works);
        return { projectId, mainSessionId, ...summarize(works) };
      } catch {
        // 一个项目的磁盘没接上，不影响其它项目。
        return { projectId, working: 0, attention: 0, needs: [], open: [] };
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

  private async ensure(projectId: string, fresh: boolean): Promise<string> {
    const project = this.projects.list().find(({ id }) => id === projectId);
    if (!project) throw new Error("项目已移除。");
    const dataRoot = await this.projects.dataRoot(projectId);
    const current = await readProjectMainPointer(dataRoot);
    if (current && !fresh) return current;
    await ensureAgentDirs(dataRoot);
    const sessionId = createSessionId();
    // 空文件是合法的会话起点；目录记录先写好，列表和标题才能找到它。
    await createSessionFile(dataRoot, sessionId, new Uint8Array(), {
      beforeWrite: async () => {
        const now = new Date().toISOString();
        await writeSessionCatalogRecord(dataRoot, { version: 1, sessionId, rootSessionId: sessionId, title: project.name, createdAt: now, updatedAt: now });
      }
    });
    await writeProjectMainPointer(dataRoot, sessionId);
    if (current) {
      const record = await readSessionCatalogRecord(dataRoot, current).catch(() => undefined);
      const today = new Date();
      // 只改没被用户改过的名字，方便在「以前的会话」里认出来。
      if (record?.title === project.name) await updateSessionCatalogMetadata(dataRoot, current, { title: `${project.name}（到 ${today.getMonth() + 1} 月 ${today.getDate()} 日）` }).catch(() => undefined);
    }
    return sessionId;
  }
}

export function summarize(works: readonly ProjectWork[]): Pick<DesktopProjectWorkSummary, "working" | "attention" | "line" | "needs" | "open"> {
  const attention = attentionOrder.flatMap((status) => works.filter((work) => work.status === status));
  const working = (["running", "queued"] as const).flatMap((status) => works.filter((work) => work.status === status));
  const [first] = attention;
  const line = first ? `${attentionText[first.status] ?? ""}：${first.title}` : working[0] && `在做：${working[0].title}`;
  const brief = (work: ProjectWork) => ({ workId: work.workId, title: work.title, status: work.status, ...work.pr?.note ? { pr: work.pr.note.kind } : {} });
  return {
    working: working.length, attention: attention.length, line,
    needs: attention.map((work) => ({ key: attentionKey(work)!, ...brief(work) })), open: [...attention, ...working].map(brief)
  };
}
