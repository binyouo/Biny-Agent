import { z } from "zod";
import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import type { AgentConfigStore } from "../../../config/store.js";
import { resolveToolModel } from "../../../llm/toolModel.js";
import { readSessionEvents, readSessionSummary } from "../../../session/events.js";
import { listSessionCatalog, readSessionCatalogRecord } from "../../../session/catalog.js";
import { activeSessionMessageIds, sessionMessageTree } from "../../../session/messageTree.js";
import { publicUserMessage } from "../../../session/publicMessage.js";
import { isHeartbeatSessionId, resolveSessionFile, sessionIdFromFile } from "../../../session/store.js";
import type { SessionEvent } from "../../../session/recorder.js";
import { ThreadBriefService, type BriefThread } from "../../../session/threadBriefService.js";
import { ThreadBriefStore, threadBriefSettingsSchema } from "../../../session/threadBriefStore.js";
import type { BriefProjectSuggestion, BriefThreadReference } from "../../../session/threadBriefTypes.js";
import type { DesktopThreadBriefRequest, DesktopThreadBriefSnapshot } from "../../threadBriefProtocol.js";
import type { DesktopProjectService } from "./DesktopProjectService.js";
import type { DesktopStateStore } from "./DesktopStateStore.js";

const id = z.string().trim().min(1).max(240).regex(/^[A-Za-z0-9_-]+$/u);
const requestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("overview") }).strict(),
  z.object({ action: z.literal("configure"), config: threadBriefSettingsSchema }).strict(),
  z.object({ action: z.literal("history") }).strict(),
  z.object({ action: z.literal("backfill"), sessionId: id }).strict(),
  z.object({ action: z.literal("status"), sessionId: id, status: z.enum(["inbox", "todo", "done"]) }).strict(),
  z.object({ action: z.literal("dismiss"), id }).strict(),
  z.object({ action: z.literal("revise"), id, name: z.string().trim().min(1).max(120), brief: z.string().trim().min(1).max(2000), focus: z.string().trim().max(500), sessionIds: z.array(id).min(1).max(50) }).strict(),
  z.object({ action: z.literal("rewrite"), id, feedback: z.string().trim().min(1).max(4000) }).strict(),
  z.object({ action: z.literal("choose-location"), id }).strict(),
  z.object({ action: z.literal("accept"), id }).strict()
]);

export class DesktopThreadBriefService {
  readonly engine: ThreadBriefService;
  private readonly mutationOwners = new Map<string, symbol>();
  private readonly sources = new WeakMap<BriefThreadReference, { projectPath: string; file: string; fingerprint: string }>();

  constructor(private readonly options: {
    configStore: AgentConfigStore;
    state: DesktopStateStore;
    projects: DesktopProjectService;
    store?: ThreadBriefStore;
    onChange?(): void;
    chooseProjectDirectory(suggestion: BriefProjectSuggestion): Promise<string | undefined>;
  }) {
    this.engine = new ThreadBriefService({
      store: options.store ?? new ThreadBriefStore(),
      readThread: (sessionId, minimumCreatedAt) => this.readThread(sessionId, minimumCreatedAt),
      getModel: async () => resolveToolModel(await options.configStore.load()),
      canPersist: async (threads) => await this.canPersist(threads),
      onChange: options.onChange
    });
  }

  async initialize(): Promise<void> { await this.engine.initialize(); }
  async close(): Promise<void> { await this.engine.close(); }

  async request(input: DesktopThreadBriefRequest): Promise<DesktopThreadBriefSnapshot> {
    const request = requestSchema.parse(input);
    const id = "id" in request ? request.id : undefined;
    const owner = id === undefined ? undefined : Symbol(id);
    if (id !== undefined && owner !== undefined) {
      if (this.mutationOwners.has(id)) throw new Error("正在处理这个项目建议，请稍候。");
      this.mutationOwners.set(id, owner);
    }
    try {
      return await this.executeRequest(request);
    } finally {
      if (id !== undefined && this.mutationOwners.get(id) === owner) this.mutationOwners.delete(id);
    }
  }

