import { readRemoteWorkspaceBinding } from "../remoteHosts/workspace.js";
import { browserCommand, terminalCommand, type WorkspacePeer } from "./workspace.js";
import { z } from "zod";
import type { RuntimeHostClient } from "../runtime/host/client.js";
import type { InteractiveRuntimeSnapshot, PendingPermissionSnapshot } from "../runtime/agentEvents.js";
import { listSessionCatalog, querySessionCatalog, type SessionCatalogItem } from "../session/catalog.js";
import { readSessionMessages } from "../session/inspection.js";
import { redactSecrets, redactSensitiveValue } from "../utils/secrets.js";
import { userInputResponseSchema } from "../runtime/userInput.js";
import { createRemoteSessionTimeline, fitRemoteValue, type RemoteSessionTimeline } from "./timeline.js";
import { personalActionSchema, personalEmojiSchema, personalQuietHoursSchema, type PersonalAction, type PersonalQuietHours } from "../runtime/personalPolicy.js";
import type { PersonalOverview } from "../runtime/personalOverview.js";
import type { PersonalPresence } from "../runtime/personalPresence.js";
import type { PersonalPreference } from "../runtime/personalPreferences.js";
import type { RemoteLanCandidates } from "./lan.js";
import { readAttachment, type AgentAttachment } from "../attachments/store.js";
import { attachmentRelativePath } from "../attachments/paths.js";
import path from "node:path";
import { listRemoteDirectory, readRemoteFile, remoteFilePath } from "./files.js";
import { createRemoteImages } from "./image.js";
import { remoteMemoryItem, remoteMemoryPageSize, searchRemoteMemory, type RemoteMemoryStore } from "./memory.js";
import { modelThinkingSelections, type ThinkingSelection } from "../llm/modelThinking.js";
import { thinkingLevelSchema } from "../config/schema.js";
import { createRemoteSearch } from "./search.js";
import { createRemoteUploads, remoteUploadBeginFields, remoteUploadChunkFields } from "./upload.js";
import { readRemoteThumbnail, type RemoteThumbnailRenderer } from "./thumbnail.js";
import { createRemoteScreenSession, remoteRtcCandidateSchema, remoteScreenInputSchema, remoteScreenQualities, remoteScreenViewSchema, type RemoteScreenDevice, type RemoteScreenHost, type RemoteScreenSession } from "./screen.js";

