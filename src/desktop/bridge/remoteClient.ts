import { networkInterfaces } from "node:os";
import type { TimelineTurn } from "../renderer/src/sessionTimeline.js";
import { remotePermissionRequest, remoteUnsupported } from "../renderer/src/remoteClient/remoteBridge.js";
import { mergeRemoteTurn } from "../renderer/src/remoteClient/remoteTurns.js";
import { parseRemotePairingUrl, type RemotePairing } from "../../remote/address.js";
import { remoteRequestSchema, type RemoteDeviceInfo, type RemoteView } from "../../remote/api.js";
import { connectRemoteHost, RemoteOutcomeUnknownError, type RemoteHostConnection, type RemoteRequestInput } from "../../remote/client.js";
import { remoteDirectHost, type RemoteLanCandidates } from "../../remote/lan.js";
import { createRemoteRouter, type RemoteNetwork } from "../../remote/router.js";
import type { RemoteTimelineTurn } from "../../remote/timeline.js";
import type { MessageReaction } from "../../session/reactions.js";
import { redactSecrets } from "../../utils/redaction.js";
import { createChangeReader } from "./changes.js";
import type { BridgeOutbox } from "./outbox.js";
import { permissionDecision } from "./permissionDecision.js";
import type { BridgeInput, BridgeOperation } from "./protocol.js";
import { BridgeTimelineFrames, type BridgeTimelineFrame } from "./timelineFrames.js";
import { timelineTurnKey, turnText } from "./timelineRows.js";

const projectPrefix = "remote:";
const pageTurns = 20;
const settledRefreshMs = 300;
const networkCheckMs = 10_000;
const terminalEvents = new Set(["run.completed", "run.blocked", "run.incomplete", "run.cancelled", "run.aborted", "run.failed"]);
const settledTurns = new Set<TimelineTurn["status"]>(["completed", "failed", "blocked", "incomplete"]);

/** 本机项目编号是十六进制摘要，不会与这个前缀相撞。 */
export function isRemoteProject(value: unknown): value is { projectId: string } {
  return typeof (value as { projectId?: unknown } | undefined)?.projectId === "string" && (value as { projectId: string }).projectId.startsWith(projectPrefix);
}

function failureText(error: unknown): string {
  return redactSecrets(error instanceof Error ? error.message : String(error));
}

/** 按当前网卡区分网络：地址变化说明换了网络，重新允许尝试直连。 */
function currentNetwork(): RemoteNetwork {
  const addresses = Object.values(networkInterfaces()).flatMap((entries) => entries ?? []).filter((entry) => entry.family === "IPv4" && !entry.internal).map((entry) => entry.address);
  return { key: addresses.sort().join(","), local: addresses.length > 0 };
}

/** 主机上的一个会话。内容全部来自主机，断线后保留已读到的部分，只能查看。 */
class RemoteSession {
  private readonly frames = new BridgeTimelineFrames();
  private readonly changeReader = createChangeReader();
  private readonly liveReactions = new Map<string, MessageReaction[]>();
  private items: RemoteTimelineTurn[] | undefined;
  private earlier = false;
  private readId = 0;
  private sentState: string | undefined;
  state: RemoteView | undefined;
  online = false;

  constructor(readonly projectId: string, readonly hostProjectId: string, readonly sessionId: string, readonly view: number) {}

  get run() {
    return this.state?.state.kind === "runs" ? this.state.state : undefined;
  }

  turnsOf(turn?: string): TimelineTurn[] {
    return turn === undefined ? this.items ?? [] : (this.items ?? []).filter((item) => timelineTurnKey(item) === turn);
  }

  changes() {
    return this.changeReader(this.items ?? []);
  }

  merge(turn: TimelineTurn): void {
    // 首页还没读到时忽略：随后到达的首页已经包含这一轮。
    if (this.items) this.items = mergeRemoteTurn(this.items, turn);
  }

  react(messageId: string, reactions: MessageReaction[]): void {
    this.liveReactions.set(messageId, reactions);
  }

