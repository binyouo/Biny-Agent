import { z } from "zod";
import type { RuntimeHostClient } from "../runtime/host/client.js";
import { queuedMessageIds, type InteractiveRuntimeSnapshot, type PendingPermissionSnapshot } from "../runtime/agentEvents.js";
import { listSessionCatalog, querySessionCatalog, type SessionCatalogItem } from "../session/catalog.js";
import { readSessionMessages } from "../session/inspection.js";
import { redactSecrets, redactSensitiveValue } from "../utils/secrets.js";
import { userInputResponseSchema } from "../runtime/userInput.js";
import { createRemoteSessionTimeline, fitRemoteValue, type RemoteSessionTimeline } from "./timeline.js";
import { personalActionSchema, personalEmojiSchema, personalQuietHoursSchema, type PersonalAction, type PersonalPermissions, type PersonalQuietHours } from "../runtime/personalPolicy.js";
import type { PersonalOverview } from "../runtime/personalOverview.js";
import type { PersonalPreference } from "../runtime/personalPreferences.js";
import type { RemoteLanCandidates } from "./lan.js";
import { readAttachment, type AgentAttachment } from "../attachments/store.js";
import { attachmentRelativePath } from "../attachments/paths.js";
import type { RemoteFrame } from "./crypto.js";
import { createRemoteMobilePeer } from "./mobile/peer.js";
import { createRemoteUploads, remoteUploadBeginFields, remoteUploadChunkFields } from "./upload.js";
import { readRemoteThumbnail, type RemoteThumbnailRenderer } from "./thumbnail.js";
import { createRemoteScreenSession, remoteRtcCandidateSchema, remoteScreenInputSchema, remoteScreenQualities, remoteScreenViewSchema, type RemoteScreenDevice, type RemoteScreenHost, type RemoteScreenSession } from "./screen.js";

const sessionId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,199}$/u);
const projectId = z.string().min(1).max(200);
const deviceLabel = z.string().trim().min(1).max(80);
// 与桌面端发送附件相同的引用；路径只能指向项目附件存储内的文件，读取时再由存储层校验。
const attachmentPath = z.string().max(600).refine(value => attachmentRelativePath(value) !== undefined, "Invalid attachment path.");
const attachmentReference = z.object({ path: attachmentPath,
  name: z.string().min(1).max(240), mimeType: z.string().max(200), size: z.number().int().min(0).optional() }).strict();