const sessionId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,199}$/u);
const projectId = z.string().min(1).max(200);
const filePath = z.string().min(1).max(2_000);
const memoryId = z.string().min(1).max(512);
const memoryContent = z.string().trim().min(1).max(4_000);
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
  z.object({ id: z.string().uuid(), method: z.literal("recent"), pinned: z.boolean().optional(), archived: z.literal(true).optional() }).strict(),
  // session.update、compact、recent 的 archived 只在 identify 声明 sessionMeta 时使用；一次只改一项。
  z.object({ id: z.string().uuid(), method: z.literal("session.update"), projectId, sessionId, title: z.string().trim().min(1).max(200).optional(), archived: z.boolean().optional(), read: z.literal(true).optional() }).strict()
    .refine(value => [value.title, value.archived, value.read].filter(item => item !== undefined).length === 1, "Change exactly one field."),
  z.object({ id: z.string().uuid(), method: z.literal("compact"), sessionId }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("pin"), projectId, sessionId, pinned: z.boolean() }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("delete"), projectId, sessionId }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("models"), projectId }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("model"), sessionId, alias: z.string().min(1).max(200), thinking: thinkingLevelSchema.optional() }).strict(),
  // context 和 model 的 thinking 只在 identify 声明 thinking 时使用。
  z.object({ id: z.string().uuid(), method: z.literal("context"), sessionId }).strict(),
  // 电脑上的长期记忆，只在 identify 声明 memory 时使用。
  z.object({ id: z.string().uuid(), method: z.literal("memory.list"), archived: z.literal(true).optional(), offset: z.number().int().min(0).optional() }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("memory.search"), query: z.string().trim().min(1).max(200) }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("memory.clear"), confirmed: z.literal(true) }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("memory.change"), change: z.discriminatedUnion("action", [
    z.object({ action: z.literal("add"), content: memoryContent }).strict(),
    z.object({ action: z.literal("update"), id: memoryId, content: memoryContent }).strict(),
    z.object({ action: z.enum(["archive", "restore", "delete"]), id: memoryId }).strict()
  ]) }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("running") }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("personal") }).strict(),
  // 个人助手的「今日」「例行任务」：只在 identify 声明 personalPages 时使用，旧版主机收到不认识的请求会关闭通道。
  z.object({ id: z.string().uuid(), method: z.literal("personal.overview") }).strict(),
  // 头像的状态：只在 identify 声明 personalPresence 时使用。第一次请求后状态变化会主动推送；seen 表示用户看过没做成的结果。
  z.object({ id: z.string().uuid(), method: z.literal("personal.presence"), seen: z.literal(true).optional() }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("personal.action"), action: personalActionSchema }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("personal.preferences"), add: z.string().trim().min(1).max(200).optional(), remove: z.string().regex(/^pref-[a-f0-9]{8}$/u).optional() }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("personal.settings"), quietHours: personalQuietHoursSchema.nullable().optional(), receiptEmoji: personalEmojiSchema.nullable().optional() }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("lan") }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("screen.start"), sessionId: sessionId.optional(), projectId: projectId.optional(), target: z.enum(["agent", "desktop"]), quality: z.enum(remoteScreenQualities).optional(), view: remoteScreenViewSchema.optional(), rtc: z.object({ audio: z.boolean() }).strict().optional() }).strict(),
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
  // delivery、runId 只在 identify 声明 steer 时使用，projectId 只在声明 replies 时使用：带上它就能回应没有打开的会话。
  z.object({ id: z.string().uuid(), method: z.literal("send"), projectId: projectId.optional(), sessionId, text: z.string().trim().max(32_000), attachments: z.array(attachmentReference).max(8).optional(),
    delivery: z.enum(["steer", "queue"]).optional(), runId: z.string().min(1).max(200).optional() }).strict()
    .refine(value => value.text.length > 0 || (value.attachments?.length ?? 0) > 0, "Message is empty.")
    .refine(value => (value.delivery === "steer") === (value.runId !== undefined), "Steering names the run it joins."),
  z.object({ id: z.string().uuid(), method: z.literal("queue.update"), sessionId, messageId: z.string().min(1).max(200), action: z.enum(["edit", "remove", "send"]), text: z.string().trim().max(32_000).optional() }).strict()
    .refine(value => (value.action === "edit") === (value.text !== undefined), "Only an edit carries text."),
  // 查找：带 sessionId 时在所选会话里找，不带时搜索全部对话。只在 identify 声明 search 时使用。
  z.object({ id: z.string().uuid(), method: z.literal("search"), sessionId: sessionId.optional(), query: z.string().trim().min(1).max(200) }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("upload.begin"), sessionId, ...remoteUploadBeginFields }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("upload.chunk"), sessionId, ...remoteUploadChunkFields }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("upload.commit"), sessionId, uploadId: z.string().uuid(), sha256: z.string().regex(/^[0-9a-f]{64}$/iu) }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("upload.cancel"), sessionId, uploadId: z.string().uuid() }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("attachment.thumbnail"), sessionId, path: attachmentPath }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("browser"), sessionId, projectId, command: browserCommand }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("terminal"), sessionId, projectId, command: terminalCommand }).strict(),
  // 这条对话改过的文件与所属项目的文件，只读：只在 identify 声明 files 时使用；files.reveal 另要声明 revealFile。
  z.object({ id: z.string().uuid(), method: z.literal("changes"), sessionId }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("changes.diff"), sessionId, path: filePath }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("files.list"), sessionId, path: filePath, showHidden: z.boolean().optional() }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("files.read"), sessionId, path: filePath }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("files.reveal"), sessionId, path: filePath }).strict(),
  // 原图分块读取：只在 identify 声明 fullImages 时使用。
  z.object({ id: z.string().uuid(), method: z.literal("attachment.read"), sessionId, path: attachmentPath, offset: z.number().int().min(0) }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("cancel"), sessionId, runId: z.string().uuid() }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("permission"), projectId: projectId.optional(), sessionId, requestId: z.string().min(1).max(200), approved: z.boolean(), confirmation: z.string().max(10).optional(),
    action: z.enum(["allow_once", "allow_always", "deny", "deny_with_reason"]).optional(),
    scope: z.enum(["once", "command", "session", "tool", "path"]).optional(),
    message: z.string().trim().min(1).max(240).optional() }).strict()
    .refine(value => value.action === undefined || value.approved === value.action.startsWith("allow"), "Permission action does not match approval.")
    .refine(value => value.message === undefined || value.action === "deny_with_reason", "Only a reasoned denial carries a message.")
    .refine(value => value.action === "allow_always" || value.scope === undefined || value.scope === "once", "Only session approvals can be remembered."),
  z.object({ id: z.string().uuid(), method: z.literal("answer"), projectId: projectId.optional(), sessionId, runId: z.string().min(1).max(200), toolCallId: z.string().min(1).max(200), response: userInputResponseSchema }).strict(),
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
  /** 等待授权的请求；手机据此在通知上直接允许一次或拒绝。fullYes 表示要输入 yes，不能一键允许。 */
  permission?: { requestId: string; title: string; fullYes: boolean };
  /** 等待回答的提问，只有一个问题时才带；手机据此在通知上用一句话回答。 */
  question?: { toolCallId: string; id: string; text: string };
}

