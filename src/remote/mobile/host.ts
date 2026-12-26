/**
 * 手机应用背后的会话状态：会话目录、已接入的项目、打开过的会话时间线，以及推给手机的实时事件。
 *
 * 直接使用 RemoteHostProvider，不经过桌面窗口用的「选中一个会话」协议：手机会同时读多个会话。
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { AttachmentReference, AgentAttachment } from "../../attachments/store.js";
import { readAttachment, saveAttachment } from "../../attachments/store.js";
import { isFullYesConfirmation } from "../../permission/confirmation.js";
import { permissionScopeForAlways } from "../../permission/permissionScope.js";
import type { ReasoningEffort } from "../../config/schema.js";
import { queuedMessageIds, type AgentHostEvent, type AgentRuntimeUpdate, type InteractiveRuntimeSnapshot, type PendingPermissionSnapshot } from "../../runtime/agentEvents.js";
import type { RuntimeHostClient } from "../../runtime/host/client.js";
import type { PendingUserInput } from "../../runtime/userInput.js";
import { listSessionCatalog, type SessionCatalogItem } from "../../session/catalog.js";
import { SessionNotFoundError } from "../../session/store.js";
import type { MessageReaction } from "../../session/reactions.js";
import { redactSecrets, redactSensitiveValue } from "../../utils/secrets.js";
import { listed, sendRemoteMessage, sessionItem, type RemoteHostProvider, type RemoteWorkspace } from "../api.js";
import { remoteImageType } from "../upload.js";
import { createRemoteSessionTimeline, fitRemoteValue, type RemoteSessionTimeline, type RemoteTimelineTurn } from "../timeline.js";
import { clean, mobileReactions, rowDeltas, sameRow, stableRequestId, turnRows, userRow, withPendingTool, type MobileAttachment, type MobileRow, type MobileRowSource } from "./rows.js";

export type MobileJson = Record<string, unknown>;
/** 带 HTTP 状态的失败，路由层原样转给手机。 */
export class MobileError extends Error { constructor(readonly status: number, message: string) { super(message); } }

/** 手机发来的一条附件：图片或消息里直接带的数据是 bytes；已经存进该项目附件存储的文件只有 path。 */
export type MobileUpload = { name: string; mimeType: string } & ({ bytes: Buffer } | { path: string });

export interface MobileGenerate {
  threadId: string;
  model?: string;
  reasoningEffort?: string;
  fastMode?: boolean;
  text?: string;
  uploads: MobileUpload[];
  optimisticId?: string;
  retryOf?: string;
  replaceMessageId?: string;
  regenerate?: boolean;
  steer?: boolean;
}

interface Attached { workspaceRoot: string; client: RuntimeHostClient }
interface Located { workspace: RemoteWorkspace; item?: SessionCatalogItem; hidden: boolean }
interface Entry { source: MobileRowSource; seq: number }
interface OpenThread { timeline: RemoteSessionTimeline; rows: Map<string, Entry>; transient: Set<string>; queued: Set<string>; live: boolean   /** 最近一轮，授权出现或消失时重画它。 */
  last?: RemoteTimelineTurn;
}

const listLimit = 300;
const catalogTtlMs = 1500;
const modelsTtlMs = 30_000;
const maxOpenThreads = 6;
const maxKnownRows = 2000;
// 排队消息离开队列后，通常随即出现在新一轮里；等一会儿再告诉手机它被删掉了。
const queueSettleMs = 1500;
const settleMs = 120;
const untitled = "New Chat";
const streaming = new Set(["assistant.delta", "reasoning.delta", "tool.progress", "tool.input"]);

export type MobileEvents = "threads" | "approvals" | "questions";