export const remoteDeviceSchema = z.object({ id: z.string().uuid(), name: deviceLabel, app: deviceLabel.optional() }).strict();
export type RemoteDeviceInfo = z.infer<typeof remoteDeviceSchema>;
export const remoteRequestSchema = z.discriminatedUnion("method", [
  z.object({ id: z.string().uuid(), method: z.literal("identify"), device: remoteDeviceSchema }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("projects") }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("sessions"), projectId, cursor: z.string().max(2048).optional() }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("recent"), pinned: z.boolean().optional() }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("pin"), projectId, sessionId, pinned: z.boolean() }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("delete"), projectId, sessionId }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("models"), projectId }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("model"), sessionId, alias: z.string().min(1).max(200) }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("running") }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("personal") }).strict(),
  // 个人助手的「今日」「例行任务」：只在 identify 声明 personalPages 时使用，旧版主机收到不认识的请求会关闭通道。
  z.object({ id: z.string().uuid(), method: z.literal("personal.overview") }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("personal.action"), action: personalActionSchema }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("personal.preferences"), add: z.string().trim().min(1).max(200).optional(), remove: z.string().regex(/^pref-[a-f0-9]{8}$/u).optional() }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("personal.settings"), quietHours: personalQuietHoursSchema.nullable().optional(), receiptEmoji: personalEmojiSchema.nullable().optional() }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("lan") }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("screen.start"), target: z.enum(["agent", "desktop"]), quality: z.enum(remoteScreenQualities).optional(), view: remoteScreenViewSchema.optional(), rtc: z.object({ audio: z.boolean() }).strict().optional() }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("screen.update"), quality: z.enum(remoteScreenQualities).optional(), view: remoteScreenViewSchema.optional(), audio: z.boolean().optional() }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("screen.rtc.answer"), sdp: z.string().min(1).max(200_000) }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("screen.rtc.ice"), candidate: remoteRtcCandidateSchema }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("screen.stop") }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("screen.ack"), seq: z.number().int().min(1) }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("screen.input"), event: remoteScreenInputSchema }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("open"), projectId, sessionId }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("create"), projectId }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("history"), sessionId, offset: z.number().int().min(0).optional() }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("timeline"), sessionId, turns: z.number().int().min(1).max(30).optional(), before: z.string().min(1).max(200).optional() }).strict(),
  // 与桌面输入框相同：有附件时文字可以为空；只有非图片附件、没有文字时由 Host 拒绝。
  z.object({ id: z.string().uuid(), method: z.literal("send"), sessionId, text: z.string().trim().max(32_000), attachments: z.array(attachmentReference).max(8).optional() }).strict()
    .refine(value => value.text.length > 0 || (value.attachments?.length ?? 0) > 0, "Message is empty."),
  z.object({ id: z.string().uuid(), method: z.literal("upload.begin"), sessionId, ...remoteUploadBeginFields }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("upload.chunk"), sessionId, ...remoteUploadChunkFields }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("upload.commit"), sessionId, uploadId: z.string().uuid(), sha256: z.string().regex(/^[0-9a-f]{64}$/iu) }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("upload.cancel"), sessionId, uploadId: z.string().uuid() }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("attachment.thumbnail"), sessionId, path: attachmentPath }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("cancel"), sessionId, runId: z.string().uuid() }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("permission"), sessionId, requestId: z.string().min(1).max(200), approved: z.boolean(), confirmation: z.string().max(10).optional(),
    action: z.enum(["allow_once", "allow_always", "deny", "deny_with_reason"]).optional(),
    scope: z.enum(["once", "command", "session", "tool", "path"]).optional(),
    message: z.string().trim().min(1).max(240).optional() }).strict()
    .refine(value => value.action === undefined || value.approved === value.action.startsWith("allow"), "Permission action does not match approval.")
    .refine(value => value.message === undefined || value.action === "deny_with_reason", "Only a reasoned denial carries a message.")
    .refine(value => value.action === "allow_always" || value.scope === undefined || value.scope === "once", "Only session approvals can be remembered."),
  z.object({ id: z.string().uuid(), method: z.literal("answer"), sessionId, runId: z.string().min(1).max(200), toolCallId: z.string().min(1).max(200), response: userInputResponseSchema }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("react"), sessionId, messageId: z.string().min(1).max(200), emoji: personalEmojiSchema, remove: z.boolean() }).strict()
]);
export type RemoteRequest = z.infer<typeof remoteRequestSchema>;
export interface RemoteView {
  sessionId: string;
  model: string;
  modelAlias: string;
  state: { kind: "idle" | "maintenance" } | { kind: "runs"; activeRun: { runId: string }; pendingPermission?: PendingPermissionSnapshot };
  /** 当前回合结束后依次发送的消息。 */
  queued?: Array<{ messageId: string; content: string }>;
}

/** 手机「运行中」列表的一行；等待授权或回答时手机在任意页面提醒。 */
export interface RemoteRunningItem {
  projectId: string;
  projectName: string;
  sessionId: string;
  title: string;
  runId: string;
  waitingPermission: boolean;
  waitingInput: boolean;
  background?: boolean;
}

export interface RemoteSessionItem {
  id: string;
  title: string;
  projectId: string;
  projectName: string;
  updatedAt: string;
  pinned: boolean;
}

function view(snapshot: InteractiveRuntimeSnapshot): RemoteView {
  const state = snapshot.state;
  // 待授权的 diff 和排队消息没有长度上限，整体收进单条加密消息的预算。
  return fitRemoteValue(redactSensitiveValue({ sessionId: snapshot.info.sessionId, model: snapshot.info.modelLabel, modelAlias: snapshot.info.modelAlias,
    state: state.kind === "runs" ? { kind: state.kind, activeRun: { runId: state.activeRun.runId }, pendingPermission: state.pendingPermission } : { kind: state.kind },
    queued: snapshot.queuedMessages?.some(item => !item.answered) ? snapshot.queuedMessages.filter(item => !item.answered).map(item => ({ messageId: item.messageId, content: item.content })) : undefined }) as RemoteView);
}

/** 个人助手的后台会话不进手机的会话列表，置顶后照常显示。 */
export function listed(item: SessionCatalogItem): boolean {
  return !item.background || item.pinned === true;
}