  private async executeRequest(request: z.infer<typeof requestSchema>): Promise<DesktopThreadBriefSnapshot> {
    const store = this.engine.store;
    let history: BriefThreadReference[] | undefined;
    switch (request.action) {
      case "overview": break;
      case "configure": this.engine.setConfig(request.config); break;
      case "history": {
        const activeProjects = this.options.state.projects().filter((project) => !project.missing);
        const perProject = await Promise.all(activeProjects.map(async (project) => {
          const root = await this.options.projects.dataRoot(project);
          const entries = await listSessionCatalog(root);
          return entries.map((entry) => ({
            sessionId: entry.id,
            projectId: project.id,
            title: entry.title ?? entry.summary.firstUserMessage.slice(0, 120),
            createdAt: entry.summary.createdAt
          }));
        }));
        history = perProject.flat();
        history.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        history = history.slice(0, 500);
        break;
      }
      case "backfill": {
        if (!await this.readThread(request.sessionId)) throw new Error("找不到对话。");
        await this.engine.enqueue(request.sessionId, true);
        break;
      }
      case "status": {
        const brief = store.brief(request.sessionId);
        if (!brief || !await this.isVisibleThread(brief)) throw new Error("对话摘要不存在。");
        store.setStatus(request.sessionId, request.status);
        break;
      }
      case "dismiss": {
        const suggestion = this.requireOpen(request.id);
        if (!await this.isVisibleSuggestion(suggestion)) throw new Error("项目建议已处理或不存在。");
        store.putSuggestion({ ...suggestion, status: "dismissed" });
        break;
      }
      case "revise": {
        const suggestion = this.requireOpen(request.id);
        if (!await this.isVisibleSuggestion(suggestion)) throw new Error("项目建议已处理或不存在。");
        const selected = new Set(request.sessionIds);
        if (request.sessionIds.some((sessionId) => !suggestion.threads.some((thread) => thread.sessionId === sessionId))) throw new Error("不能关联建议之外的对话。");
        store.putSuggestion({ ...suggestion, name: request.name, brief: request.brief, focus: request.focus, threads: suggestion.threads.filter((thread) => selected.has(thread.sessionId)) });
        break;
      }
      case "rewrite": {
        if (!await this.isVisibleSuggestion(this.requireOpen(request.id))) throw new Error("项目建议已处理或不存在。");
        await this.engine.rewriteSuggestion(request.id, request.feedback);
        break;
      }
      case "choose-location": {
        const suggestion = this.requireOpen(request.id);
        if (!await this.isVisibleSuggestion(suggestion)) throw new Error("项目建议已处理或不存在。");
        if (suggestion.kind !== "create") throw new Error("已有项目的位置不能修改。");
        const location = await this.options.chooseProjectDirectory(suggestion);
        if (location) store.putSuggestion({ ...this.requireOpen(request.id), location });
        break;
      }
      case "accept": {
        const suggestion = this.requireOpen(request.id);
        if (!await this.isVisibleSuggestion(suggestion)) throw new Error("项目建议已处理或不存在。");
        let projectId = suggestion.projectId;
        if (suggestion.kind === "create" && !projectId) {
          const directory = suggestion.location ?? await this.options.chooseProjectDirectory(suggestion);
          if (!directory) break;
          const project = await this.options.projects.createEmptyProject(directory);
          projectId = project.id;
          store.putSuggestion({ ...suggestion, projectId });
        }
        if (!projectId) throw new Error("缺少目标项目。");
        this.options.projects.requireProject(projectId);
        store.accept(request.id, projectId);
        break;
      }
    }
    if (request.action !== "overview" && request.action !== "history") this.options.onChange?.();
    const snapshot = store.snapshot();
    // 单次快照内同一 (projectId, sessionId) 常在 briefs / suggestions / projects 中重复出现，按请求内记忆去重。
    const threadVisibility = new Map<string, Promise<boolean>>();
    const checkThreadVisible = (thread: BriefThreadReference): Promise<boolean> => {
      const key = `${thread.projectId}\0${thread.sessionId}`;
      let pending = threadVisibility.get(key);
      if (!pending) {
        pending = this.isVisibleThread(thread);
        threadVisibility.set(key, pending);
      }
      return pending;
    };
    const checkSuggestionVisible = async (suggestion: { threads: readonly BriefThreadReference[] }): Promise<boolean> => {
      for (const thread of suggestion.threads) if (!await checkThreadVisible(thread)) return false;
      return true;
    };
    const [briefs, suggestions, projects] = await Promise.all([
      Promise.all(snapshot.briefs.map(async (brief) => await checkThreadVisible(brief) ? brief : undefined)),
      Promise.all(snapshot.suggestions.map(async (suggestion) => await checkSuggestionVisible(suggestion) ? suggestion : undefined)),
      Promise.all(snapshot.projects.map(async (project) => await checkSuggestionVisible(project) ? project : undefined))
    ]);
    return { ...snapshot, briefs: briefs.filter((brief) => brief !== undefined), projects: projects.filter((project) => project !== undefined),
      lastError: snapshot.lastError && await this.isVisibleSessionId(snapshot.lastError.sessionId) ? snapshot.lastError : undefined,
      history, suggestions: suggestions.filter((suggestion) => suggestion !== undefined).map((suggestion) => ({
      ...suggestion,
      location: suggestion.location ?? this.options.state.projects().find((project) => project.id === suggestion.projectId)?.path
    })) };
  }

