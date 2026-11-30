import { z } from "zod";
import type { RuntimeHostClient } from "../runtime/host/client.js";
import type { InteractiveRuntimeSnapshot, PendingPermissionSnapshot } from "../runtime/agentEvents.js";
import { listSessionCatalog, querySessionCatalog, type SessionCatalogItem } from "../session/catalog.js";
import { readSessionMessages } from "../session/inspection.js";
import { redactSecrets, redactSensitiveValue } from "../utils/secrets.js";
import { userInputResponseSchema } from "../runtime/userInput.js";
import { createRemoteSessionTimeline, type RemoteSessionTimeline } from "./timeline.js";
import { createRemoteScreenSession, remoteScreenInputSchema, type RemoteScreenDevice, type RemoteScreenHost, type RemoteScreenSession } from "./screen.js";

const sessionId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,199}$/u);
const projectId = z.string().min(1).max(200);
const deviceLabel = z.string().trim().min(1).max(80);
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
  z.object({ id: z.string().uuid(), method: z.literal("screen.start"), target: z.enum(["agent", "desktop"]), quality: z.enum(["low", "balanced", "high"]).optional() }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("screen.stop") }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("screen.ack"), seq: z.number().int().min(1) }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("screen.input"), event: remoteScreenInputSchema }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("open"), projectId, sessionId }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("create"), projectId }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("history"), sessionId, offset: z.number().int().min(0).optional() }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("timeline"), sessionId, turns: z.number().int().min(1).max(30).optional() }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("send"), sessionId, text: z.string().trim().min(1).max(32_000) }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("cancel"), sessionId, runId: z.string().uuid() }).strict(),
  z.object({ id: z.string().uuid(), method: z.literal("permission"), sessionId, requestId: z.string().min(1).max(200), approved: z.boolean(), confirmation: z.string().max(10).optional(),
    // 与桌面授权卡相同的四种处理；approved 必须与 action 一致，记住范围和确认词仍由 Host 权限链路校验。
    action: z.enum(["allow_once", "allow_always", "deny", "deny_with_reason"]).optional(),
    scope: z.enum(["once", "command", "session", "tool", "path"]).optional(),
    message: z.string().trim().min(1).max(240).optional() }).strict()
    .refine(value => value.action === undefined || value.approved === value.action.startsWith("allow"), "Permission action does not match approval.")
    .refine(value => value.message === undefined || value.action === "deny_with_reason", "Only a reasoned denial carries a message.")
    .refine(value => value.action === "allow_always" || value.scope === undefined || value.scope === "once", "Only session approvals can be remembered."),
  z.object({ id: z.string().uuid(), method: z.literal("answer"), sessionId, runId: z.string().min(1).max(200), toolCallId: z.string().min(1).max(200), response: userInputResponseSchema }).strict()
]);
export type RemoteRequest = z.infer<typeof remoteRequestSchema>;
export interface RemoteView {
  sessionId: string;
  model: string;
  modelAlias: string;
  state: { kind: "idle" | "maintenance" } | { kind: "runs"; activeRun: { runId: string }; pendingPermission?: PendingPermissionSnapshot };
}

/** 手机会话列表的一行；跨项目列表额外带项目名。 */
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
  return redactSensitiveValue({ sessionId: snapshot.info.sessionId, model: snapshot.info.modelLabel, modelAlias: snapshot.info.modelAlias,
    state: state.kind === "runs" ? { kind: state.kind, activeRun: { runId: state.activeRun.runId }, pendingPermission: state.pendingPermission } : { kind: state.kind } }) as RemoteView;
}

function sessionItem(workspace: RemoteWorkspace, item: SessionCatalogItem): RemoteSessionItem {
  return { id: item.id, title: redactSecrets(item.title ?? item.summary.firstUserMessage ?? item.id).slice(0, 160),
    projectId: workspace.id, projectName: workspace.name, updatedAt: item.summary.updatedAt, pinned: item.pinned === true };
}