/**
 * identify 声明的能力：旧版主机收到不认识的请求或字段会关闭通道，手机只在看到声明后才显示对应入口。
 * steer：send 的 delivery 与 queue.update；fullImages：attachment.read；search：在会话里查找；
 * replies：send、permission、answer 可以带 projectId，不必先打开那条会话；files：changes、changes.diff、files.list、files.read。
 * thinking：context，以及 model 的 thinking。
 * 会话管理、在电脑上定位文件和记忆要主机提供才声明：sessionMeta、revealFile、memory。
 */
export const remoteFeatures = ["steer", "fullImages", "search", "replies", "files", "fileDetails", "thinking"] as const;

/** 当前对话的思考强度和上下文用量；模型不能调时 levels 为空，还没有用量时没有 usage。 */
export interface RemoteContext {
  thinking: ThinkingSelection;
  levels: ThinkingSelection[];
  /** window 不确定（只是兜底值）时不带，手机只显示用了多少。 */
  usage?: { used: number; window?: number; estimated: boolean };
}

export interface RemoteSessionItem {
  id: string;
  title: string;
  projectId: string;
  projectName: string;
  updatedAt: string;
  pinned: boolean;
  /** 电脑记录的已读状态；从没标记过时没有，手机按自己的记录判断。 */
  unread?: boolean;
}

/** 手机「改动」页的一行；diff 较大，点开时再用 changes.diff 读取。 */
export interface RemoteFileChange {
  path: string;
  /** 移动前的路径。 */
  from?: string;
  operation: "create" | "update" | "delete" | "move";
  added: number;
  removed: number;
  writing: boolean;
}
const maxChanges = 500;
/** 压缩要等模型写完摘要，可能超过手机等回复的时间；先等这么久，把立即出现的失败告诉手机。 */
const compactReplyMs = 8_000;

function view(snapshot: InteractiveRuntimeSnapshot): RemoteView {
  const state = snapshot.state;
  // 待授权的 diff 和排队消息没有长度上限，整体收进单条加密消息的预算。
  return fitRemoteValue(redactSensitiveValue({ sessionId: snapshot.info.sessionId, model: snapshot.info.modelLabel, modelAlias: snapshot.info.modelAlias,
    state: state.kind === "runs" ? { kind: state.kind, activeRun: { runId: state.activeRun.runId }, pendingPermission: state.pendingPermission } : { kind: state.kind },
    queued: snapshot.queuedMessages?.length ? snapshot.queuedMessages.map(item => ({ messageId: item.messageId, content: item.content })) : undefined }) as RemoteView);
}

/** 个人助手的后台会话不进手机的会话列表，置顶后照常显示。 */
function listed(item: SessionCatalogItem): boolean {
  return !item.background || item.pinned === true;
}

function sessionItem(workspace: RemoteWorkspace, item: SessionCatalogItem): RemoteSessionItem {
  return { id: item.id, title: redactSecrets(item.title ?? item.summary.firstUserMessage ?? item.id).slice(0, 160),
    projectId: workspace.id, projectName: workspace.name, updatedAt: item.summary.updatedAt, pinned: item.pinned === true, unread: item.unread };
}