export function createMobileHost(provider: RemoteHostProvider, device: () => string) {
  const epoch = randomBytes(8).toString("hex");
  const listeners: Record<MobileEvents, Set<(value: MobileJson) => void>> = { threads: new Set(), approvals: new Set(), questions: new Set() };
  const attachments = new Map<string, Promise<Attached>>();
  const releases: Array<() => void> = [];
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const open = new Map<string, OpenThread>();
  const running = new Map<string, string>();
  const known = new Map<string, string>();
  const created = new Map<string, { projectId: string; title?: string; createdAt: string }>();
  const optimistic = new Map<string, string>();
  const told = new Map<string, { model?: string; effort?: string }>();
  const approvals = new Map<string, { projectId: string; request: PendingPermissionSnapshot }>();
  const questions = new Map<string, { projectId: string; request: PendingUserInput }>();
  const reloadAfterRun = new Set<string>();
  const questionReads = new Set<string>();
  let catalog: { at: number; value: Promise<Located[]> } | undefined;
  let models: { at: number; value: Promise<MobileJson[]> } | undefined;
  let closed = false;

  const later = (ms: number, action: () => void): void => {
    if (closed) return;
    const timer = setTimeout(() => { timers.delete(timer); if (!closed) action(); }, ms);
    timers.add(timer);
  };
  const emit = (channel: MobileEvents, value: MobileJson): void => { if (!closed) for (const listener of [...listeners[channel]]) listener(value); };
  const event = (type: string, data: MobileJson): void => emit("threads", { type, data, timestamp: new Date().toISOString() });

  // ---- 项目与会话目录 ----

  const readCatalog = async (): Promise<Located[]> => {
    const visible = (await provider.list()).map(workspace => ({ workspace, hidden: false }));
    const hidden = (await provider.listHidden?.() ?? []).map(workspace => ({ workspace, hidden: true }));
    const pages = await Promise.allSettled([...visible, ...hidden].map(async ({ workspace, hidden: isHidden }) =>
      (await listSessionCatalog(workspace.workspaceRoot)).map((item): Located => ({ workspace, item, hidden: isHidden }))));
    if (pages.length && pages.every(page => page.status === "rejected")) throw (pages[0] as PromiseRejectedResult).reason;
    const items = pages.flatMap(page => page.status === "fulfilled" ? page.value : []);
    for (const { workspace, item } of items) { known.set(item!.id, workspace.id); created.delete(item!.id); }
    return items;
  };
  const sessions = (fresh = false): Promise<Located[]> => {
    if (fresh || !catalog || Date.now() - catalog.at > catalogTtlMs) {
      const value = readCatalog();
      const entry = { at: Date.now(), value };
      catalog = entry;
      void value.catch(() => { if (catalog === entry) catalog = undefined; });
    }
    return catalog!.value;
  };
  const workspaces = async (): Promise<Array<{ workspace: RemoteWorkspace; hidden: boolean }>> =>
    [...(await provider.list()).map(workspace => ({ workspace, hidden: false })), ...(await provider.listHidden?.() ?? []).map(workspace => ({ workspace, hidden: true }))];

  const find = async (sessionId: string): Promise<Located | undefined> => {
    let found = (await sessions()).find(entry => entry.item!.id === sessionId);
    if (!found && !created.has(sessionId)) found = (await sessions(true)).find(entry => entry.item!.id === sessionId);
    if (found) return found;
    const projectId = created.get(sessionId)?.projectId ?? known.get(sessionId) ?? await personalProject(sessionId);
    const workspace = projectId === undefined ? undefined : (await workspaces()).find(entry => entry.workspace.id === projectId);
    return workspace && { workspace: workspace.workspace, hidden: workspace.hidden };
  };
  /** 个人助手的主对话可能还没有会话文件。 */
  const personalProject = async (sessionId: string): Promise<string | undefined> => {
    const main = await provider.personal?.().catch(() => undefined);
    return main?.sessionId === sessionId ? main.projectId : undefined;
  };
  const require = async (sessionId: string): Promise<Located> => {
    const found = await find(sessionId);
    if (!found) throw new MobileError(404, "This chat no longer exists on the computer.");
    return found;
  };
  /** 个人助手的会话不在手机的会话列表里，只能在电脑上改名、归档和删除；主对话也可能在普通项目里。 */
  const assertManageable = async (sessionId: string, located: Located): Promise<void> => {
    if (located.hidden || await personalProject(sessionId) !== undefined) throw new MobileError(403, "个人助手的对话只能在电脑上管理。");
  };

  // ---- 接入项目 ----

  const attach = (projectId: string): Promise<Attached> => {
    if (closed) return Promise.reject(new Error("Remote peer is closed."));
    let pending = attachments.get(projectId);
    if (!pending) {
      pending = provider.attach(projectId).then(async attached => {
        if (closed) { await attached.client.close().catch(() => undefined); throw new Error("Remote peer is closed."); }
        releases.push(attached.client.subscribeAllRuntimeEvents(update => { if (!closed) observe(projectId, attached, update); }));
        for (const session of await attached.client.listRuntimeSessions().catch(() => [])) observe(projectId, attached, { snapshot: session.snapshot });
        return attached;
      });
      attachments.set(projectId, pending);
      void pending.catch(() => { if (attachments.get(projectId) === pending) attachments.delete(projectId); });
    }
    return pending;
  };
  /** 接入电脑上已经在运行的项目；不为看列表去启动其它项目的 Host。 */
  const attachResidents = async (): Promise<void> => {
    const visible = new Set((await workspaces()).map(entry => entry.workspace.id));
    await Promise.allSettled((provider.resident?.() ?? []).filter(id => visible.has(id)).map(attach));
  };
  const attachedNow = async (projectId: string): Promise<Attached | undefined> => await attachments.get(projectId)?.catch(() => undefined);
  const snapshotOf = (client: RuntimeHostClient | undefined, sessionId: string): InteractiveRuntimeSnapshot | undefined => {
    try {
      const snapshot = client?.getSnapshot(sessionId);
      return snapshot?.info.sessionId === sessionId ? snapshot : undefined;
    } catch { return undefined; }
  };
  const ready = async (sessionId: string): Promise<{ located: Located; attached: Attached; snapshot: InteractiveRuntimeSnapshot }> => {
    const located = await require(sessionId);
    const attached = await attach(located.workspace.id);
    const { snapshot } = await attached.client.ensureSession({ sessionId, focus: false });
    return { located, attached, snapshot };
  };

  // ---- 会话行 ----

  const threadJson = (located: Located, sessionId: string, snapshot?: InteractiveRuntimeSnapshot): MobileJson => {
    const { workspace, item } = located;
    const fallback = created.get(sessionId);
    const base = item && sessionItem(workspace, item);
    const title = base && base.title !== item.id ? base.title : fallback?.title ?? untitled;
    const model = snapshot && modelId(snapshot.info.provider, snapshot.info.modelAlias);
    const effort = snapshot?.info.thinking;
    if (model) told.set(sessionId, { model, effort });
    const at = item?.summary.updatedAt ?? fallback?.createdAt ?? new Date(0).toISOString();
    return clean({
      id: sessionId, title, model, reasoningEffort: effort === "off" ? undefined : effort,
      isGenerating: running.has(sessionId), isFavorited: item?.pinned === true,
      workspaceId: located.hidden ? undefined : workspace.id,
      createdAt: item?.summary.createdAt ?? at, updatedAt: at,
      metadata: clean({ titleByUser: item?.title !== undefined ? true : undefined, gtdStatus: item?.archived ? "archived" : undefined })
    });
  };
  const thread = async (sessionId: string, fresh = false): Promise<MobileJson> => {
    if (fresh) await sessions(true).catch(() => undefined);
    const located = await require(sessionId);
    return threadJson(located, sessionId, snapshotOf((await attachedNow(located.workspace.id))?.client, sessionId));
  };
  const announce = (type: "thread_updated" | "thread_created", sessionId: string): void => {
    void thread(sessionId, true).then(data => event(type, { ...data, threadId: sessionId }), () => undefined);
  };

  const threads = async (): Promise<MobileJson[]> => {
    await attachResidents();
    // 已归档的也交给手机，由它放进「已归档」；排在最后，不占用未归档会话的名额。
    const all = (await sessions(true)).filter(entry => !entry.hidden && listed(entry.item!));
    const rows = await Promise.all(all.sort((left, right) => Number(left.item!.archived === true) - Number(right.item!.archived === true) || Date.parse(right.item!.summary.updatedAt) - Date.parse(left.item!.summary.updatedAt)).slice(0, listLimit)
      .map(async entry => threadJson(entry, entry.item!.id, snapshotOf((await attachedNow(entry.workspace.id))?.client, entry.item!.id))));
    const present = new Set(rows.map(row => row.id));
    const list = await provider.list();
    for (const [id, entry] of created) {
      const workspace = list.find(item => item.id === entry.projectId);
      if (!present.has(id) && workspace) rows.unshift(threadJson({ workspace, hidden: false }, id, snapshotOf((await attachedNow(workspace.id))?.client, id)));
    }
    return rows;
  };

  // ---- 模型 ----

  const modelId = (providerName: string, alias: string): string => `${providerName}:${alias}`;
  const readModels = async (): Promise<MobileJson[]> => {
    const list = await provider.list();
    const resident = new Set(provider.resident?.() ?? []);
    const project = list.find(item => attachments.has(item.id)) ?? list.find(item => resident.has(item.id)) ?? list[0];
    if (!project) return [];
    const choices = await (await attach(project.id)).client.listModels();
    return choices.filter(choice => choice.available !== false && choice.showInPicker !== false).map(choice => ({
      id: choice.alias, providerId: choice.provider, providerName: choice.provider, name: choice.displayName,
      capabilities: { reasoning: choice.efforts.length > 0, vision: choice.capabilities?.vision === true, reasoningLevels: choice.efforts }
    }));
  };
  const listModels = (): Promise<MobileJson[]> => {
    if (!models || Date.now() - models.at > modelsTtlMs) {
      const entry = { at: Date.now(), value: readModels() };
      models = entry;
      void entry.value.catch(() => { if (models === entry) models = undefined; });
    }
    return models.value;
  };
  /** 电脑上最近一条运行中会话的模型，新会话沿用同一个；还没接入任何项目时不知道。 */
  const defaultModel = async (): Promise<string | undefined> => {
    await listModels().catch(() => undefined);
    for (const pending of attachments.values()) {
      const client = (await pending.catch(() => undefined))?.client;
      const list = await client?.listRuntimeSessions().catch(() => []) ?? [];
      const latest = [...list].sort((left, right) => right.lastActiveAt - left.lastActiveAt)[0];
      if (latest) return modelId(latest.snapshot.info.provider, latest.snapshot.info.modelAlias);
    }
    return undefined;
  };
  const switchModel = async (sessionId: string, client: RuntimeHostClient, model: string | undefined, effort: string | undefined): Promise<void> => {
    const snapshot = snapshotOf(client, sessionId);
    const current = snapshot && modelId(snapshot.info.provider, snapshot.info.modelAlias);
    const target = model ?? current;
    if (!target || target === current && (effort === undefined || effort === snapshot?.info.thinking)) return;
    const choice = (await listModels()).find(item => modelId(item.providerId as string, item.id as string) === target);
    if (!choice) throw new MobileError(400, "This model is no longer available on the computer.");
    const levels = (choice.capabilities as { reasoningLevels: string[] }).reasoningLevels;
    const thinking = effort === "off" || effort === "none" ? "off" as const : effort !== undefined && levels.includes(effort) ? effort as ReasoningEffort : undefined;
    const info = await client.switchModel(choice.id as string, thinking, sessionId);
    told.set(sessionId, { model: modelId(info.provider, info.modelAlias), effort: info.thinking });
  };

  // ---- 时间线 ----

  const wire = (entry: Entry): MobileRow => {
    const row = entry.source.row;
    const metadata = clean({ ...row.metadata, optimisticId: optimistic.get(row.id),
      ...(row.message.role === "assistant" ? { streamEpoch: epoch, streamSeq: entry.seq } : {}) });
    return { ...row, metadata };
  };
  const record = (state: OpenThread, source: MobileRowSource): Entry => {
    const previous = state.rows.get(source.row.id);
    if (previous) {
      if (!sameRow(previous.source.row, source.row)) previous.seq += 1;
      previous.source = source;
      return previous;
    }
    const entry = { source, seq: 0 };
    state.rows.set(source.row.id, entry);
    if (state.rows.size > maxKnownRows) state.rows.delete(state.rows.keys().next().value!);
    return entry;
  };
  const publish = (threadId: string, state: OpenThread, source: MobileRowSource): void => {
    const previous = state.rows.get(source.row.id);
    if (!previous) { event("message_added", { ...wire(record(state, source)) }); return; }
    if (sameRow(previous.source.row, source.row)) { previous.source = source; return; }
    const deltas = source.row.message.role === "assistant" ? rowDeltas(previous.source.row, source.row) : undefined;
    if (!deltas) { event("message_sync", { ...wire(record(state, source)) }); return; }
    previous.source = source;
    if (!deltas.length) return;
    event("message_delta", { messageId: source.row.id, threadId,
      deltas: deltas.map(delta => ({ ...delta, seq: ++previous.seq, streamEpoch: epoch })) });
  };
  const drop = (threadId: string, state: OpenThread, id: string): void => {
    if (state.rows.delete(id)) event("message_deleted", { id, threadId });
  };
  /** 手机把授权卡片画在对应的工具调用下面；电脑要到放行后才记下这次调用，等待期间先补上。 */
  const withApproval = (threadId: string, rows: MobileRowSource[], turn: RemoteTimelineTurn): MobileRowSource[] => {
    const pending = [...approvals.values()].find(entry => entry.request.sessionId === threadId)?.request;
    return pending ? withPendingTool(threadId, rows, turn, { id: pending.toolCallId, tool: pending.request.tool, input: clean({ command: pending.request.command }) }) : rows;
  };
  const pushTurn = (threadId: string, state: OpenThread, turn: RemoteTimelineTurn): void => {
    if (closed || open.get(threadId) !== state) return;
    // 忙时先回过的消息成了单独的一轮，而上一轮落盘后的样子还没推过，手机上仍夹着那句回复。
    const split = state.last?.steps.some(step => step.kind === "user" && step.messageId === turn.userMessageId);
    if (reloadAfterRun.delete(threadId) || split) {
      // 改写或重新生成换掉了后面的消息，让手机重读，而不是逐条推断哪些行还在。
      state.rows.clear();
      event("thread_messages_reloaded", { threadId });
    }
    state.last = turn;
    const rows = withApproval(threadId, turnRows(threadId, turn), turn);
    const ids = new Set(rows.map(source => source.row.id));
    for (const id of [...state.transient]) if (!ids.has(id)) { state.transient.delete(id); drop(threadId, state, id); }
    for (const id of turn.queuedMessageIds ?? []) if (!ids.has(id) && state.queued.delete(id)) drop(threadId, state, id);
    if (turn.userMessageId && turn.status !== "running" && turn.status !== "waiting_permission") {
      // 忙时先回的那句落盘后移到下一轮，这一轮的回复段数变少，多出来的段要删掉。用户那条消息会接着成为下一轮，留着。
      const segment = `a:${turn.userMessageId}:`;
      for (const id of [...state.rows.keys()]) if (id.startsWith(segment) && !ids.has(id)) drop(threadId, state, id);
    }
    for (const source of rows) {
      state.queued.delete(source.row.id);
      if (source.transient) state.transient.add(source.row.id);
      publish(threadId, state, source);
    }
  };
  const queueRows = (threadId: string, snapshot: InteractiveRuntimeSnapshot | undefined): MobileRowSource[] =>
    (snapshot?.queuedMessages ?? []).filter(message => !message.answered).map(message => userRow(threadId, message.messageId, redactSecrets(message.content), queuedAt(message.messageId), { queued: true }));
  const queuedTimes = new Map<string, string>();
  const queuedAt = (id: string): string => {
    let at = queuedTimes.get(id);
    if (!at) { at = new Date().toISOString(); queuedTimes.set(id, at); if (queuedTimes.size > 200) queuedTimes.delete(queuedTimes.keys().next().value!); }
    return at;
  };
  const pushQueue = (threadId: string, state: OpenThread, snapshot: InteractiveRuntimeSnapshot): void => {
    const rows = queueRows(threadId, snapshot);
    for (const source of rows) { state.queued.add(source.row.id); publish(threadId, state, source); }
    const present = new Set(rows.map(source => source.row.id));
    const gone = [...state.queued].filter(id => !present.has(id));
    if (gone.length) later(queueSettleMs, () => { for (const id of gone) if (state.queued.delete(id)) drop(threadId, state, id); });
  };

  /** live 为假表示项目还没接入，收不到事件：这样的时间线每次都重新读盘。 */
  const timelineOf = (sessionId: string, workspaceRoot: string, client: RuntimeHostClient | undefined): OpenThread => {
    const current = open.get(sessionId);
    if (current && current.live && client) { open.delete(sessionId); open.set(sessionId, current); return current; }
    current?.timeline.close();
    const state: OpenThread = { rows: current?.rows ?? new Map(), transient: new Set(), queued: new Set(), live: client !== undefined,
      timeline: createRemoteSessionTimeline(workspaceRoot, sessionId, turn => pushTurn(sessionId, state, turn),
        () => { const snapshot = snapshotOf(client, sessionId); return snapshot ? queuedMessageIds(snapshot) : []; }) };
    open.delete(sessionId);
    open.set(sessionId, state);
    for (const [id, item] of open) {
      if (open.size <= maxOpenThreads) break;
      if (id === sessionId) continue;
      item.timeline.close();
      open.delete(id);
    }
    return state;
  };

  const page = async (sessionId: string, options: { count: number; before?: string }): Promise<{ thread: MobileJson; messages: MobileRow[]; offset: number; total: number }> => {
    const located = await require(sessionId);
    if ((provider.resident?.() ?? []).includes(located.workspace.id)) await attach(located.workspace.id).catch(() => undefined);
    const attached = await attachedNow(located.workspace.id);
    const snapshot = snapshotOf(attached?.client, sessionId);
    const state = timelineOf(sessionId, located.workspace.workspaceRoot, attached?.client);
    const before = options.before === undefined ? undefined : state.rows.get(options.before)?.source.turnId ?? anchorOf(options.before);
    const turns = Math.min(30, Math.max(1, Math.ceil(options.count / 2)));
    const read = await state.timeline.read(turns, before).catch((error: unknown) => {
      // 新建的会话在第一条消息之前没有会话文件。
      if (error instanceof SessionNotFoundError || (error as NodeJS.ErrnoException).code === "ENOENT") return { turns: [], total: 0, hasEarlier: false };
      if (options.before !== undefined) throw new MobileError(409, "Earlier messages changed. Reload the chat.");
      throw error;
    });
    const sources = read.turns.flatMap((item, index) => {
      const turn = item as RemoteTimelineTurn;
      const rows = turnRows(sessionId, turn);
      if (options.before !== undefined || index < read.turns.length - 1) return rows;
      state.last = turn;
      return withApproval(sessionId, rows, turn);
    });
    if (options.before === undefined) for (const source of queueRows(sessionId, snapshot)) {
      if (!sources.some(item => item.row.id === source.row.id)) { state.queued.add(source.row.id); sources.push(source); }
    }
    const messages = sources.map(source => { if (source.transient) state.transient.add(source.row.id); return wire(record(state, source)); });
    // 手机只用 offset 是否为 0 判断还有没有更早的消息；一轮可能有多行，这里按轮数估算。
    const offset = read.hasEarlier ? Math.max(1, (read.total - read.turns.length) * 2) : 0;
    return { thread: threadJson(located, sessionId, snapshot), messages, offset, total: offset + messages.length };
  };

  // ---- 实时事件 ----

  function observe(projectId: string, attached: Attached, update: AgentRuntimeUpdate): void {
    const { snapshot } = update;
    const sessionId = snapshot.info.sessionId;
    const type = update.event?.type;
    const state = open.get(sessionId);
    if (!known.has(sessionId)) known.set(sessionId, projectId);
    if (update.event && state?.live) {
      state.timeline.observe(update.event);
      if (update.event.type === "message.reactions") reactionsChanged(sessionId, state, update.event.messageId, update.event.reactions);
    }
    if (type && streaming.has(type)) return;
    const run = snapshot.state.kind === "runs" ? snapshot.state.activeRun.runId : undefined;
    const previous = running.get(sessionId);
    if (run !== previous) {
      if (run === undefined) running.delete(sessionId); else running.set(sessionId, run);
      if (run === undefined || previous === undefined) event("thread_generating", { id: sessionId, threadId: sessionId, isGenerating: run !== undefined, reason: run === undefined ? "completed" : "started" });
    }
    if (update.event) finished(sessionId, state, update.event);
    if (state?.live) pushQueue(sessionId, state, snapshot);
    syncApproval(projectId, sessionId, snapshot);
    scheduleQuestions(projectId, attached.client, sessionId, run !== undefined);
  }

  const finished = (sessionId: string, state: OpenThread | undefined, value: AgentHostEvent): void => {
    if (value.type === "run.failed") event("generation_error", { threadId: sessionId, error: redactSecrets(value.error) });
    else if (value.type === "run.cancelled" || value.type === "run.aborted") event("generation_stopped", { threadId: sessionId, unprocessedSteerCount: 0 });
    else if (value.type === "run.completed" || value.type === "run.blocked" || value.type === "run.incomplete") {
      const last = state && [...state.rows.values()].findLast(entry => entry.source.row.message.role === "assistant");
      event("generation_completed", clean({ threadId: sessionId, assistantMessageId: last?.source.row.id }));
    } else return;
    reloadAfterRun.delete(sessionId);
    // 标题和更新时间随这一轮落盘后再读。
    later(500, () => announce("thread_updated", sessionId));
  };

  const reactionsChanged = (sessionId: string, state: OpenThread, messageId: string, reactions: readonly MessageReaction[]): void => {
    for (const entry of [...state.rows.values()].filter(item => item.source.messageId === messageId).slice(-1)) {
      const row = entry.source.row;
      publish(sessionId, state, { ...entry.source, row: { ...row, metadata: clean({ ...row.metadata, reactions: mobileReactions(reactions) }) } });
    }
  };

  const syncApproval = (projectId: string, sessionId: string, snapshot: InteractiveRuntimeSnapshot): void => {
    const pending = snapshot.state.kind === "runs" ? snapshot.state.pendingPermission : undefined;
    const state = open.get(sessionId);
    const redraw = (): void => { if (state?.live && state.last) pushTurn(sessionId, state, state.last); };
    for (const [id, entry] of [...approvals]) if (entry.request.sessionId === sessionId && id !== pending?.requestId) {
      approvals.delete(id);
      emit("approvals", { type: "resolved", decision: { requestId: id } });
      if (!pending) redraw();
    }
    if (!pending || approvals.has(pending.requestId)) return;
    approvals.set(pending.requestId, { projectId, request: pending });
    redraw();
    emit("approvals", { type: "show", request: approvalJson(pending) });
  };

  // 提问不在运行快照里，只能向 Host 查询；事件成串到达时合并成一次。
  const scheduleQuestions = (projectId: string, client: RuntimeHostClient, sessionId: string, isRunning: boolean): void => {
    if (!isRunning) { syncQuestions(projectId, sessionId, []); return; }
    if (questionReads.has(sessionId)) return;
    questionReads.add(sessionId);
    later(settleMs, () => {
      questionReads.delete(sessionId);
      void client.pendingUserInput(sessionId).then(list => { if (!closed) syncQuestions(projectId, sessionId, running.has(sessionId) ? list : []); }, () => undefined);
    });
  };
  const syncQuestions = (projectId: string, sessionId: string, list: PendingUserInput[]): void => {
    const ids = new Set(list.map(questionId));
    for (const [id, entry] of [...questions]) if (entry.request.sessionId === sessionId && !ids.has(id)) {
      questions.delete(id);
      emit("questions", { type: "resolved", decision: { requestId: id } });
    }
    for (const request of list) {
      const id = questionId(request);
      if (questions.has(id)) continue;
      questions.set(id, { projectId, request });
      emit("questions", { type: "show", request: questionJson(request) });
    }
  };

  // ---- 操作 ----

  const create = async (options: { projectId?: string; title?: string; model?: string; effort?: string }): Promise<MobileJson> => {
    const list = await provider.list();
    const workspace = options.projectId === undefined ? list[0] : list.find(item => item.id === options.projectId);
    if (!workspace) throw new MobileError(options.projectId === undefined ? 409 : 404, options.projectId === undefined ? "Add a project on the computer first." : "This project no longer exists on the computer.");
    const { client } = await attach(workspace.id);
    const { sessionId } = await client.ensureSession({ focus: false });
    created.set(sessionId, { projectId: workspace.id, title: options.title && options.title !== untitled ? options.title : undefined, createdAt: new Date().toISOString() });
    if (options.model !== undefined || options.effort !== undefined) await switchModel(sessionId, client, options.model, options.effort);
    const data = threadJson({ workspace, hidden: false }, sessionId, snapshotOf(client, sessionId));
    event("thread_created", { ...data, threadId: sessionId });
    return data;
  };

  const loadUploads = (workspaceRoot: string, uploads: MobileUpload[], kept: MobileAttachment[] = []) => async (): Promise<AgentAttachment[]> => {
    const references: AttachmentReference[] = [...kept.map(item => ({ ...item, size: item.size ?? 0 }))];
    for (const upload of uploads) references.push("path" in upload ? { ...upload, size: 0 } : await saveAttachment(workspaceRoot, upload.name, upload.mimeType, upload.bytes));
    return await Promise.all(references.map(async (reference, index) => {
      const loaded = await readAttachment(workspaceRoot, reference).catch(() => undefined);
      if (!loaded) throw new Error(`附件文件不可读取：${reference.name}。请重新添加附件后重试。`);
      // 编辑重发时保留的旧附件（可能是电脑上添加的 SVG 等）不检查。
      if (index >= kept.length && loaded.mimeType.startsWith("image/") && !remoteImageType(Buffer.from(loaded.data, "base64"))) throw new Error(`${reference.name} 不是可以识别的图片。`);
      return loaded;
    }));
  };

  const generate = async (request: MobileGenerate): Promise<void> => {
    const sessionId = request.threadId;
    const { located, attached, snapshot } = await ready(sessionId);
    const { client } = attached;
    // 手机可能带着它从没见过这条会话真实模型时的默认值；只有告诉过它模型，才把不同的值当成切换。
    const seen = told.get(sessionId);
    if (seen && snapshot.state.kind !== "runs") {
      await switchModel(sessionId, client, request.model !== undefined && request.model !== seen.model ? request.model : undefined,
        request.reasoningEffort !== undefined && request.reasoningEffort !== seen.effort ? request.reasoningEffort : undefined);
    }
    // 先建好时间线再提交，第一批事件才不会漏。
    const state = timelineOf(sessionId, located.workspace.workspaceRoot, client);
    const id = stableRequestId(device(), sessionId, request.optimisticId ?? randomUUID());
    const target = request.replaceMessageId ?? request.retryOf ?? (request.regenerate ? await lastUserRow(state) : undefined);
    if (target !== undefined) { await rewrite(sessionId, located, attached, state, request, target, id); return; }
    const text = request.text?.trim() ?? "";
    if (!text && !request.uploads.length) throw new MobileError(400, "The message is empty.");
    if (request.optimisticId) { optimistic.set(id, request.optimisticId); if (optimistic.size > 500) optimistic.delete(optimistic.keys().next().value!); }
    const result = await sendRemoteMessage(client, sessionId, { id, text, delivery: request.steer ? "steer" : "queue", load: loadUploads(attached.workspaceRoot, request.uploads) });
    assertAccepted(result);
  };

  const lastUserRow = async (state: OpenThread): Promise<string | undefined> => {
    const { turns } = await state.timeline.read(1);
    return turns.at(-1)?.userMessageId;
  };

  /** 改写一条消息，或对它重新生成回复。 */
  const rewrite = async (sessionId: string, located: Located, attached: Attached, state: OpenThread, request: MobileGenerate, target: string, id: string): Promise<void> => {
    const userId = anchorOf(target);
    let source = state.rows.get(userId)?.source;
    if (!source) {
      await page(sessionId, { count: 60 });
      source = state.rows.get(userId)?.source;
    }
    if (!source || source.queued) throw new MobileError(409, "This message changed on the computer. Reload the chat.");
    const { client } = attached;
    const editing = request.replaceMessageId !== undefined;
    const snapshot = client.getSnapshot(sessionId);
    if (snapshot.state.kind === "runs") {
      if (!editing) throw new MobileError(409, "Wait for the current reply to finish first.");
      await client.cancelRunRequest(snapshot.state.activeRun.runId, "replaced", sessionId);
      await client.waitForIdle(sessionId);
    }
    const text = editing ? request.text?.trim() ?? "" : source.text ?? "";
    const loaded = await loadUploads(located.workspace.workspaceRoot, editing ? request.uploads : [], source.attachments)();
    reloadAfterRun.add(sessionId);
    try {
      assertAccepted(await client.submitRunForSession(sessionId, text, loaded,
        { runId: id, messageId: id, turnId: id, retryOfMessageId: userId, replaceUserMessageId: editing ? userId : undefined }));
    } catch (error) { reloadAfterRun.delete(sessionId); throw error; }
  };

  const failed = (sessionId: string, error: unknown): void => {
    event("generation_error", { threadId: sessionId, error: redactSecrets(error instanceof Error ? error.message : "The computer could not start this reply.") });
    if (!running.has(sessionId)) event("thread_generating", { id: sessionId, threadId: sessionId, isGenerating: false, reason: "error" });
  };

  return {
    async workspaces(): Promise<MobileJson[]> {
      return (await provider.list()).map(({ id, name, path }) => ({ id, name, path }));
    },
    threads, thread, page, models: listModels, defaultModel, create, attachResidents,
    async generate(request: MobileGenerate): Promise<void> {
      try { await generate(request); } catch (error) { if (!closed) failed(request.threadId, error); }
    },
    async stop(sessionId: string): Promise<void> {
      const located = await require(sessionId);
      const attached = await attach(located.workspace.id);
      const snapshot = snapshotOf(attached.client, sessionId);
      if (snapshot?.state.kind === "runs") await attached.client.cancelRunRequest(snapshot.state.activeRun.runId, "cancelled", sessionId);
    },
    async update(sessionId: string, fields: MobileJson): Promise<MobileJson> {
      const located = await require(sessionId);
      const projectId = located.workspace.id;
      const status = (fields.metadata as { gtdStatus?: unknown } | null | undefined)?.gtdStatus;
      // Biny 的会话只有归档与否，没有待办、进行中这类状态。
      if (status !== undefined && status !== "archived" && status !== "inbox") throw new MobileError(400, "Biny 的会话没有这种状态。");
      if (status !== undefined || typeof fields.title === "string") await assertManageable(sessionId, located);
      if (status !== undefined) {
        if (!provider.archiveSession) throw new MobileError(501, "This computer does not support archiving chats.");
        await provider.archiveSession(projectId, sessionId, status === "archived");
      }
      if (typeof fields.title === "string" && fields.title.trim()) {
        if (!provider.renameSession) throw new MobileError(501, "This computer does not support renaming chats.");
        await provider.renameSession(projectId, sessionId, fields.title.trim().slice(0, 160));
      }
      if (typeof fields.isFavorited === "boolean") {
        if (!provider.pinSession) throw new MobileError(501, "This computer does not support favorites.");
        await provider.pinSession(projectId, sessionId, fields.isFavorited);
      }
      if (typeof fields.model === "string" || typeof fields.reasoningEffort === "string") {
        const { attached } = await ready(sessionId);
        await switchModel(sessionId, attached.client, typeof fields.model === "string" ? fields.model : undefined, typeof fields.reasoningEffort === "string" ? fields.reasoningEffort : undefined);
      }
      const data = await thread(sessionId, true);
      event("thread_updated", { ...data, threadId: sessionId });
      return data;
    },
    async remove(sessionId: string): Promise<void> {
      const located = await require(sessionId);
      await assertManageable(sessionId, located);
      if (!provider.deleteSession) throw new MobileError(501, "This computer does not support deleting chats.");
      await provider.deleteSession(located.workspace.id, sessionId);
      open.get(sessionId)?.timeline.close();
      open.delete(sessionId);
      created.delete(sessionId);
      known.delete(sessionId);
      catalog = undefined;
      event("thread_deleted", { id: sessionId, threadId: sessionId });
    },
    async react(rowId: string, emoji: string, remove: boolean): Promise<MobileRow> {
      for (const [sessionId, state] of open) {
        const entry = state.rows.get(rowId);
        if (!entry) continue;
        if (!entry.source.messageId) throw new MobileError(409, "Wait for this message to finish first.");
        const { attached } = await ready(sessionId);
        const result = await attached.client.messageReact(sessionId, entry.source.messageId, emoji, { by: "user", remove });
        assertAccepted(result);
        const reactions = Array.isArray(result.result) ? result.result as MessageReaction[] : undefined;
        const row = entry.source.row;
        if (reactions) return wire(record(state, { ...entry.source, row: { ...row, metadata: clean({ ...row.metadata, reactions: mobileReactions(reactions) }) } }));
        return wire(entry);
      }
      throw new MobileError(404, "Open the chat again before reacting.");
    },
    generating: (): string[] => [...running.keys()],
    approvals: (): MobileJson[] => [...approvals.values()].map(entry => approvalJson(entry.request)),
    questions: (): MobileJson[] => [...questions.values()].map(entry => questionJson(entry.request)),
    async answerApproval(requestId: string, action: string, confirmation?: string): Promise<void> {
      const entry = approvals.get(requestId);
      if (!entry) throw new MobileError(404, "This request was already answered.");
      const { request, sessionId } = entry.request;
      const approved = action === "allow_once" || action === "allow_always";
      if (!approved && action !== "deny") throw new MobileError(400, "Unknown answer.");
      if (approved && request.requireFullYes && !isFullYesConfirmation(confirmation ?? "")) throw new MobileError(400, "Type yes to allow this.");
      if (action === "allow_always" && request.canRemember === false) throw new MobileError(400, "This can only be allowed once.");
      const { client } = await attach(entry.projectId);
      assertAccepted(await client.answerPermissionRequest(requestId, { approved, confirmation, action,
        scope: action === "allow_always" ? permissionScopeForAlways(request) : action === "allow_once" ? "once" : undefined }, sessionId));
    },
    async answerQuestion(requestId: string, answers: Array<{ selected: string[]; custom?: string }> | undefined): Promise<void> {
      const entry = questions.get(requestId);
      if (!entry) throw new MobileError(404, "This question was already answered.");
      const { request } = entry;
      const { client } = await attach(entry.projectId);
      await client.answerUserInput(request.sessionId, request.runId, request.toolCallId, answers === undefined ? { status: "skipped" } : { status: "answered",
        answers: request.questions.map((question, index) => ({ id: question.id, selected: (answers[index]?.selected ?? []).filter(label => question.options.some(option => option.label === label)), text: answers[index]?.custom })) });
      questions.delete(requestId);
      emit("questions", { type: "resolved", decision: { requestId } });
    },
    /** 把一个文件存进会话所在项目的附件存储，返回发送时引用的路径。 */
    async store(sessionId: string, name: string, mimeType: string, bytes: Buffer): Promise<string> {
      return (await saveAttachment((await require(sessionId)).workspace.workspaceRoot, name, mimeType, bytes)).path;
    },
    async workspaceRoot(sessionId: string): Promise<string> { return (await require(sessionId)).workspace.workspaceRoot; },
    subscribe(channel: MobileEvents, listener: (value: MobileJson) => void): () => void {
      listeners[channel].add(listener);
      return () => { listeners[channel].delete(listener); };
    },
    event,
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      for (const state of open.values()) state.timeline.close();
      open.clear();
      for (const release of releases.splice(0)) release();
      const pending = [...attachments.values()];
      attachments.clear();
      await Promise.allSettled(pending.map(async entry => { const attached = await entry.catch(() => undefined); await attached?.client.close(); }));
    }
  };
}
export type MobileHost = ReturnType<typeof createMobileHost>;