// 跨项目「最近 / 置顶」一次返回的条数。
const recentLimit = 40;

/** 通道级设备登记：客户端自报身份，主机据此显示已配对设备并拒绝已移除的设备。 */
export interface RemotePeerSession {
  identify(device: RemoteDeviceInfo): { hostName?: string };
  /** 已登记设备的远程控制授权；未提供时手机不能远程控制整台电脑。 */
  screenDevice?(device: RemoteDeviceInfo): RemoteScreenDevice;
}

export interface RemotePeerApi {
  handle(request: RemoteRequest): Promise<unknown>;
  close(): void | Promise<void>;
}

export interface RemoteWorkspace {
  id: string;
  name: string;
  path: string;
  /** 会话持久化根；列会话只读数据目录，不需要启动 Host。 */
  workspaceRoot: string;
}
export interface RemoteHostProvider {
  /** 手机端可访问的项目清单。 */
  list(): Promise<RemoteWorkspace[]>;
  /** 按需接入某项目的 RuntimeHost。 */
  attach(projectId: string): Promise<{ workspaceRoot: string; client: RuntimeHostClient }>;
  /** 置顶与删除走宿主自己的会话管理链路；未提供时手机端收到不支持的错误。 */
  pinSession?(projectId: string, sessionId: string, pinned: boolean): Promise<void>;
  deleteSession?(projectId: string, sessionId: string): Promise<void>;
  /** 手机「电脑」面板的画面与远程控制；未提供时这台主机不支持。 */
  screen?: RemoteScreenHost;
  /** 个人助手主对话的位置，首次调用时由主机创建；随后照常用 open 打开。未提供时这台主机没有个人助手。 */
  personal?(): Promise<{ projectId: string; sessionId: string; title: string }>;
}