  /** 读最近一页，或接在已有内容之前的一页。返回 false 表示已被更新的读取取代。 */
  async read(connection: RemoteHostConnection, before?: string): Promise<boolean> {
    const mine = ++this.readId;
    const page = await connection.request<{ turns: RemoteTimelineTurn[]; hasEarlier?: boolean; total?: number }>({
      method: "timeline", sessionId: this.sessionId, turns: pageTurns, before
    });
    if (mine !== this.readId) return false;
    const more = page.hasEarlier ?? (before === undefined && (page.total ?? 0) > page.turns.length);
    const known = this.items ?? [];
    if (before !== undefined) {
      this.items = [...page.turns, ...known];
      this.earlier = more;
      return true;
    }
    this.liveReactions.clear();
    // 刷新最近一页时保留已经展开的更早内容；接不上说明中间缺了回合，从这一页重新开始。
    const first = page.turns[0];
    const joint = first ? known.findIndex((turn) => timelineTurnKey(turn) === timelineTurnKey(first)) : -1;
    this.items = joint > 0 ? [...known.slice(0, joint), ...page.turns] : page.turns;
    if (joint <= 0) this.earlier = more;
    return true;
  }

  get oldest(): string | undefined {
    const turn = this.earlier ? this.items?.[0] : undefined;
    return turn && timelineTurnKey(turn);
  }

  requireReset(): void {
    this.frames.requireReset();
    this.sentState = undefined;
  }

  frame(): BridgeTimelineFrame | undefined {
    const { items, run } = this;
    if (!items) return undefined;
    const last = items.at(-1);
    return this.frames.next({ projectId: this.projectId, sessionId: this.sessionId, view: this.view, stored: this.earlier || undefined }, items, 0, {
      readOnly: !this.online,
      run: run && {
        runId: run.activeRun.runId, permission: run.pendingPermission,
        // 新回合的内容晚于运行状态到达。这段时间末轮仍是已结束的上一轮，不能把它显示成进行中。
        messageId: last && settledTurns.has(last.status) ? run.activeRun.runId : undefined
      }
    });
  }

  snapshot(): unknown {
    if (!this.items) return undefined;
    const reactions = new Map<string, MessageReaction[]>();
    for (const turn of this.items) {
      if (turn.userMessageId && turn.userReactions) reactions.set(turn.userMessageId, turn.userReactions);
      if (turn.assistantMessageId && turn.assistantReactions) reactions.set(turn.assistantMessageId, turn.assistantReactions);
    }
    for (const [id, list] of this.liveReactions) reactions.set(id, list);
    const { run } = this;
    const next = {
      type: "session", projectId: this.projectId, sessionId: this.sessionId, view: this.view, changes: this.changes().summaries,
      busy: run !== undefined, runId: run?.activeRun.runId, model: this.state?.model, externalAgent: true,
      queued: this.state?.queued?.map(({ messageId, content }) => ({ messageId, text: content })),
      reactions: Object.fromEntries([...reactions].filter(([, list]) => list.length > 0))
    };
    const serialized = JSON.stringify(next);
    if (serialized === this.sentState) return undefined;
    this.sentState = serialized;
    return next;
  }
}

/** 一个远程窗口的连接。重连由界面决定，这里不重发任何请求。 */
class RemoteClientWindow {
  private readonly router;
  private connection: RemoteHostConnection | undefined;
  private pairing: RemotePairing | undefined;
  private lan: RemoteLanCandidates | undefined;
  private network = currentNetwork();
  private session: RemoteSession | undefined;
  private refreshTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly networkTimer: ReturnType<typeof setInterval>;

  constructor(readonly id: string, private readonly options: RemoteClientOptions) {
    const connect = options.connect ?? connectRemoteHost;
    this.router = createRemoteRouter({
      connected: (connection, target) => { this.attach(connection, target); },
      closed: (reason) => {
        this.detach();
        this.emit({ kind: "closed", reason: reason ?? "与主机的连接已断开。" });
      },
      lan: (candidates) => { this.lan = candidates ?? undefined; }
    }, async (target, request) => {
      if (request?.direct && !remoteDirectHost(request.direct.host)) throw new Error("主机给出的直连地址不在本地网络内。");
      return await connect(target, request);
    });
    this.networkTimer = setInterval(() => {
      const next = currentNetwork();
      if (next.key === this.network.key) return;
      this.network = next;
      this.router.network(next);
    }, networkCheckMs);
    this.networkTimer.unref();
  }

  async connect(link: string): Promise<void> {
    const target = parseRemotePairingUrl(link);
    if (this.pairing?.code !== target.code || this.pairing.relay !== target.relay) this.lan = undefined;
    this.pairing = target;
    this.detach();
    this.network = currentNetwork();
    await this.router.connect(target, { device: this.options.device(), lan: this.lan, network: this.network });
  }

  close(): void {
    clearInterval(this.networkTimer);
    this.detach();
    this.session = undefined;
    this.router.disconnect();
  }

  /** id 省略时自动生成；发送消息时它同时是消息和运行的编号。 */
  async request(input: RemoteRequestInput, id?: string): Promise<unknown> {
    return await this.required().request(input, { id });
  }