// 排队的消息在回合结束后合并成新一轮，原消息 ID 不再出现在运行记录里；记住最近排队过的 ID，
// 让重连后的重发不会再排一次。只在本进程内有效：主机重启时排队消息本身也已丢失，重发是正确的。
const queuedSends = new Set<string>();
const maxQueuedSends = 500;
function rememberQueuedSend(key: string): void {
  queuedSends.add(key);
  if (queuedSends.size > maxQueuedSends) queuedSends.delete(queuedSends.values().next().value!);
}

const recentLimit = 40;
const archivedLimit = 200;
// 运行状态变化往往成串到达（工具开始、授权请求、快照），合并后再重算一次运行中列表。
const runningSettleMs = 250;
const streamingEvents = new Set(["assistant.delta", "reasoning.delta", "tool.progress", "tool.input"]);

export interface RemotePeerSession {
  identify(device: RemoteDeviceInfo): { hostName?: string };
  screenDevice?(device: RemoteDeviceInfo): RemoteScreenDevice;
  /** 局域网直连的候选地址；没有开放直连时为 null。未提供时不支持直连。 */
  lan?(): RemoteLanCandidates | null;
}

export interface RemotePeerApi {
  handle(request: RemoteRequest): Promise<unknown>;
  close(): void | Promise<void>;
}

export interface RemoteWorkspace {
  id: string;
  name: string;
  path: string;
  workspaceRoot: string;
}
export interface RemoteHostProvider {
  list(): Promise<RemoteWorkspace[]>;
  attach(projectId: string): Promise<{ workspaceRoot: string; client: RuntimeHostClient }>;
  pinSession?(projectId: string, sessionId: string, pinned: boolean): Promise<void>;
  deleteSession?(projectId: string, sessionId: string): Promise<void>;
  /** 改名、归档或标为已读；未提供时手机不显示这些操作。 */
  updateSession?(projectId: string, sessionId: string, change: { title?: string; archived?: boolean; read?: true }): Promise<void>;
  /** 在电脑的文件管理器里选中一个文件；不用默认程序打开，手机不能借此运行项目里的脚本。 */
  revealFile?(file: string): void;
  /** 电脑上的长期记忆；未提供时手机没有记忆页。 */
  memory?: RemoteMemoryStore;
  screen?: RemoteScreenHost;
  workspace?(project: RemoteWorkspace, sessionId: string, device: RemoteDeviceInfo): WorkspacePeer;
  personal?(): Promise<{ projectId: string; sessionId: string; title: string }>;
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
  /** 头像的作息、活动和情绪。 */
  presence?: {
    read(): Promise<PersonalPresence>;
    subscribe(listener: (presence: PersonalPresence) => void): () => void;
    acknowledge(): void;
  };
  overview(): Promise<PersonalOverview>;
  act(action: PersonalAction): Promise<void>;
  /** 加或删一条偏好，返回现在的列表；都不传时只读。 */
  preferences(change: { add?: string; remove?: string }): Promise<PersonalPreference[]>;
  /** 改安静时段或回执表情（null 关闭，不传不改），返回现在的值。 */
  settings(patch: { quietHours?: PersonalQuietHours | null; receiptEmoji?: string | null }): Promise<{ quietHours: PersonalQuietHours | null; receiptEmoji: string | null }>;
}

interface RemoteTarget { sessionId: string; workspaceRoot: string; client: RuntimeHostClient }

function isRunning(target: RemoteTarget): boolean {
  try { return target.client.getSnapshot(target.sessionId).state.kind === "runs"; } catch { return false; }
}

/**
 * 空闲时直接开始一轮；运行中按 delivery 插进这一轮或排在它之后。回复里的 delivery 是实际结果：
 * 想插进去时那一轮已经结束或不再接收，就改为排队或直接开始，消息不会丢。
 */