/** 每个已认证手机独立选择项目与会话；各项目 Host 按需接入，所有写入仍由对应 Host 仲裁。 */
export function createRemotePeerApi(provider: RemoteHostProvider, emit: (value: unknown) => void, session?: RemotePeerSession): RemotePeerApi {
  let selected: { sessionId: string; workspaceRoot: string; client: RuntimeHostClient; timeline: RemoteSessionTimeline } | undefined;
  let closed = false;
  let identified: RemoteDeviceInfo | undefined;
  let rejected = false;
  let screen: RemoteScreenSession | undefined;
  const attachments = new Map<string, Promise<{ workspaceRoot: string; client: RuntimeHostClient }>>();
  const releases: Array<() => void> = [];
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
          if (selected?.client !== entry.client || update.snapshot.info.sessionId !== selected.sessionId) return;
          const event = update.event;
          if (event) selected.timeline.observe(event);
          if (event && ["assistant.delta", "reasoning.delta", "tool.progress", "tool.input"].includes(event.type)) return;
          emit({ t: "update", view: view(update.snapshot), event: event?.type });
        }));
        return entry;
      });
      attachments.set(id, pending);
      // 接入失败要允许手机端重试，不能把这个项目永久钉在失败结果上。
      void pending.catch(() => { if (attachments.get(id) === pending) attachments.delete(id); });
    }
    return pending;
  };
  return {
    async close() {
      if (closed) return;
      closed = true;
      await screen?.close();
      selected?.timeline.close();
      selected = undefined;
      for (const release of releases.splice(0)) release();
      const pending = [...attachments.values()];
      attachments.clear();
      // 已接入的 client 在这里关闭；仍在 attach 中的由上方 then 分支看到 closed 后自行关闭。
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
        return { host: { name: host.hostName } };
      }
      if (request.method === "screen.start" || request.method === "screen.stop" || request.method === "screen.ack" || request.method === "screen.input") {
        if (!provider.screen) throw new Error("This host does not support viewing its screen.");
        if (!identified || !session?.screenDevice) throw new Error("Update the Biny app to view this computer's screen.");
        screen ??= createRemoteScreenSession(provider.screen, session.screenDevice(identified), emit);
        if (request.method === "screen.start") return await screen.start(request.target, request.quality);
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
        return { items: page.items.map(item => sessionItem(workspace, item)), nextCursor: page.nextCursor, revisionChanged: page.revisionChanged };
      }
      if (request.method === "recent") {
        // 只读各项目的会话目录，不启动任何 Host；单个项目读取失败不影响其它项目。
        const workspaces = await provider.list();
        const pages = await Promise.allSettled(workspaces.map(async workspace =>
          (await listSessionCatalog(workspace.workspaceRoot)).filter(item => !item.archived).map(item => sessionItem(workspace, item))));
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
      if (request.method === "running") {
        // 只汇总这台手机已接入的项目；为了查运行状态去启动其它项目的 Host 代价过高。
        const entries = await Promise.allSettled([...attachments.entries()].map(async ([projectId, pending]) => ({ projectId, attached: await pending })));
        const workspaces = new Map((await provider.list()).map(workspace => [workspace.id, workspace]));
        const items: Array<{ projectId: string; projectName: string; sessionId: string; title: string; runId: string; waitingPermission: boolean }> = [];
        for (const entry of entries) {
          if (entry.status !== "fulfilled") continue;
          const workspace = workspaces.get(entry.value.projectId);
          if (!workspace) continue;
          const sessions = (await entry.value.attached.client.listRuntimeSessions()).filter(session => session.snapshot.state.kind === "runs");
          if (sessions.length === 0) continue;
          const catalog = await listSessionCatalog(workspace.workspaceRoot);
          for (const session of sessions) {
            const state = session.snapshot.state;
            if (state.kind !== "runs") continue;
            const item = catalog.find(candidate => candidate.id === session.sessionId);
            items.push({ projectId: workspace.id, projectName: workspace.name, sessionId: session.sessionId,
              title: item ? sessionItem(workspace, item).title : session.sessionId, runId: state.activeRun.runId, waitingPermission: state.pendingPermission !== undefined });
          }
        }
        return { items };
      }
      if (request.method === "open" || request.method === "create") {
        const attached = await attach(request.projectId);
        const result = await attached.client.ensureSession({ sessionId: request.method === "open" ? request.sessionId : undefined, focus: false });
        selected?.timeline.close();
        const sessionId = result.sessionId;
        selected = { sessionId, workspaceRoot: attached.workspaceRoot, client: attached.client,
          timeline: createRemoteSessionTimeline(attached.workspaceRoot, sessionId, turn => emit({ t: "turn", sessionId, turn })) };
        return view(result.snapshot);
      }
      if (!selected || request.sessionId !== selected.sessionId) throw new Error("Session selection changed. Select the session again before continuing.");
      const active = selected;
      if (request.method === "history") {
        const page = await readSessionMessages(active.workspaceRoot, active.sessionId, { offset: request.offset ?? 0, limit: 20, full: true, fromEnd: request.offset === undefined });
        return { ...page, messages: page.messages.map(({ parts: _parts, ...message }) => message) };
      }
      if (request.method === "timeline") return await active.timeline.read(request.turns ?? 12);
      if (request.method === "send") return await active.client.submitRunForSession(active.sessionId, request.text, [], { runId: request.id, messageId: request.id, turnId: request.id });
      if (request.method === "cancel") return await active.client.cancelRunRequest(request.runId, "cancelled", active.sessionId);
      if (request.method === "answer") return await active.client.answerUserInput(active.sessionId, request.runId, request.toolCallId, request.response);
      if (request.method === "model") {
        const info = await active.client.switchModel(request.alias, undefined, active.sessionId);
        return { modelAlias: info.modelAlias, model: info.modelLabel };
      }
      return await active.client.answerPermissionRequest(request.requestId, { approved: request.approved, confirmation: request.confirmation, action: request.action, scope: request.scope, message: request.message }, active.sessionId);
    }
  };
}