  private requireOpen(id: string): BriefProjectSuggestion {
    const suggestion = this.engine.store.suggestion(id);
    if (!suggestion || suggestion.status !== "open") throw new Error("项目建议已处理或不存在。");
    return suggestion;
  }

  private async isVisibleSessionId(sessionId: string): Promise<boolean> {
    for (const project of this.options.state.projects()) {
      if (project.missing) continue;
      const root = await this.options.projects.dataRoot(project);
      const file = await resolveSessionFile(root, sessionId).catch(() => undefined);
      if (!file || sessionIdFromFile(file) !== sessionId) continue;
      return true;
    }
    return false;
  }

  private async isVisibleThread(thread: BriefThreadReference): Promise<boolean> {
    if (isHeartbeatSessionId(thread.sessionId)) return false;
    const project = this.options.state.projects().find((entry) => entry.id === thread.projectId && !entry.missing);
    if (!project) return false;
    const root = await this.options.projects.dataRoot(project);
    const file = await resolveSessionFile(root, thread.sessionId).catch(() => undefined);
    if (!file || sessionIdFromFile(file) !== thread.sessionId) return false;
    return true;
  }

  private async isVisibleSuggestion(suggestion: { threads: readonly BriefThreadReference[] }): Promise<boolean> {
    for (const thread of suggestion.threads) if (!await this.isVisibleThread(thread)) return false;
    return true;
  }

  private async canPersist(threads: readonly BriefThreadReference[]): Promise<boolean> {
    for (const thread of threads) {
      const source = this.sources.get(thread);
      if (!source) {
        if (!await this.isVisibleThread(thread)) return false;
        continue;
      }
      const stillRegistered = (): boolean => this.options.state.projects().some((project) =>
        project.id === thread.projectId && !project.missing && project.path === source.projectPath);
      if (!stillRegistered()) return false;
      const file = await resolveSessionFile(source.projectPath, thread.sessionId).catch(() => undefined);
      if (!file || file !== source.file || sessionIdFromFile(file) !== thread.sessionId) return false;
      const events = await readSessionEvents(file);
      if (!stillRegistered() || briefSource(events).fingerprint !== source.fingerprint) return false;
    }
    return true;
  }

  private async readThread(sessionId: string, minimumCreatedAt?: string): Promise<BriefThread | undefined> {
    if (isHeartbeatSessionId(sessionId)) return undefined;
    for (const project of this.options.state.projects()) {
      if (project.missing) continue;
      const root = await this.options.projects.dataRoot(project);
      const file = await resolveSessionFile(root, sessionId).catch(() => undefined);
      if (!file || sessionIdFromFile(file) !== sessionId) continue;
      const catalog = await readSessionCatalogRecord(root, sessionId);
      const createdAt = catalog?.createdAt ?? (await stat(file)).birthtime.toISOString();
      if (minimumCreatedAt && createdAt < minimumCreatedAt) return undefined;
      const [events, summary] = await Promise.all([readSessionEvents(file), readSessionSummary(root, sessionId)]);
      if (!summary) return undefined;
      const source = briefSource(events);
      const title = catalog?.title ?? summary.firstUserMessage.slice(0, 120);
      const thread: BriefThread = { sessionId, projectId: project.id, title, createdAt: summary.createdAt, messages: source.messages,
        excluded: /^(?:⏰ Cron:|💓 Heartbeat)/u.test(title) };
      this.sources.set(thread, { projectPath: project.path, file, fingerprint: source.fingerprint });
      return thread;
    }
    return undefined;
  }
}

function briefSource(events: readonly SessionEvent[]): { messages: BriefThread["messages"]; fingerprint: string } {
  const nodes = sessionMessageTree(events);
  const active = activeSessionMessageIds(events, nodes);
  const selected = nodes.filter((node) => active.has(node.id)).flatMap((node) => {
    const role = node.message.role;
    if (role !== "user" && role !== "assistant") return [];
    const content = typeof node.message.content === "string" ? node.message.content : node.message.content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
    return [{ id: node.id, role, text: role === "user" ? publicUserMessage(content) : content }];
  });
  return {
    messages: selected.map(({ role, text }) => ({ role, text })),
    fingerprint: createHash("sha256").update(JSON.stringify(selected)).digest("hex")
  };
}