export function sessionItem(workspace: RemoteWorkspace, item: SessionCatalogItem): RemoteSessionItem {
  return { id: item.id, title: redactSecrets(item.title ?? item.summary.firstUserMessage ?? item.id).slice(0, 160),
    projectId: workspace.id, projectName: workspace.name, updatedAt: item.summary.updatedAt, pinned: item.pinned === true };
}

// 排队的消息在回合结束后合并成新一轮，原消息 ID 不再出现在运行记录里；记住最近排队过的 ID，
// 让重连后的重发不会再排一次。只在本进程内有效：主机重启时排队消息本身也已丢失，重发是正确的。
const queuedSends = new Set<string>();
const maxQueuedSends = 500;
function rememberQueuedSend(key: string): void {
  queuedSends.add(key);
  if (queuedSends.size > maxQueuedSends) queuedSends.delete(queuedSends.values().next().value!);
}

/** 发一条消息，桌面窗口和手机应用共用：空闲时开始一轮，运行中排到当前回合之后（steer 时并入当前回合）。 */
export async function sendRemoteMessage(client: RuntimeHostClient, sessionId: string,
  message: { id: string; text: string; load(): Promise<AgentAttachment[]>; delivery?: "queue" | "steer" }): Promise<unknown> {
  const ids = { runId: message.id, messageId: message.id, turnId: message.id };
  // 客户端在结果未知时用同一 ID 重发：已经受理（直接运行，或排在当前回合之后）就返回原结果，不再执行一遍。
  const sent = `${sessionId}\0${message.id}`;
  const admitted = await client.inspectRun(message.id).catch(() => undefined) as { runId?: unknown } | undefined;
  if (admitted?.runId === message.id || queuedSends.has(sent)) return { runId: message.id, messageId: message.id, duplicate: true };
  const attachments = await message.load();
  const running = (): boolean => { try { return client.getSnapshot(sessionId).state.kind === "runs"; } catch { return false; } };
  if (!running()) return await client.submitRunForSession(sessionId, message.text, attachments, ids);
  // 回合恰好在这之间结束时改为直接发送。
  try {
    const queued = await client.queueRunMessageForSession(sessionId, message.text, message.delivery ?? "queue", attachments, ids);
    rememberQueuedSend(sent);
    return queued;
  } catch (error) {
    if (running()) throw error;
    return await client.submitRunForSession(sessionId, message.text, attachments, ids);
  }
}

const recentLimit = 40;
// 运行状态变化往往成串到达（工具开始、授权请求、快照），合并后再重算一次运行中列表。
const runningSettleMs = 250;
const streamingEvents = new Set(["assistant.delta", "reasoning.delta", "tool.progress", "tool.input"]);

export interface RemotePeerSession {
  identify(device: RemoteDeviceInfo): { hostName?: string };
  screenDevice?(device: RemoteDeviceInfo): RemoteScreenDevice;
  /** 局域网直连的候选地址；没有开放直连时为 null。未提供时不支持直连。 */
  lan?(): RemoteLanCandidates | null;
}

/** 手机应用的隧道：HTTP 请求与 WebSocket 帧。 */
export interface RemoteMobilePeer {
  receive(frame: RemoteFrame): void;
  close(): Promise<void>;
}

export interface RemotePeerApi {
  handle(request: RemoteRequest): Promise<unknown>;
  /** 这条通道的对端是手机应用时启用，代替 handle；随 close 一起释放。 */
  mobile?(send: (frame: unknown) => void, close: () => void): RemoteMobilePeer;
  close(): void | Promise<void>;
}