  screen(requests: BridgeInput<"remote.screen">["requests"]): void {
    const connection = this.required();
    for (const { key, input } of requests) {
      const { id: _id, ...request } = remoteRequestSchema.parse({ ...input, id: crypto.randomUUID() });
      connection.request(request as RemoteRequestInput).then((result) => {
        if (key !== undefined) this.emit({ kind: "reply", key, method: request.method, result });
      }, (error: unknown) => {
        // 确认帧、候选地址和结束画面失败时没有可做的事，连接断开另有通知。
        if (key !== undefined || request.method === "screen.input" || request.method === "screen.update" || request.method === "screen.rtc.answer") {
          this.emit({ kind: "reply", key, method: request.method, error: failureText(error) });
        }
      });
    }
  }

  shown(projectId: string, sessionId: string): RemoteSession {
    const { session } = this;
    if (session?.projectId !== projectId || session.sessionId !== sessionId) throw new Error("会话尚未打开。");
    return session;
  }

  async open(projectId: string, sessionId: string): Promise<{ view: number }> {
    const connection = this.required();
    const known = this.session?.projectId === projectId && this.session.sessionId === sessionId ? this.session : undefined;
    const session = known ?? new RemoteSession(projectId, projectId.slice(projectPrefix.length + this.id.length + 1), sessionId, this.options.nextView());
    this.session = session;
    const state = await connection.request<RemoteView>({ method: "open", projectId: session.hostProjectId, sessionId });
    if (this.session !== session || this.connection !== connection) throw new Error("会话已切换。");
    session.state = state;
    await session.read(connection);
    if (this.session !== session || this.connection !== connection) throw new Error("会话已切换。");
    session.online = true;
    session.requireReset();
    this.publish(session);
    return { view: session.view };
  }

  closeSession(projectId: string, sessionId: string): void {
    if (this.session?.projectId === projectId && this.session.sessionId === sessionId) this.session = undefined;
  }

  resync(session: RemoteSession): void {
    session.requireReset();
    this.publish(session);
  }

  async earlier(session: RemoteSession): Promise<void> {
    const { oldest } = session;
    if (oldest === undefined) return;
    if (await session.read(this.required(), oldest)) this.publish(session);
  }

  private required(): RemoteHostConnection {
    if (!this.connection) throw new Error("与主机的连接已断开。");
    return this.connection;
  }

  private attach(connection: RemoteHostConnection, target: RemotePairing): void {
    this.detach();
    this.connection = connection;
    connection.onTurn(({ sessionId, turn }) => { this.update(connection, sessionId, (session) => { session.merge(turn); }); });
    connection.onReactions(({ sessionId, messageId, reactions }) => { this.update(connection, sessionId, (session) => { session.react(messageId, reactions); }); });
    connection.onUpdate(({ view, event }) => {
      this.update(connection, view.sessionId, (session) => {
        session.state = view;
        if (event && terminalEvents.has(event)) this.scheduleRefresh(connection, session);
      });
    });
    connection.onScreen((push) => { if (this.connection === connection) this.emit({ kind: "screen", push }); });
    // 换线路后主机上的会话选择随旧通道结束，由界面收到后重新打开。
    this.emit({ kind: "connected", hostName: connection.hostName, direct: connection.route === "direct", relay: new URL(target.relay).host, screenRtc: connection.screenRtc === true });
  }

  private detach(): void {
    this.connection = undefined;
    clearTimeout(this.refreshTimer);
    this.refreshTimer = undefined;
    if (this.session?.online) {
      this.session.online = false;
      this.publish(this.session);
    }
  }

  private update(connection: RemoteHostConnection, sessionId: string, change: (session: RemoteSession) => void): void {
    const { session } = this;
    if (this.connection !== connection || session?.sessionId !== sessionId) return;
    change(session);
    this.publish(session);
  }

  /** 回合结束后重读一次，拿到落盘后的最终内容。 */
  private scheduleRefresh(connection: RemoteHostConnection, session: RemoteSession): void {
    this.refreshTimer ??= setTimeout(() => {
      this.refreshTimer = undefined;
      session.read(connection).then((current) => { if (current) this.publish(session); }, (error: unknown) => {
        if (this.connection === connection && this.session === session) this.emit({ kind: "error", message: `读取会话失败：${failureText(error)}` });
      });
    }, settledRefreshMs);
  }