async function deliver(target: RemoteTarget, request: Extract<RemoteRequest, { method: "send" }>): Promise<{ accepted?: true; runId: string; messageId: string; delivery?: "run" | "steer" | "queue"; duplicate?: true }> {
  const { client, sessionId, workspaceRoot } = target;
  const ids = { runId: request.id, messageId: request.id, turnId: request.id };
  // 手机待发队列在结果未知时用同一 ID 重发：已经受理（直接运行，或排在当前回合之后）就返回原结果，不再执行一遍。
  const sent = `${sessionId}\0${request.id}`;
  const admitted = await client.inspectRun(request.id).catch(() => undefined) as { runId?: unknown } | undefined;
  if (admitted?.runId === request.id || queuedSends.has(sent)) return { runId: request.id, messageId: request.id, duplicate: true };
  // 与桌面端发送相同：按引用从项目附件存储读出附件再交给 Host，图片随消息作为原生媒体发送。
  const attachments: AgentAttachment[] = [];
  for (const reference of request.attachments ?? []) {
    const loaded = await readAttachment(workspaceRoot, reference).catch(() => undefined);
    if (!loaded) throw new Error(`附件文件不可读取：${reference.name}。请重新添加附件后重试。`);
    attachments.push(loaded);
  }
  for (const delivery of request.delivery === "steer" ? ["steer", "queue"] as const : ["queue"] as const) {
    if (!isRunning(target)) break;
    // Host 拒绝时返回 accepted: false 而不是抛错；抛错是连接问题，结果未知，不能换个方式再送一次。
    const queued = await client.queueRunMessageForSession(sessionId, request.text, delivery, attachments, ids, delivery === "steer" ? request.runId : undefined);
    if (queued.accepted && queued.result) {
      rememberQueuedSend(sent);
      return { accepted: true, ...queued.result, delivery };
    }
    // 快照可能还没跟上刚结束的那一轮，以 Host 给的原因为准。
    if (delivery === "queue" && isRunning(target) && !/no active run/u.test(queued.reason ?? "")) throw new Error(queued.reason ?? "The host did not accept this message.");
  }
  const started = await client.submitRunForSession(sessionId, request.text, attachments, ids);
  if (!started.accepted) throw new Error(started.reason ?? "The host did not accept this message.");
  return { accepted: true, runId: request.id, messageId: request.id, delivery: "run" };
}

/** 改、移除或立即发送一条排队的消息；立即发送在运行中插进这一轮，停下后留在队列里的则直接开始。 */
async function updateQueued(target: RemoteTarget, request: Extract<RemoteRequest, { method: "queue.update" }>): Promise<{ ok: true }> {
  const { client, sessionId } = target;
  const { messageId } = request;
  try {
    if (request.action === "edit") await client.mutateQueuedRunMessageForSession(sessionId, "update", { messageId, input: request.text });
    else if (request.action === "remove") await client.mutateQueuedRunMessageForSession(sessionId, "remove", { messageId });
    else await client.mutateQueuedRunMessageForSession(sessionId, isRunning(target) ? "steer" : "send-all", { messageId });
  } catch (error) {
    if (error instanceof Error && /no longer pending/u.test(error.message)) throw new Error("这条消息已经开始处理了。");
    throw error;
  }
  return { ok: true };
}