export interface RemoteWorkspace {
  id: string;
  name: string;
  path: string;
  workspaceRoot: string;
}
export interface RemoteHostProvider {
  appVersion?: string;
  list(): Promise<RemoteWorkspace[]>;
  attach(projectId: string): Promise<{ workspaceRoot: string; client: RuntimeHostClient }>;
  pinSession?(projectId: string, sessionId: string, pinned: boolean): Promise<void>;
  deleteSession?(projectId: string, sessionId: string): Promise<void>;
  renameSession?(projectId: string, sessionId: string, title: string): Promise<void>;
  archiveSession?(projectId: string, sessionId: string, archived: boolean): Promise<void>;
  screen?: RemoteScreenHost;
  personal?(): Promise<{ projectId: string; sessionId: string; title: string }>;
  /** 新建一条空会话作为个人助手的主对话；换下来的由 pastPersonal 列出。 */
  newPersonal?(): Promise<{ sessionId: string }>;
  pastPersonal?(): Promise<Array<{ sessionId: string; title: string }>>;
  /** 运行时已经在电脑上启动的项目；手机查看运行中列表时一并接入，接入它们不会再启动新的 Host。 */
  resident?(): string[];
  /** 不在项目列表里、但运行状态仍要告诉手机的工作区（个人助手主对话的主动问候、等待授权）。 */
  listHidden?(): Promise<RemoteWorkspace[]>;
  /** 历史附件图片的缩略图渲染；未提供时手机不请求缩略图，只显示文件名。 */
  thumbnail?: RemoteThumbnailRenderer;
  /** 个人助手的「今日」「例行任务」、偏好和安静时段；未提供时手机不显示这些页面。 */
  personalPages?: RemotePersonalPages;
}

export interface RemotePersonalPages {
  subscribe?(listener: () => void): () => void;
  overview(): Promise<PersonalOverview>;
  act(action: PersonalAction): Promise<void>;
  /** 加或删一条偏好，返回现在的列表；都不传时只读。 */
  preferences(change: { add?: string; remove?: string }): Promise<PersonalPreference[]>;
  /** 个人助手能做什么；手机只显示，修改在电脑上。 */
  rules?(): Promise<{ reportResults: boolean; proactive: boolean; permissions: PersonalPermissions }>;
  /** 改安静时段或回执表情（null 关闭，不传不改），返回现在的值。 */
  settings(patch: { quietHours?: PersonalQuietHours | null; receiptEmoji?: string | null }): Promise<{ quietHours: PersonalQuietHours | null; receiptEmoji: string | null }>;
}