/** 回复行的 ID 由它回答的用户消息派生，见 turnRows。 */
function anchorOf(rowId: string): string {
  return rowId.startsWith("a:") ? rowId.slice(2).replace(/:\d+$/u, "") : rowId;
}

function assertAccepted(result: unknown): void {
  const value = result as { accepted?: unknown; reason?: unknown } | undefined;
  if (value?.accepted === false) throw new Error(typeof value.reason === "string" ? value.reason : "The computer did not accept this.");
}

function approvalJson(pending: PendingPermissionSnapshot): MobileJson {
  const request = pending.request;
  return fitRemoteValue(redactSensitiveValue(clean({
    requestId: pending.requestId, threadId: pending.sessionId, type: request.requireFullYes ? "danger" : undefined, title: request.title,
    metadata: clean({ toolCallId: pending.toolCallId, command: request.command ?? request.preview ?? request.diff, description: request.details,
      requireFullYes: request.requireFullYes, canRemember: request.canRemember !== false })
  })) as MobileJson, 256 * 1024);
}

const questionId = (request: PendingUserInput): string => `${request.runId}:${request.toolCallId}`;
function questionJson(request: PendingUserInput): MobileJson {
  return { requestId: questionId(request), threadId: request.sessionId, source: "AskUserQuestion", metadata: { toolCallId: request.toolCallId },
    questions: request.questions.map(question => ({ header: "", question: question.question, multiSelect: question.multiSelect, allowCustomAnswer: true, options: question.options })) };
}