export function createRemotePeerApi(provider: RemoteHostProvider, emit: (value: unknown) => void, session?: RemotePeerSession): RemotePeerApi {
  let selected: { projectId: string; sessionId: string; workspaceRoot: string; client: RuntimeHostClient; timeline: RemoteSessionTimeline } | undefined;
  let closed = false;
  let identified: RemoteDeviceInfo | undefined;
  let rejected = false;
  let workspace: WorkspacePeer | undefined;
  let screen: RemoteScreenSession | undefined;
  const uploads = createRemoteUploads();
  const images = createRemoteImages();
  const search = createRemoteSearch();
  const attachments = new Map<string, Promise<{ workspaceRoot: string; client: RuntimeHostClient }>>();
  const releases: Array<() => void> = [];
  // 手机读过一次运行中列表后开始跟踪：已接入项目的运行状态变化时，列表有变化才推送整份列表。
  let runningWatched = false;
  let presenceWatched = false;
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
      const catalogById = new Map(catalog.map(candidate => [candidate.id, candidate]));
      const activeSessions = sessions.filter((session): session is typeof session & { snapshot: { state: { kind: "runs" } } } => session.snapshot.state.kind === "runs");
      const askings = await Promise.all(activeSessions.map(async (session) =>
        session.snapshot.state.pendingPermission === undefined
          ? (await client.pendingUserInput(session.sessionId).catch(() => []))[0]
          : undefined
      ));
      for (let index = 0; index < activeSessions.length; index++) {
        const session = activeSessions[index]!;
        const state = session.snapshot.state;
        const item = catalogById.get(session.sessionId);
        // 提问不在运行快照里，只能向 Host 查询；查询失败按没有提问处理，不影响其它会话。
        const asking = askings[index];
        const request = state.pendingPermission?.request;
        const question = asking?.questions.length === 1 ? asking.questions[0] : undefined;
        items.push({ projectId: workspace.id, projectName: workspace.name, sessionId: session.sessionId,
          title: item ? sessionItem(workspace, item).title : session.sessionId, runId: state.activeRun.runId,
          ...(item?.background ? { background: true } : {}), waitingPermission: state.pendingPermission !== undefined, waitingInput: asking !== undefined,
          permission: request && { requestId: state.pendingPermission!.requestId, title: redactSecrets(request.title).slice(0, 200), fullYes: request.requireFullYes },
          question: asking && question && { toolCallId: asking.toolCallId, id: question.id, text: redactSecrets(question.question).slice(0, 400) } });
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
          // 贴回主对话只需写一条消息，可能在两次运行列表刷新之间就结束。静默的（notice-silent-…）不提醒手机。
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
  /** 所选会话直接使用；带了 projectId 的请求也可以指向别的会话，不改变当前选择。 */
  const target = async (id: string | undefined, sessionId: string): Promise<RemoteTarget> => {
    if (selected?.sessionId === sessionId) return selected;
    if (id === undefined) throw new Error("Session selection changed. Select the session again before continuing.");
    const attached = await attach(id);
    await attached.client.ensureSession({ sessionId, focus: false });
    return { sessionId, workspaceRoot: attached.workspaceRoot, client: attached.client };
  };
  /** 手机列表里看得到的全部对话；个别项目读不到时只少它自己的。 */
  const listSessions = async (archived: boolean): Promise<RemoteSessionItem[]> => {
    const pages = await Promise.allSettled((await provider.list()).map(async workspace =>
      (await listSessionCatalog(workspace.workspaceRoot)).filter(item => (item.archived === true) === archived && listed(item)).map(item => sessionItem(workspace, item))));
    const failed = pages.find(page => page.status === "rejected");
    if (failed && pages.every(page => page.status === "rejected")) throw failed.reason;
    return pages.flatMap(page => page.status === "fulfilled" ? page.value : [])
      .sort((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt));
  };
  /** 个人助手主对话不在项目列表里，搜索时单独加上。 */
  const personalSession = async (): Promise<RemoteSessionItem[]> => {
    const main = await provider.personal?.().catch(() => undefined);
    return main ? [{ id: main.sessionId, title: main.title, projectId: main.projectId, projectName: main.title, updatedAt: "", pinned: false }] : [];
  };
  const projectRoot = async (projectId: string, localFiles = false): Promise<string> => {
    const workspace = (await runningWorkspaces()).find(item => item.id === projectId);
    if (!workspace) throw new Error("Unknown project.");
    if (localFiles && await readRemoteWorkspaceBinding(workspace.path)) throw new Error("SSH 项目暂不支持手机浏览文件。");
    return workspace.path;
  };
  /** 改动记录里可能是绝对路径；项目里的统一成相对路径，手机用它再读文件。 */
  const changePath = (root: string, file: string): string => {
    const relative = path.isAbsolute(file) ? path.relative(root, file) : file;
    return (relative.startsWith("..") || path.isAbsolute(relative) ? file : relative).split(path.sep).join("/");
  };
  return {
    async close() {
      if (closed) return;
      closed = true;
      workspace?.close();
      clearTimeout(runningTimer);
      uploads.clear();
      images.clear();
      await search.close();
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
        const features: string[] = [...remoteFeatures];
        if (provider.workspace) features.push("browser", "terminal");
        if (provider.screen) features.push("sessionScreen");
        if (provider.updateSession) features.push("sessionMeta");
        if (provider.revealFile) features.push("revealFile");
        if (provider.memory) features.push("memory");
        if (provider.memory?.clear) features.push("memoryClear");
        return { host: { name: host.hostName }, features, immediateProbe: true, attachmentThumbnails: provider.thumbnail ? true : undefined,
          lan: session?.lan ? true : undefined, screenRtc: provider.screen?.rtc ? true : undefined, personalPages: provider.personalPages ? true : undefined,
          personalPresence: provider.personalPages?.presence ? true : undefined };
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
        if (request.method === "screen.start") {
          if (request.sessionId !== undefined || request.projectId !== undefined) {
            if (!selected || selected.sessionId !== request.sessionId || selected.projectId !== request.projectId) throw new Error("当前对话已切换。");
          }
          return await screen.start(request.target, request.quality, request.rtc, request.view,
            request.target === "agent" && request.sessionId && request.projectId ? { sessionId: request.sessionId, projectId: request.projectId } : undefined);
        }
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
        const items = (await listSessions(request.archived === true)).filter(item => request.pinned !== true || item.pinned);
        return { items: items.slice(0, request.archived ? archivedLimit : recentLimit) };
      }
      if (request.method === "search" && request.sessionId === undefined) {
        return fitRemoteValue(await search.find(request.query, [...await personalSession(), ...await listSessions(false)]));
      }
      if (request.method === "memory.clear") {
        if (!provider.memory?.clear) throw new Error("这台电脑不支持清空记忆。");
        await provider.memory.clear();
        return { ok: true };
      }
      if (request.method === "memory.list" || request.method === "memory.search" || request.method === "memory.change") {
        const memory = provider.memory;
        if (!memory) throw new Error("This host does not share its memory.");
        if (request.method === "memory.change") { await memory.change(request.change); return { ok: true }; }
        const page = request.method === "memory.search" ? { entries: await searchRemoteMemory(memory, request.query), total: undefined }
          : await memory.entries(request.archived === true, request.offset ?? 0, remoteMemoryPageSize);
        const needsSessions = page.entries.some(entry => entry.threadId !== undefined);
        const sessions = new Map<string, RemoteSessionItem>();
        if (needsSessions) {
          const [personal, workspaces] = await Promise.all([personalSession(), provider.list()]);
          for (const item of personal) sessions.set(item.id, item);
          const catalogs = await Promise.all(workspaces.map(async workspace => ({
            workspace,
            items: (await listSessionCatalog(workspace.workspaceRoot).catch(() => [])).filter(listed)
          })));
          for (const { workspace, items } of catalogs) {
            for (const item of items) sessions.set(item.id, sessionItem(workspace, item));
          }
        }
        return fitRemoteValue({ items: page.entries.map(entry => remoteMemoryItem(entry, sessions)), total: page.total });
      }
      if (request.method === "session.update") {
        if (!provider.updateSession) throw new Error("This host does not support changing sessions.");
        // 手机打开主对话也会标为已读，它所在的工作区不在项目列表里。
        if (!(await runningWorkspaces()).some(item => item.id === request.projectId)) throw new Error("Unknown project.");
        await provider.updateSession(request.projectId, request.sessionId, { title: request.title, archived: request.archived, read: request.read });
        return { ok: true };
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
        if (selected?.sessionId === request.sessionId) { workspace?.close(); workspace = undefined; await screen?.stop(); selected.timeline.close(); selected = undefined; }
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
      if (request.method === "personal.presence") {
        const presence = provider.personalPages?.presence;
        if (!presence) throw new Error("This host does not provide the personal assistant's presence.");
        if (request.seen) presence.acknowledge();
        // 旧版手机不认识这个推送，所以等它来要过一次才订阅。
        if (!presenceWatched) {
          presenceWatched = true;
          releases.push(presence.subscribe(value => { if (!closed) emit({ t: "personal.presence", presence: value }); }));
        }
        return await presence.read();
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
        if (selected?.sessionId !== sessionId || selected.projectId !== request.projectId) {
          uploads.clear(); images.clear(); workspace?.close(); workspace = undefined;
          if (selected) await screen?.stop();
        }
        selected?.timeline.close();
        selected = { projectId: request.projectId, sessionId, workspaceRoot: attached.workspaceRoot, client: attached.client,
          timeline: createRemoteSessionTimeline(attached.workspaceRoot, sessionId, turn => emit({ t: "turn", sessionId, turn })) };
        return view(result.snapshot);
      }
      if (request.method === "send") return await deliver(await target(request.projectId, request.sessionId), request);
      if (request.method === "permission" || request.method === "answer") {
        const { client } = await target(request.projectId, request.sessionId);
        // 别处（电脑或另一台设备）先处理了：如实说明，不当作这次提交成功。
        const settled = (reason: string): Error => new Error(/no longer pending/u.test(reason) ? "这个请求已经处理过了。" : reason);
        if (request.method === "answer") {
          try { return await client.answerUserInput(request.sessionId, request.runId, request.toolCallId, request.response); }
          catch (error) { throw error instanceof Error ? settled(error.message) : error; }
        }
        const answered = await client.answerPermissionRequest(request.requestId, { approved: request.approved, confirmation: request.confirmation, action: request.action, scope: request.scope, message: request.message }, request.sessionId);
        if (!answered.accepted) throw settled(answered.reason ?? "The host did not accept this decision.");
        return answered;
      }
      if (!selected || request.sessionId !== selected.sessionId) throw new Error("Session selection changed. Select the session again before continuing.");
      const active = selected;
      if (request.method === "browser" || request.method === "terminal") {
        if (!provider.workspace || active.projectId !== request.projectId) throw new Error("当前项目不支持此操作。");
        if (!workspace) {
          const project = (await runningWorkspaces()).find(item => item.id === active.projectId);
          if (!project || closed || active !== selected) throw new Error("当前项目已关闭。");
          workspace ??= provider.workspace(project, active.sessionId, identified);
        }
        return request.method === "browser" ? await workspace.browser(request.command) : await workspace.terminal(request.command);
      }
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
      if (request.method === "cancel") return await active.client.cancelRunRequest(request.runId, "cancelled", active.sessionId);
      if (request.method === "react") {
        const result = await active.client.messageReact(active.sessionId, request.messageId, request.emoji, { by: "user", remove: request.remove });
        if (!result.accepted) throw new Error(result.reason ?? "The host did not accept the reaction.");
        return { reactions: result.result };
      }
      if (request.method === "model") {
        const info = await active.client.switchModel(request.alias, request.thinking, active.sessionId);
        return { modelAlias: info.modelAlias, model: info.modelLabel };
      }
      if (request.method === "context") {
        const { info } = active.client.getSnapshot(active.sessionId);
        const models = await active.client.listModels();
        const model = models.find(item => item.alias === info.modelAlias);
        const usage = await active.timeline.usage(info, models);
        return { thinking: info.thinking, levels: model ? modelThinkingSelections(model) : [],
          usage: usage && { used: usage.usedTokens, window: usage.contextWindowIsFallback ? undefined : usage.contextWindow, estimated: usage.source !== "provider" } } satisfies RemoteContext;
      }
      if (request.method === "attachment.read") return await images.read(active.workspaceRoot, request.path, request.offset);
      if (request.method === "search") return await active.timeline.find(request.query);
      if (request.method === "compact") {
        const compacted = active.client.compactConversation(undefined, active.sessionId);
        compacted.catch(() => undefined);
        let timer: ReturnType<typeof setTimeout> | undefined;
        const done = await Promise.race([compacted.then(() => true), new Promise<boolean>(resolve => { timer = setTimeout(() => { resolve(false); }, compactReplyMs); })])
          .finally(() => { clearTimeout(timer); });
        return { done };
      }
      if (request.method === "changes" || request.method === "changes.diff") {
        const root = await projectRoot(active.projectId);
        const changes = await active.timeline.changes();
        if (request.method === "changes.diff") {
          const change = changes.find(item => changePath(root, item.path) === request.path);
          if (!change) throw new Error("这条对话里没有这个文件的改动。");
          return fitRemoteValue({ path: request.path, diff: redactSecrets(change.diff) });
        }
        const items = changes.slice(0, maxChanges).map((change): RemoteFileChange => ({ path: changePath(root, change.path), from: change.sourcePath && changePath(root, change.sourcePath),
          operation: change.operation, added: change.add, removed: change.del, writing: change.status === "writing" }));
        return { items, total: changes.length };
      }
      if (request.method === "files.list") return fitRemoteValue(await listRemoteDirectory(await projectRoot(active.projectId, true), request.path, request.showHidden));
      if (request.method === "files.read") return fitRemoteValue(await readRemoteFile(await projectRoot(active.projectId, true), request.path));
      if (request.method === "files.reveal") {
        if (!provider.revealFile) throw new Error("This host cannot show files on its screen.");
        provider.revealFile(remoteFilePath(await projectRoot(active.projectId, true), request.path));
        return { ok: true };
      }
      return await updateQueued(active, request);
    }
  };
}