export function createRemotePeerApi(provider: RemoteHostProvider, emit: (value: unknown) => void, session?: RemotePeerSession): RemotePeerApi {
  let selected: { sessionId: string; workspaceRoot: string; client: RuntimeHostClient; timeline: RemoteSessionTimeline } | undefined;
  let closed = false;
  let identified: RemoteDeviceInfo | undefined;
  let rejected = false;
  let screen: RemoteScreenSession | undefined;
  const uploads = createRemoteUploads();
  const attachments = new Map<string, Promise<{ workspaceRoot: string; client: RuntimeHostClient }>>();
  const releases: Array<() => void> = [];
  // 手机读过一次运行中列表后开始跟踪：已接入项目的运行状态变化时，列表有变化才推送整份列表。
  let runningWatched = false;
  let runningTimer: ReturnType<typeof setTimeout> | undefined;
  let runningSent: string | undefined;
  let runningReads: Promise<unknown> = Promise.resolve();
  const runningWorkspaces = async (): Promise<RemoteWorkspace[]> => [...await provider.list(), ...await provider.listHidden?.() ?? []];
  const listRunning = async (): Promise<RemoteRunningItem[]> => {
    const entries = await Promise.allSettled([...attachments.entries()].map(async ([projectId, pending]) => ({ projectId, attached: await pending })));
    const workspaces = new Map((await runningWorkspaces()).map(workspace => [workspace.id, workspace]));
    const items: RemoteRunningItem[] = [];
    for (const entry of entries) {
      if (entry.status !== "fulfilled") continue;
      const workspace = workspaces.get(entry.value.projectId);
      if (!workspace) continue;
      const client = entry.value.attached.client;
      const sessions = (await client.listRuntimeSessions()).filter(session => session.snapshot.state.kind === "runs");
      if (sessions.length === 0) continue;
      // 标题读不到时退回会话 ID，不能让一个项目的目录问题吞掉整份运行中列表。
      const catalog = await listSessionCatalog(workspace.workspaceRoot).catch(() => []);
      for (const session of sessions) {
        const state = session.snapshot.state;
        if (state.kind !== "runs") continue;
        const item = catalog.find(candidate => candidate.id === session.sessionId);
        // 提问不在运行快照里，只能向 Host 查询；查询失败按没有提问处理，不影响其它会话。
        const waitingInput = state.pendingPermission === undefined && (await client.pendingUserInput(session.sessionId).catch(() => [])).length > 0;
        items.push({ projectId: workspace.id, projectName: workspace.name, sessionId: session.sessionId,
          title: item ? sessionItem(workspace, item).title : session.sessionId, runId: state.activeRun.runId,
          ...(item?.background ? { background: true } : {}), waitingPermission: state.pendingPermission !== undefined, waitingInput });
      }
    }
    return items;
  };
  // 读取串行执行，保证先读到的结果先发出，手机不会被旧列表覆盖。
  const readRunning = (): Promise<RemoteRunningItem[]> => {
    const read = runningReads.then(async () => {
      const items = await listRunning();
      runningSent = JSON.stringify(items);
      return items;
    });
    runningReads = read.catch(() => undefined);
    return read;
  };
  const scheduleRunning = (): void => {
    if (!runningWatched || closed || runningTimer) return;
    runningTimer = setTimeout(() => {
      runningTimer = undefined;
      const previous = runningSent;
      void readRunning().then(items => {
        if (!closed && JSON.stringify(items) !== previous) emit({ t: "running", items });
      }, () => undefined);
    }, runningSettleMs);
  };
  const attach = (id: string): Promise<{ workspaceRoot: string; client: RuntimeHostClient }> => {
    if (closed) return Promise.reject(new Error("Remote peer is closed."));
    let pending = attachments.get(id);
    if (!pending) {
      pending = provider.attach(id).then(async entry => {
        if (closed) {
          await entry.client.close().catch(() => undefined);
          throw new Error("Remote peer is closed.");
        }
        releases.push(entry.client.subscribeAllRuntimeEvents(update => {
          const event = update.event;
          const streaming = event !== undefined && streamingEvents.has(event.type);
          if (!streaming) scheduleRunning();
          // 贴回主对话只需写一条消息，可能在两次运行列表刷新之间就结束。
          if (!closed && runningWatched && event?.type === "run.completed" && /^notice-[a-f0-9]{40}$/u.test(event.runId)) {
            emit({ t: "personal.notice", projectId: id, sessionId: event.sessionId, runId: event.runId });
          }
          if (selected?.client !== entry.client || update.snapshot.info.sessionId !== selected.sessionId) return;
          if (event) selected.timeline.observe(event);
          if (event?.type === "message.reactions") { emit({ t: "reactions", sessionId: selected.sessionId, messageId: event.messageId, reactions: event.reactions }); return; }
          if (streaming) return;
          emit({ t: "update", view: view(update.snapshot), event: event?.type });
        }));
        return entry;
      });
      attachments.set(id, pending);
      void pending.catch(() => { if (attachments.get(id) === pending) attachments.delete(id); });
    }
    return pending;
  };
  let mobile: RemoteMobilePeer | undefined;
  return {
    mobile(send, closeChannel) {
      mobile ??= createRemoteMobilePeer(provider, session, send, closeChannel);
      return mobile;
    },
    async close() {
      if (closed) return;
      closed = true;
      await mobile?.close();
      clearTimeout(runningTimer);
      uploads.clear();
      await screen?.close();
      selected?.timeline.close();
      selected = undefined;
      for (const release of releases.splice(0)) release();
      const pending = [...attachments.values()];
      attachments.clear();
      await Promise.allSettled(pending.map(async entry => { const attached = await entry.catch(() => undefined); if (attached) await attached.client.close(); }));
    },
    async handle(request) {
      if (rejected) throw new Error("This device was removed by the host.");
      if (request.method === "identify") {
        if (identified) throw new Error("Device is already identified on this channel.");
        let host: { hostName?: string };
        try { host = session?.identify(request.device) ?? {}; }
        catch (error) { rejected = true; throw error; }
        identified = request.device;
        if (provider.personalPages?.subscribe) releases.push(provider.personalPages.subscribe(() => {
          if (!closed) emit({ t: "personal.changed" });
        }));
        // 隧道即时回复 projects 探测，客户端据此可以在请求迟迟没有回复时提前确认通道。
        // lan / screenRtc：旧版主机收到不认识的请求或字段会关闭通道，客户端只在这里声明支持时才使用。
        return { host: { name: host.hostName }, immediateProbe: true, attachmentThumbnails: provider.thumbnail ? true : undefined,
          lan: session?.lan ? true : undefined, screenRtc: provider.screen?.rtc ? true : undefined, personalPages: provider.personalPages ? true : undefined };
      }
      if (request.method === "lan") {
        if (!identified) throw new Error("Identify this device before sending other requests.");
        return session?.lan?.() ?? null;
      }
      // 设备登记是在线列表与移除的依据；未登记的通道不能读取项目或驱动会话。
      if (!identified) throw new Error("Identify this device before sending other requests.");
      if (request.method === "screen.start" || request.method === "screen.update" || request.method === "screen.stop" || request.method === "screen.ack" || request.method === "screen.input" || request.method === "screen.rtc.answer" || request.method === "screen.rtc.ice") {
        if (!provider.screen) throw new Error("This host does not support viewing its screen.");
        if (!identified || !session?.screenDevice) throw new Error("Update the Biny app to view this computer's screen.");
        screen ??= createRemoteScreenSession(provider.screen, session.screenDevice(identified), emit);
        if (request.method === "screen.start") return await screen.start(request.target, request.quality, request.rtc, request.view);
        if (request.method === "screen.update") { await screen.update({ quality: request.quality, view: request.view, audio: request.audio }); return { ok: true }; }
        if (request.method === "screen.rtc.answer") { await screen.rtcAnswer(request.sdp); return { ok: true }; }
        if (request.method === "screen.rtc.ice") { await screen.rtcCandidate(request.candidate); return { ok: true }; }
        if (request.method === "screen.stop") { await screen.stop(); return { stopped: true }; }
        if (request.method === "screen.ack") { screen.ack(request.seq); return { ok: true }; }
        await screen.input(request.event);
        return { ok: true };
      }
      if (request.method === "projects") {
        const items = await provider.list();
        return { items: items.map(({ id, name, path }) => ({ id, name, path })) };
      }
      if (request.method === "sessions") {
        const workspace = (await provider.list()).find(item => item.id === request.projectId);
        if (!workspace) throw new Error("Unknown project.");
        const page = await querySessionCatalog(workspace.workspaceRoot, { limit: 20, cursor: request.cursor, includeArchived: false });
        return { items: page.items.filter(listed).map(item => sessionItem(workspace, item)), nextCursor: page.nextCursor, revisionChanged: page.revisionChanged };
      }
      if (request.method === "recent") {
        const workspaces = await provider.list();
        const pages = await Promise.allSettled(workspaces.map(async workspace =>
          (await listSessionCatalog(workspace.workspaceRoot)).filter(item => !item.archived && listed(item)).map(item => sessionItem(workspace, item))));
        const failed = pages.find(page => page.status === "rejected");
        if (failed && pages.every(page => page.status === "rejected")) throw failed.reason;
        const items = pages.flatMap(page => page.status === "fulfilled" ? page.value : [])
          .filter(item => request.pinned !== true || item.pinned)
          .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
          .slice(0, recentLimit);
        return { items };
      }
      if (request.method === "pin" || request.method === "delete") {
        if (!(await provider.list()).some(item => item.id === request.projectId)) throw new Error("Unknown project.");
        if (request.method === "pin") {
          if (!provider.pinSession) throw new Error("This host does not support pinning sessions.");
          await provider.pinSession(request.projectId, request.sessionId, request.pinned);
          return { pinned: request.pinned };
        }
        if (!provider.deleteSession) throw new Error("This host does not support deleting sessions.");
        await provider.deleteSession(request.projectId, request.sessionId);
        if (selected?.sessionId === request.sessionId) { selected.timeline.close(); selected = undefined; }
        return { deleted: true };
      }
      if (request.method === "models") {
        const choices = await (await attach(request.projectId)).client.listModels();
        return { items: choices.map(choice => ({ alias: choice.alias, displayName: choice.displayName, provider: choice.provider })) };
      }
      if (request.method === "personal") {
        if (!provider.personal) throw new Error("This host does not provide a personal assistant.");
        return await provider.personal();
      }
      if (request.method === "personal.overview" || request.method === "personal.action" || request.method === "personal.preferences" || request.method === "personal.settings") {
        const pages = provider.personalPages;
        if (!pages) throw new Error("This host does not provide the personal assistant's pages.");
        if (request.method === "personal.overview") return fitRemoteValue(await pages.overview());
        if (request.method === "personal.action") { await pages.act(request.action); return { ok: true }; }
        if (request.method === "personal.preferences") return { items: await pages.preferences({ add: request.add, remove: request.remove }) };
        return await pages.settings({ quietHours: request.quietHours, receiptEmoji: request.receiptEmoji });
      }
      if (request.method === "running") {
        // 汇总这台手机已接入的项目，以及电脑上已经在运行的项目；不为查状态去启动其它项目的 Host。
        const visible = new Set((await runningWorkspaces()).map(workspace => workspace.id));
        await Promise.allSettled((provider.resident?.() ?? []).filter(id => visible.has(id)).map(id => attach(id)));
        runningWatched = true;
        return { items: await readRunning() };
      }
      if (request.method === "open" || request.method === "create") {
        const attached = await attach(request.projectId);
        const result = await attached.client.ensureSession({ sessionId: request.method === "open" ? request.sessionId : undefined, focus: false });
        const sessionId = result.sessionId;
        // 重新打开同一会话（重连核对、切换模型后）不打断进行中的上传；换了会话才丢弃。
        if (selected?.sessionId !== sessionId) uploads.clear();
        selected?.timeline.close();
        selected = { sessionId, workspaceRoot: attached.workspaceRoot, client: attached.client,
          timeline: createRemoteSessionTimeline(attached.workspaceRoot, sessionId, turn => emit({ t: "turn", sessionId, turn }),
            () => { try { return queuedMessageIds(attached.client.getSnapshot(sessionId)); } catch { return []; } }) };
        return view(result.snapshot);
      }
      if (!selected || request.sessionId !== selected.sessionId) throw new Error("Session selection changed. Select the session again before continuing.");
      const active = selected;
      if (request.method === "history") {
        const page = await readSessionMessages(active.workspaceRoot, active.sessionId, { offset: request.offset ?? 0, limit: 20, full: true, fromEnd: request.offset === undefined });
        return fitRemoteValue({ ...page, messages: page.messages.map(({ parts: _parts, ...message }) => message) });
      }
      if (request.method === "timeline") return await active.timeline.read(request.turns ?? 12, request.before);
      if (request.method === "upload.begin") return uploads.begin(active.workspaceRoot, active.sessionId, request);
      if (request.method === "upload.chunk") return uploads.chunk(active.sessionId, request.uploadId, request.index, request.data);
      if (request.method === "upload.commit") return await uploads.commit(active.sessionId, request.uploadId, request.sha256);
      if (request.method === "upload.cancel") { uploads.cancel(active.sessionId, request.uploadId); return { cancelled: true }; }
      if (request.method === "attachment.thumbnail") {
        if (!provider.thumbnail) throw new Error("This host does not support attachment thumbnails.");
        return await readRemoteThumbnail(active.workspaceRoot, request.path, provider.thumbnail);
      }
      if (request.method === "send") {
        return await sendRemoteMessage(active.client, active.sessionId, { id: request.id, text: request.text, load: async () => {
          // 与桌面端发送相同：按引用从项目附件存储读出附件再交给 Host，图片随消息作为原生媒体发送。
          const attachments: AgentAttachment[] = [];
          for (const reference of request.attachments ?? []) {
            const loaded = await readAttachment(active.workspaceRoot, reference).catch(() => undefined);
            if (!loaded) throw new Error(`附件文件不可读取：${reference.name}。请重新添加附件后重试。`);
            attachments.push(loaded);
          }
          return attachments;
        } });
      }
      if (request.method === "cancel") return await active.client.cancelRunRequest(request.runId, "cancelled", active.sessionId);
      if (request.method === "answer") return await active.client.answerUserInput(active.sessionId, request.runId, request.toolCallId, request.response);
      if (request.method === "react") {
        const result = await active.client.messageReact(active.sessionId, request.messageId, request.emoji, { by: "user", remove: request.remove });
        if (!result.accepted) throw new Error(result.reason ?? "The host did not accept the reaction.");
        return { reactions: result.result };
      }
      if (request.method === "model") {
        const info = await active.client.switchModel(request.alias, undefined, active.sessionId);
        return { modelAlias: info.modelAlias, model: info.modelLabel };
      }
      return await active.client.answerPermissionRequest(request.requestId, { approved: request.approved, confirmation: request.confirmation, action: request.action, scope: request.scope, message: request.message }, active.sessionId);
    }
  };
}