  private publish(session: RemoteSession): void {
    const current = <Value>(produce: () => Value) => () => this.session === session ? produce() : undefined;
    this.options.outbox.publish(`remote-timeline:${this.id}`, current(() => session.frame()));
    this.options.outbox.publish(`remote-session:${this.id}`, current(() => session.snapshot()));
  }

  private emit(event: Record<string, unknown>): void {
    this.options.outbox.send({ type: "remote", window: this.id, ...event });
  }
}

export interface RemoteClientOptions {
  outbox: BridgeOutbox;
  device(): RemoteDeviceInfo;
  nextView(): number;
  connect?: typeof connectRemoteHost;
}

type RemoteHandlers = { [Operation in BridgeOperation]?: (input: BridgeInput<Operation>) => Promise<unknown> };

/** 全部远程窗口。会话操作与本机同名，只实现远程协议提供的部分。 */
export class RemoteClientWindows {
  private readonly windows = new Map<string, RemoteClientWindow>();

  constructor(private readonly options: RemoteClientOptions) {}

  async connect(id: string, link: string): Promise<void> {
    let window = this.windows.get(id);
    if (!window) this.windows.set(id, window = new RemoteClientWindow(id, this.options));
    await window.connect(link);
  }

  disconnect(id: string): void {
    this.windows.get(id)?.close();
    this.windows.delete(id);
  }

  window(id: string): RemoteClientWindow {
    const window = this.windows.get(id);
    if (!window) throw new Error("与主机的连接已断开。");
    return window;
  }

  async handle(operation: BridgeOperation, input: unknown): Promise<unknown> {
    const handler = this.handlers[operation] as ((input: unknown) => Promise<unknown>) | undefined;
    if (!handler) throw new Error(remoteUnsupported);
    return await handler(input);
  }

  close(): void {
    for (const id of [...this.windows.keys()]) this.disconnect(id);
  }

  private of(projectId: string): RemoteClientWindow {
    return this.window(projectId.slice(projectPrefix.length).split(":", 1)[0]!);
  }

  session(projectId: string, sessionId: string) {
    const session = this.of(projectId).shown(projectId, sessionId);
    return {
      turnsOf(task?: string, turn?: string): TimelineTurn[] {
        // 子代理的执行记录留在主机上，没有远程读取接口。
        if (task !== undefined) throw new Error(remoteUnsupported);
        return session.turnsOf(turn);
      },
      text: (turn: string, side: "user" | "assistant", format: "markdown" | "plain") => turnText(session.turnsOf(turn)[0], side, format),
      changes: () => session.changes()
    };
  }

  private readonly handlers: RemoteHandlers = {
    "session.open": async ({ projectId, sessionId }) => await this.of(projectId).open(projectId, sessionId),
    "session.close": async ({ projectId, sessionId }) => { this.of(projectId).closeSession(projectId, sessionId); return {}; },
    "session.resync": async ({ projectId, sessionId }) => {
      const window = this.of(projectId);
      window.resync(window.shown(projectId, sessionId));
      return {};
    },
    "session.earlier": async ({ projectId, sessionId, target }) => {
      if (target !== undefined) throw new Error(remoteUnsupported);
      const window = this.of(projectId);
      await window.earlier(window.shown(projectId, sessionId));
      return {};
    },
    "send": async ({ projectId, sessionId, text, attachments, delivery, messageId }) => {
      if (!sessionId || delivery || attachments.length) throw new Error(remoteUnsupported);
      const window = this.of(projectId);
      if (window.shown(projectId, sessionId).run) throw new Error("当前回合还在运行，结束后再发送。");
      try {
        return await window.request({ method: "send", sessionId, text }, messageId);
      } catch (error) {
        if (!(error instanceof RemoteOutcomeUnknownError)) throw error;
        throw new Error("暂时无法确认这条消息是否送达，请先刷新会话确认，再决定是否重发。", { cause: error });
      }
    },
    "run.stop": async ({ projectId, sessionId, runId }) => await this.of(projectId).request({ method: "cancel", sessionId, runId }),
    "permission.resolve": async ({ projectId, sessionId, requestId, ...decision }) => {
      const window = this.of(projectId);
      const pending = window.shown(projectId, sessionId).run?.pendingPermission;
      if (pending && pending.requestId !== requestId) throw new Error("这个授权请求已经处理过。");
      return await window.request(remotePermissionRequest(sessionId, requestId, permissionDecision(decision, pending?.request)));
    },
    "question.answer": async ({ projectId, sessionId, runId, toolCallId, response }) =>
      await this.of(projectId).request({ method: "answer", sessionId, runId, toolCallId, response })
  };
}
