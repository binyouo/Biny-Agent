import { hasNativeMediaContent } from "../../attachments/input.js";
import type { MaskRecord, MaskingOverview } from "../../privacy/record.js";
import type { ForkedSession } from "../../session/fork.js";
import type { RunCommandOptions, RunCommandResult } from "../oneShot.js";
/**
 * Runtime Host Client：面向 TUI、CLI 和 Desktop 的可重连运行时句柄。
 *
 * 连接发现、候选启动和文件生命周期由独立模块提供；这里仅维护请求、事件和 completion 状态。
 */
import { randomUUID } from "node:crypto";
import { commandWritesSession } from "./operations.js";
import type { planStatus } from "../../extensions/plan.js";
import net from "node:net";
import type { AgentAttachment, AgentSessionInfo, ResumedAgentSession } from "../../agent/AgentSession.js";
import type { AgentCapabilitySelection } from "../../agent/capabilitySelection.js";
import type { AgentTurnCancellationReason } from "../../agent/types.js";
import type { AgentRunOutcome, InteractiveRuntimeHandle, QueuedAgentMessage, RuntimeRequestIds, SubmittedAgentRun } from "../InteractiveAgentRuntime.js";
import type { ContextStatus } from "../../agent/context/types.js";
import type { MemorySleepPreview } from "../../agent/context/memoryTypes.js";
import type { AgentRuntimeUpdate, InteractiveRuntimeSnapshot, RuntimeOperation } from "../agentEvents.js";
import type { LocalEmbeddingModelId } from "../../llm/embedding/types.js";
import type { MemoryEmbeddingRuntimeStatus } from "../../agent/context/MemoryEmbeddingService.js";
import type { ModelChoice, ModelRuntimeInfo, ThinkingSelection } from "../../llm/ModelManager.js";
import type { PermissionMode, PermissionResult } from "../../permission/PermissionManager.js";
import type { PendingUserInput, UserInputResponse, UserInputResult } from "../userInput.js";
import type { SessionSummary } from "../../session/events.js";
import type { UsageSummary } from "../../session/metadata.js";
import { sessionIdFromFile } from "../../session/store.js";
import type { RuntimeCommandResult } from "../commands.js";
import type { CommandRuntime } from "../CommandRuntime.js";
import type { AutomationCreateInput } from "../AutomationScheduler.js";
import type { SessionGoalRecord, SessionGoalExpected } from "../SessionGoalStore.js";
import type { CapabilityInvocation, CapabilityInvocationInput, CapabilityRegistration, CapabilityRegistrationInput } from "../CapabilityStore.js";
import type { BrowserAutomationEndpoint } from "../../tools/browser.js";
import type { ChatPersonalizationOverridePatch, AgentPersonalizationState, GlobalPersonalizationUpdate } from "../../personalization/index.js";
import {
  runtimeHostEventHistoryLimit as eventHistoryLimit,
  runtimeHostCapabilities,
  runtimeHostHandshakeTimeoutMs,
  runtimeHostProtocolVersion as protocolVersion,
  decodeHostFrame,
  isAgentRunOutcome,
  isCapabilityOfferFrame,
  isCompletionFrame,
  isEventFrame,
  isGapFrame,
  isOwnerNotificationFrame,
  isResponseFrame,
  isRetiredFrame,
  isHostStatusFrame,
  type HostFrame
} from "./protocol.js";
import {
  RuntimeHostSpawnCircuitOpenError,
  runtimeHostReconnectDelayMs,
  runtimeHostReconnectMaxMs,
  runtimeHostReconnectMinMs,
  runtimeHostReconnectStableMs,
  runtimeHostSpawnCircuitFor
} from "./reconnect.js";
import {
  asRecord,
  asError,
  errorFromHostFrame,
  errorFromHostOperation,
  isRuntimeRevisionConflict,
  isTransientHostError,
  normalizeRequestIds,
  readRecoveryStopReason
} from "./validation.js";
import {
  currentRuntimeHostIdentity,
  isNoSuchProcess,
  isProcessAlive,
  readRegistration,
  registrationMatchesCurrentEnvironment,
  removeStaleRegistration,
  runtimeHostPaths,
  spawnRuntimeHostProcess,
  waitForHostExit,
  waitForHostRegistration
} from "./lifecycle.js";
import type {
  HostClientOptions,
  HostRegistration,
  HostOperationResult,
  HostSurface,
  RuntimeHostInfo,
  RuntimeHostStatus,
  RuntimeHostSessionSummary,
  RuntimeIsolation
} from "./types.js";
import type { WorktreeMergeResult, WorktreeRecord, WorktreeStatusView } from "./worktree.js";
import { operationLane } from "./operations.js";
import { RuntimeHostFrameDecoder } from "./framing.js";
import { BoundedHostSocketWriter } from "./socket-writer.js";

interface RuntimeHostClientOptions extends HostClientOptions {
  registration: HostRegistration;
  /** 仅用于先连上旧环境的空闲 owner，并立即完成同 endpoint 接管。 */
  environmentTakeover?: boolean;
}

interface PendingRequest<T> {
  resolve(value: T): void;
  reject(error: Error): void;
  timeout?: ReturnType<typeof setTimeout>;
}

/** Cursorless reads protect observations after dispatch on their selected connection. */
interface SessionListRead {
  socket: net.Socket;
  hostEpoch: string | undefined;
  ordinal: number;
  snapshotWrites: Set<string>;
  summaryWrites: Set<string>;
  removals: Set<string>;
}

interface PendingCompletion {
  resolve(outcome: AgentRunOutcome): void;
  reject(error: Error): void;
}

export class RuntimeHostClient implements InteractiveRuntimeHandle {
  readonly persistenceRoot: string;
  readonly clientId: string;
  private socket: net.Socket | undefined;
  private socketWriter: BoundedHostSocketWriter | undefined;
  private decoder = new RuntimeHostFrameDecoder();
  private readyPromise: Promise<void> | undefined;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private reconnectAttempts = 0;
  private stableResetTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly pending = new Map<string, PendingRequest<unknown>>();
  private readonly completions = new Map<string, PendingCompletion>();
  private readonly listeners = new Set<(update: AgentRuntimeUpdate) => void>();
  private readonly allListeners = new Set<(update: AgentRuntimeUpdate) => void>();
  private readonly idleWaiters = new Set<(error?: Error) => void>();
  private readonly capabilityOfferListeners = new Set<(offer: { invocation: CapabilityInvocation; registration: CapabilityRegistration }) => void>();
  private readonly ownerNotificationListeners = new Set<(notification: { notificationId: string; text: string }) => void | Promise<void>>();
  private ownerNotificationsSubscribed = false;
  private browserDecisionRecovery = false;
  private readonly pendingUpdates: AgentRuntimeUpdate[] = [];
  private readonly snapshots = new Map<string, InteractiveRuntimeSnapshot>();
  private readonly snapshotSequences = new Map<string, number>();
  private runtimeSessions: RuntimeHostSessionSummary[] = [];
  private readonly sessionListReads = new Set<SessionListRead>();
  private sessionListOrdinal = 0;
  private committedSessionListOrdinal = 0;
  private focusedSessionId: string | undefined;
  private snapshot: InteractiveRuntimeSnapshot | undefined;
  private sequence = 0;
  private consumedSequence = 0;
  private consumedHostEpoch: string | undefined;
  private hostEpoch: string | undefined;
  private capabilities: readonly string[] = [];
  private connectionState:
    | { kind: "unsynchronized" }
    | { kind: "synchronized"; socket: net.Socket }
    | { kind: "retired" }
    | { kind: "closed" } = { kind: "unsynchronized" };

  private get closed(): boolean { return this.connectionState.kind === "closed"; }
  private get retired(): boolean { return this.connectionState.kind === "retired"; }
  private isSynchronized(): boolean {
    return this.connectionState.kind === "synchronized"
      && this.connectionState.socket === this.socket && !this.connectionState.socket.destroyed;
  }
  private lastError: Error | undefined;
  private connectionRecoveryError: RuntimeHostSpawnCircuitOpenError | undefined;
  private connectionRetryPromise: Promise<void> | undefined;
  private connectionRecoveryAttempt: object | undefined;
  private reconnectInProgress = false;
  private ownerRestartPromise: Promise<void> | undefined;
  private browserAutomationConfigured = false;
  private browserAutomationEndpoint: BrowserAutomationEndpoint | undefined;
  private environmentTakeoverHandshake: boolean;
  private readonly handshakeTimeoutMs: number;
  private hostCursorAvailable = false;
  private lifecycle: import("./types.js").RuntimeHostLifecycle = "initializing";
  private initializationError: Error | undefined;
  private readonly readinessWaiters = new Set<(error?: Error) => void>();
  private connectionReadyPromise: Promise<void> | undefined;
  private executionReadyPromise: Promise<void> | undefined;

  private constructor(private readonly options: RuntimeHostClientOptions) {
    this.persistenceRoot = options.registration.persistenceRoot;
    this.clientId = options.clientId ?? `client-${randomUUID()}`;
    this.environmentTakeoverHandshake = options.environmentTakeover === true;
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? runtimeHostHandshakeTimeoutMs;
  }

  static async connect(options: RuntimeHostClientOptions): Promise<RuntimeHostClient> {
    const client = new RuntimeHostClient({ ...options });
    await client.open();
    return client;
  }

  get hostInfo(): RuntimeHostInfo | undefined {
    if (!this.hostEpoch) return undefined;
    return {
      endpoint: this.options.registration.endpoint,
      hostEpoch: this.hostEpoch,
      sequence: this.hostCursorAvailable ? this.sequence : undefined,
      persistenceRoot: this.persistenceRoot,
      protocolRevision: protocolVersion,
      capabilities: this.capabilities,
      lifecycle: this.lifecycle,
      error: this.initializationError?.message
    };
  }

  /** 等待执行域与事件快照同步；超时只结束调用方等待，不取消 Host 初始化或重发写入。 */
  async waitForReady(timeoutMs = 60_000): Promise<void> {
    if (this.initializationError) throw this.initializationError;
    if (this.closed) throw new Error("Runtime Host client is closed.");
    if (this.retired) throw new Error("Runtime Host retired after becoming idle.");
    if (this.isSynchronized()) return;
    const ready = this.executionReadyPromise ??= this.synchronizeExecution().finally(() => { this.executionReadyPromise = undefined; });
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([ready, new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`Runtime Host execution readiness timed out after ${String(timeoutMs)}ms.`)), timeoutMs);
        timer.unref?.();
      })]);
    } finally { if (timer) clearTimeout(timer); }
  }

  private applyHostStatus(status: RuntimeHostInfo): void {
    const rank = { initializing: 0, ready: 1, failed: 2, closing: 2 };
    if (rank[status.lifecycle] < rank[this.lifecycle]) return;
    this.lifecycle = status.lifecycle;
    if (status.sequence !== undefined) { this.hostCursorAvailable = true; this.sequence = Math.max(this.sequence, status.sequence); }
    if (status.lifecycle === "failed") {
      this.initializationError = new Error(status.error ?? "Runtime Host initialization failed.");
      this.lastError = this.initializationError;
      if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    if (status.lifecycle === "ready" || status.lifecycle === "failed" || status.lifecycle === "closing") {
      const error = this.initializationError ?? (status.lifecycle === "closing" ? new Error("Runtime Host is shutting down.") : undefined);
      for (const waiter of this.readinessWaiters) waiter(error);
    }
  }

  private waitForLifecycleReady(timeoutMs?: number): Promise<void> {
    if (this.closed) return Promise.reject(new Error("Runtime Host client is closed."));
    if (this.retired) return Promise.reject(new Error("Runtime Host client is retired."));
    if (this.initializationError) return Promise.reject(this.initializationError);
    if (this.lifecycle === "closing") return Promise.reject(new Error("Runtime Host is shutting down."));
    if (this.lifecycle === "ready") return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (error?: Error): void => {
        if (timer) clearTimeout(timer);
        this.readinessWaiters.delete(finish);
        if (error) reject(error); else resolve();
      };
      this.readinessWaiters.add(finish);
      if (timeoutMs !== undefined) {
        timer = setTimeout(() => finish(new Error(`Runtime Host execution readiness timed out after ${String(timeoutMs)}ms.`)), timeoutMs);
        timer.unref?.();
      }
    });
  }

  private async synchronizeExecution(): Promise<void> {
    if (this.connectionReadyPromise) {
      await this.connectionReadyPromise;
      if (this.isSynchronized()) return;
    }
    if (!this.socket || this.socket.destroyed) {
      await this.retryConnection();
      return;
    }
    await this.waitForLifecycleReady();
    const socket = this.socket;
    const focusedSessionId = this.focusedSessionId;
    const result = await this.requestRaw<{ hostEpoch: string; snapshot: InteractiveRuntimeSnapshot; sessions: RuntimeHostSessionSummary[]; sequence: number; capabilities: string[] }>("subscribe", {
      afterSequence: this.consumedHostEpoch === undefined ? undefined : this.consumedSequence,
      afterHostEpoch: this.consumedHostEpoch,
      sessions: undefined
    }, this.handshakeTimeoutMs);
    if (!socket || socket.destroyed || this.socket !== socket || this.closed || this.retired) throw new Error("Runtime Host connection changed during readiness synchronization.");
    this.capabilities = result.capabilities;
    this.focusedSessionId = focusedSessionId ?? result.snapshot.info.sessionId;
    this.applySnapshot(result.snapshot, result.sequence, result.hostEpoch, this.focusedSessionId === result.snapshot.info.sessionId);
    this.applySessionSummaries(result.sessions, result.sequence);
    this.acknowledgeEvents(result.sequence, result.hostEpoch);
    this.connectionState = { kind: "synchronized", socket };
    runtimeHostSpawnCircuitFor(this.options.registration.endpoint).recordSuccess();
  }

  get isRetired(): boolean {
    return this.retired;
  }

  async waitForRetirement(): Promise<void> {
    if (!this.retired) return;
    const deadline = Date.now() + this.handshakeTimeoutMs;
    while ((await readRegistration(runtimeHostPaths(this.persistenceRoot)))?.hostEpoch === this.hostEpoch) {
      if (Date.now() >= deadline) throw new Error("Runtime Host idle shutdown has not finished; ownership is still held.");
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
    }
  }

  async getHostStatus(): Promise<RuntimeHostStatus> {
    const status = await this.request<RuntimeHostStatus>("host.info", {});
    if (!status.journal) throw new Error("Runtime Host does not report journal persistence status.");
    return status;
  }

  async setKeepAlive(keepAlive: boolean): Promise<void> {
    await this.request("client.keep-alive", { keepAlive });
    this.options.keepAlive = keepAlive;
  }

  async setBrowserAutomation(endpoint: BrowserAutomationEndpoint | undefined): Promise<boolean> {
    if (this.options.surface !== "desktop") throw new Error("Only a Desktop client can manage the built-in browser capability.");
    this.browserAutomationConfigured = true;
    this.browserAutomationEndpoint = endpoint;
    return await this.applyBrowserAutomationLease();
  }

  submitPrompt(input: string, attachments: AgentAttachment[] = [], requestIds?: RuntimeRequestIds, promptContext?: string, capabilitySelection?: AgentCapabilitySelection, modelRoute?: "tool", fastMode?: boolean): SubmittedAgentRun {
    return this.submitPromptForSession(this.focusedSessionId, input, attachments, requestIds, promptContext, capabilitySelection, modelRoute, fastMode);
  }

  /** 向指定 session 提交回合；旧 submitPrompt 始终指向 focused session。 */
  submitPromptForSession(
    sessionId: string | undefined,
    input: string,
    attachments: AgentAttachment[] = [],
    requestIds?: RuntimeRequestIds,
    promptContext?: string,
    capabilitySelection?: AgentCapabilitySelection,
    modelRoute?: "tool",
    fastMode?: boolean
  ): SubmittedAgentRun {
    if (!input.trim() && !hasNativeMediaContent(attachments)) throw new Error("Agent prompt cannot be empty.");
    const ids = normalizeRequestIds(requestIds);
    const completion = this.createCompletion(ids.runId);
    void this.submitRunForSession(sessionId, input, attachments, ids, promptContext, capabilitySelection, fastMode, modelRoute)
      .then(result => { if (!result.accepted) throw errorFromHostOperation(result); })
      .catch((error) => {
        if (isTransientHostError(error)) {
          this.reportError(error);
          this.scheduleReconnect();
        } else {
          this.rejectCompletion(ids.runId, error);
        }
      });
    return { runId: ids.runId, messageId: ids.messageId, completion };
  }

  /** 明确返回 admission 结果的跨进程 API；旧 submitPrompt 保持乐观同步句柄兼容。 */
  async submitRun(
    input: string,
    attachments: AgentAttachment[] = [],
    requestIds?: RuntimeRequestIds,
    promptContext?: string,
    capabilitySelection?: AgentCapabilitySelection,
    fastMode?: boolean
  ): Promise<HostOperationResult<{ runId: string; messageId: string }>> {
    return await this.submitRunForSession(this.focusedSessionId, input, attachments, requestIds, promptContext, capabilitySelection, fastMode);
  }

  async submitRunForSession(
    sessionId: string | undefined,
    input: string,
    attachments: AgentAttachment[] = [],
    requestIds?: RuntimeRequestIds,
    promptContext?: string,
    capabilitySelection?: AgentCapabilitySelection,
    fastMode?: boolean,
    modelRoute?: "tool"
  ): Promise<HostOperationResult<{ runId: string; messageId: string }>> {
    if (!input.trim() && !hasNativeMediaContent(attachments)) throw new Error("Agent prompt cannot be empty.");
    const ids = normalizeRequestIds(requestIds);
    const socket = this.socket;
    const hostEpoch = this.hostEpoch;
    const targetSessionId = sessionId ?? this.focusedSessionId;
    const payload = {
      input,
      attachments,
      runId: ids.runId,
      messageId: ids.messageId,
      turnId: ids.turnId,
      browserChoices: requestIds?.browserChoices,
      allowUserInput: this.options.surface === "desktop",
      parentRunId: ids.parentRunId,
      continuationSource: ids.continuationSource,
      retryOfMessageId: ids.retryOfMessageId,
      promptContext,
      replaceUserMessageId: ids.replaceUserMessageId,
      capabilitySelection,
      fastMode,
      modelRoute,
      sessionId,
      writeIntent: true,
      expectedRevision: this.currentRevision(sessionId)
    };
    const rejected = await this.request<HostOperationResult<{ runId: string; messageId: string }>>("run.submit", payload);
    // The Host checks this revision before writer acquisition or run admission. Only
    // that explicit rejection can be retried; a lost response may have committed.
    const rejection = asRecord(rejected.errorData);
    if (rejected.accepted !== false || rejected.errorCode !== "run_revision_conflict_before_admission"
      || typeof payload.expectedRevision !== "number" || !Number.isSafeInteger(payload.expectedRevision) || payload.expectedRevision < 0
      || rejection.expectedRevision !== payload.expectedRevision
      || typeof rejection.currentRevision !== "number" || !Number.isSafeInteger(rejection.currentRevision) || rejection.currentRevision < 0
      || rejection.currentRevision !== rejected.revision
      || rejection.currentRevision <= payload.expectedRevision
      || rejected.reason !== `Runtime Host revision conflict: expected ${String(payload.expectedRevision)}, current ${String(rejection.currentRevision)}.`
      || socket === undefined || socket.destroyed || this.socket !== socket || this.hostEpoch !== hostEpoch
      || targetSessionId === undefined || rejected.sessionId !== targetSessionId) return rejected;
    await this.refreshRuntimeSnapshot(targetSessionId);
    const current = this.snapshots.get(targetSessionId);
    if (this.closed || this.retired || socket.destroyed || this.socket !== socket || this.hostEpoch !== hostEpoch
      || current?.info.sessionId !== targetSessionId || current.state.kind !== "idle"
      || typeof current.revision !== "number" || !Number.isSafeInteger(current.revision) || current.revision < rejection.currentRevision) return rejected;
    // Reuse every request identity, keep CAS, and try at most once on the same owner.
    return await this.request("run.submit", { ...payload, sessionId: targetSessionId, expectedRevision: current.revision }, undefined, (dispatchedSocket) => {
      const latest = this.snapshots.get(targetSessionId);
      if (this.closed || this.retired || dispatchedSocket !== socket || socket.destroyed || this.hostEpoch !== hostEpoch
        || latest?.info.sessionId !== targetSessionId || latest.state.kind !== "idle"
        || typeof latest.revision !== "number" || !Number.isSafeInteger(latest.revision) || latest.revision < current.revision) {
        throw new Error("Runtime Host owner changed before retrying rejected run admission.");
      }
    });
  }

  async queueRunMessage(
    input: string,
    delivery: "steer" | "queue",
    attachments: AgentAttachment[] = [],
    requestIds?: RuntimeRequestIds
  ): Promise<HostOperationResult<QueuedAgentMessage>> {
    return await this.queueRunMessageForSession(this.focusedSessionId, input, delivery, attachments, requestIds);
  }

  async restoreBrowserDecisions(): Promise<void> {
    this.browserDecisionRecovery = true;
    if (!this.capabilities.includes("browser.decisions")) return;
    const ids = await this.request<string[]>("decision.pendingSessions", {});
    const results = await Promise.allSettled(ids.map(sessionId => this.ensureSession({ sessionId, focus: false, writeIntent: true, restoreDecisions: true })));
    for (const result of results) if (result.status === "rejected") this.reportError(result.reason);
  }

  async browserDecision(sessionId: string, autoRunId?: string): Promise<import("../../agent/browserDecision.js").BrowserDecisionOffer | undefined> {
    return await this.request("decision.view", { sessionId, autoRunId });
  }

  async pickBrowserDecision(sessionId: string, runId: string, optionId: string, note: string): Promise<"sent" | "queued"> {
    return await this.request("decision.pick", { sessionId, runId, optionId, note });
  }

  async queueRunMessageForSession(
    sessionId: string | undefined,
    input: string,
    delivery: "steer" | "queue",
    attachments: AgentAttachment[] = [],
    requestIds?: RuntimeRequestIds,
    expectedRunId?: string
  ): Promise<HostOperationResult<QueuedAgentMessage>> {
    const ids = normalizeRequestIds(requestIds);
    return await this.request("run.queue", {
      browserChoices: requestIds?.browserChoices,
      input,
      delivery,
      attachments,
      expectedRunId,
      messageId: ids.messageId,
      sessionId,
      writeIntent: true,
      expectedRevision: this.currentRevision(sessionId)
    });
  }

  async mutateQueuedRunMessageForSession(
    sessionId: string,
    action: "update" | "remove" | "move" | "steer" | "send-all",
    payload: { messageId?: string; input?: string; targetMessageId?: string; placeAfter?: boolean } = {}
  ): Promise<void> {
    await this.requestWithRuntimeRevision("run.queue.mutate", {
      sessionId,
      action,
      messageId: payload.messageId,
      input: payload.input,
      targetMessageId: payload.targetMessageId,
      placeAfter: payload.placeAfter,
      writeIntent: true
    }, sessionId);
  }

  async cancelRunRequest(
    runId: string,
    reason: AgentTurnCancellationReason,
    sessionId?: string
  ): Promise<HostOperationResult<{ runId: string }>> {
    return await this.request("run.cancel", { runId, reason, sessionId });
  }

  async pauseOwnedRunsForExit(): Promise<Array<{ sessionId: string; runId: string }>> {
    if (!this.capabilities.includes("runtime.client-owned-control")) {
      throw new Error("Runtime Host cannot safely pause only this client's runs.");
    }
    return await this.request("client.pause-owned-runs", {});
  }

  async answerPermissionRequest(requestId: string, result: PermissionResult, sessionId?: string): Promise<HostOperationResult<{ requestId: string }>> {
    return await this.request("run.permission", { requestId, result, sessionId, writeIntent: true, expectedRevision: this.currentRevision(sessionId) });
  }

  async pendingUserInput(sessionId: string): Promise<PendingUserInput[]> {
    return await this.request("input.list", { sessionId });
  }

  async answerUserInput(sessionId: string, runId: string, toolCallId: string, response: UserInputResponse): Promise<UserInputResult> {
    return await this.request("input.answer", { sessionId, runId, toolCallId, response });
  }

  async continueRun(sourceRunId: string, requestIds?: RuntimeRequestIds, sessionId?: string): Promise<HostOperationResult<{ runId: string; messageId: string }>> {
    const ids = normalizeRequestIds(requestIds);
    return await this.request("run.continue", {
      sourceRunId,
      runId: ids.runId,
      messageId: ids.messageId,
      turnId: ids.turnId,
      allowUserInput: this.options.surface === "desktop",
      sessionId,
      writeIntent: true,
      expectedRevision: this.currentRevision(sessionId)
    });
  }

  async inspectRun(runId: string): Promise<unknown> {
    return await this.request("run.inspect", { runId });
  }

  async listRuns(options: { sessionId?: string; status?: string; limit?: number; cursor?: string } = {}): Promise<unknown> {
    return await this.request("run.list", options);
  }

  async subscribeRuntimeEvents(options: { afterSequence?: number; runId?: string; sessionId?: string; limit?: number } = {}): Promise<unknown> {
    return await this.request("runtime.events", options);
  }

  async taskCreate(input: { task: unknown; taskRunId?: string; sessionId?: string; parentRunId?: string }): Promise<HostOperationResult<unknown>> {
    return await this.request("task.create", input);
  }

  async taskStart(taskRunId: string, input: { attemptId?: string; runId?: string; turnId?: string; retrySafety?: string } = {}): Promise<HostOperationResult<unknown>> {
    return await this.request("task.start", { taskRunId, ...input });
  }

  async taskRun(taskRunId: string, input: { retrySafety?: string } = {}): Promise<HostOperationResult<unknown>> {
    return await this.request("task.run", { taskRunId, ...input });
  }

  async refreshDailyDiary(dateKey: string, force = false): Promise<HostOperationResult<unknown>> {
    return await this.request("diary.refresh", { dateKey, force });
  }

  async reflectionRun(dateKey: string, force = false): Promise<HostOperationResult<unknown>> {
    return await this.request("reflection.run", { dateKey, force });
  }

  async heartbeatStatus(): Promise<unknown> {
    return await this.request("heartbeat.status", {});
  }

  async heartbeatRun(): Promise<HostOperationResult<unknown>> {
    return await this.request("heartbeat.run", {});
  }

  async sendOwnerNotification(text: string): Promise<void> {
    if (!text.trim()) throw new Error("Owner notification must not be empty.");
    await this.request("owner-notification.send", { text });
  }

  async subscribeOwnerNotifications(
    listener: (notification: { notificationId: string; text: string }) => void | Promise<void>
  ): Promise<() => void> {
    this.ownerNotificationListeners.add(listener);
    if (!this.ownerNotificationsSubscribed) {
      this.ownerNotificationsSubscribed = true;
      try {
        await this.request("owner-notification.subscribe", {});
      } catch (error) {
        this.ownerNotificationsSubscribed = false;
        this.ownerNotificationListeners.delete(listener);
        throw error;
      }
    }
    return () => {
      this.ownerNotificationListeners.delete(listener);
      if (this.ownerNotificationListeners.size !== 0 || !this.ownerNotificationsSubscribed) return;
      this.ownerNotificationsSubscribed = false;
      void this.request("owner-notification.unsubscribe", {}).catch((error) => this.reportError(error));
    };
  }

  async acknowledgeOwnerNotification(notificationId: string, delivered: boolean, error?: string): Promise<void> {
    await this.request("owner-notification.ack", {
      notificationId,
      delivered,
      error: delivered ? undefined : error?.slice(0, 500)
    });
  }

  async taskCancel(taskRunId: string, reason?: string): Promise<HostOperationResult<unknown>> {
    return await this.request("task.cancel", { taskRunId, reason });
  }

  async taskApprove(taskRunId: string, approvalId: string): Promise<HostOperationResult<unknown>> {
    return await this.request("task.approve", { taskRunId, approvalId });
  }

  async taskResume(taskRunId: string, input: { runId?: string; turnId?: string; retrySafety?: string } = {}): Promise<HostOperationResult<unknown>> {
    return await this.request("task.resume", { taskRunId, ...input });
  }

  async taskRetry(taskRunId: string): Promise<HostOperationResult<unknown>> {
    return await this.request("task.retry", { taskRunId });
  }

  async taskGet(taskRunId: string): Promise<unknown> {
    return await this.request("task.get", { taskRunId });
  }

  async taskMessage(taskRunId: string, sessionId: string, message: string, messageId?: string): Promise<unknown> {
    return await this.request("task.message", { taskRunId, sessionId, message, messageId });
  }

  async taskContinue(taskRunId: string, sessionId: string, message: string, messageId?: string): Promise<unknown> {
    return await this.request("task.continue", { taskRunId, sessionId, message, messageId });
  }

  async taskWait(taskRunId: string, sessionId: string, waitMs = 0, afterRevision?: number): Promise<unknown> {
    return await this.request("task.wait", { taskRunId, sessionId, waitMs, afterRevision });
  }

  async taskInspect(taskRunId: string, sessionId: string, options: import("../TaskCommunication.js").TaskInspectionOptions = {}): Promise<import("../TaskCommunication.js").TaskInspection> {
    return await this.request("task.inspect", { taskRunId, sessionId, ...options });
  }

  async processList(sessionId: string, options: { includeExited?: boolean } = {}): Promise<import("../ManagedProcessService.js").ManagedProcessSnapshot[]> {
    return await this.request("process.list", { sessionId, ...options });
  }

  async processOutput(
    sessionId: string,
    processId: string,
    options: import("../ManagedProcessService.js").ReadManagedProcessOutputOptions = {}
  ): Promise<{ process: import("../ManagedProcessService.js").ManagedProcessSnapshot; output: import("../ManagedProcessService.js").ManagedProcessOutput }> {
    return await this.request("process.output", { sessionId, processId, ...options });
  }

  async stopProcess(sessionId: string, processId: string, reason?: string): Promise<import("../ManagedProcessService.js").ManagedProcessSnapshot> {
    return await this.request("process.stop", { sessionId, processId, reason });
  }

  async taskList(options: { status?: string; limit?: number; cursor?: number; order?: "asc" | "desc" } = {}): Promise<unknown> {
    return await this.request("task.list", options);
  }

  async taskEvents(taskRunId: string, limit?: number): Promise<unknown> {
    return await this.request("task.events", { taskRunId, limit });
  }

  async automationCreate(input: AutomationCreateInput): Promise<HostOperationResult<unknown>> {
    return await this.request("automation.create", input);
  }

  async automationList(): Promise<unknown> {
    return await this.request("automation.list", {});
  }

  async automationPause(automationId: string): Promise<HostOperationResult<unknown>> {
    return await this.request("automation.pause", { automationId });
  }

  async automationResume(automationId: string): Promise<HostOperationResult<unknown>> {
    return await this.request("automation.resume", { automationId });
  }

  async automationDelete(automationId: string): Promise<HostOperationResult<unknown>> {
    return await this.request("automation.delete", { automationId });
  }

  async automationRun(automationId: string): Promise<HostOperationResult<unknown>> {
    return await this.request("automation.run", { automationId });
  }

  async automationPending(automationId?: string): Promise<unknown> {
    return await this.request("automation.pending", { automationId });
  }

  async sessionCommand(command: string, input: unknown, sessionId: string, scope?: string, revision?: number): Promise<unknown> {
    return await this.request("session.command", { command, input, sessionId, scope, revision });
  }

  async sessionGoalGet(sessionId?: string): Promise<SessionGoalRecord | undefined> {
    return await this.request("session.goal.get", { sessionId });
  }

  async sessionGoalSet(sessionId: string, objective: string, options: { tokenBudget?: number; expected?: SessionGoalExpected } = {}): Promise<HostOperationResult<SessionGoalRecord>> {
    return await this.request("session.goal.set", { sessionId, objective, tokenBudget: options.tokenBudget, expected: options.expected });
  }

  async sessionGoalPause(sessionId: string, expected?: SessionGoalExpected): Promise<HostOperationResult<SessionGoalRecord>> {
    return await this.request("session.goal.pause", { sessionId, expected });
  }

  async sessionGoalResume(sessionId: string, expected?: SessionGoalExpected): Promise<HostOperationResult<SessionGoalRecord>> {
    return await this.request("session.goal.resume", { sessionId, expected });
  }

  async sessionGoalClear(sessionId: string, expected?: SessionGoalExpected): Promise<HostOperationResult<undefined>> {
    return await this.request("session.goal.clear", { sessionId, expected });
  }

  async graphPause(graphId: string): Promise<HostOperationResult<unknown>> {
    return await this.request("graph.pause", { graphId });
  }

  async graphResume(graphId: string): Promise<HostOperationResult<unknown>> {
    return await this.request("graph.resume", { graphId });
  }

  async graphCancel(graphId: string): Promise<HostOperationResult<unknown>> {
    return await this.request("graph.cancel", { graphId });
  }

  async graphInspect(graphId: string): Promise<unknown> {
    return await this.request("graph.inspect", { graphId });
  }

  async graphList(): Promise<unknown> {
    return await this.request("graph.list", {});
  }

  async graphEvents(graphId: string, options: { afterSequence?: number; limit?: number } = {}): Promise<unknown> {
    return await this.request("graph.events", { graphId, ...options });
  }

  async capabilityRegister(input: Omit<CapabilityRegistrationInput, "ownerId">): Promise<HostOperationResult<CapabilityRegistration>> {
    return await this.request("capability.register", input);
  }

  async capabilityReplace(registrationId: string, schema: unknown, expiresAt?: string): Promise<HostOperationResult<CapabilityRegistration>> {
    return await this.request("capability.replace", { registrationId, schema, expiresAt });
  }

  async capabilityAdmit(registrationId: string): Promise<HostOperationResult<CapabilityRegistration>> {
    return await this.request("capability.admit", { registrationId });
  }

  async capabilityReject(registrationId: string, reason?: string): Promise<HostOperationResult<CapabilityRegistration>> {
    return await this.request("capability.reject", { registrationId, reason });
  }

  async capabilityRelease(registrationId: string, reason?: string): Promise<HostOperationResult<CapabilityRegistration>> {
    return await this.request("capability.release", { registrationId, reason });
  }

  async forkSession(session?: string, upToEvent?: number): Promise<ForkedSession> {
    return await this.request("session.fork", { session, upToEvent });
  }

  async capabilityList(): Promise<CapabilityRegistration[]> {
    return await this.request("capability.list", {});
  }

  async capabilityInvoke(input: Omit<CapabilityInvocationInput, "invocationId">): Promise<HostOperationResult<CapabilityInvocation>> {
    return await this.request("capability.invoke", input);
  }

  async capabilityAccept(invocationId: string): Promise<HostOperationResult<CapabilityInvocation>> {
    return await this.request("capability.accept", { invocationId });
  }

  async capabilityStart(invocationId: string): Promise<HostOperationResult<CapabilityInvocation>> {
    return await this.request("capability.start", { invocationId });
  }

  async capabilityResult(invocationId: string, result: unknown): Promise<HostOperationResult<CapabilityInvocation>> {
    return await this.request("capability.result", { invocationId, result });
  }

  async capabilityChunk(invocationId: string, chunkIndex: number, data: unknown, final = false): Promise<HostOperationResult<CapabilityInvocation>> {
    return await this.request("capability.chunk", { invocationId, chunkIndex, data, final });
  }

  async capabilityFail(invocationId: string, error: string): Promise<HostOperationResult<CapabilityInvocation>> {
    return await this.request("capability.fail", { invocationId, error });
  }

  async capabilityCancel(invocationId: string, reason?: string): Promise<HostOperationResult<CapabilityInvocation>> {
    return await this.request("capability.cancel", { invocationId, reason });
  }

  async capabilityGet(invocationId: string): Promise<CapabilityInvocation | undefined> {
    return await this.request("capability.get", { invocationId });
  }

  onCapabilityOffer(listener: (offer: { invocation: CapabilityInvocation; registration: CapabilityRegistration }) => void): () => void {
    this.capabilityOfferListeners.add(listener);
    return () => this.capabilityOfferListeners.delete(listener);
  }

  async steer(input: string, attachments: AgentAttachment[] = [], requestIds?: RuntimeRequestIds): Promise<QueuedAgentMessage> {
    this.assertQueueable(input, attachments);
    const ids = normalizeRequestIds(requestIds);
    return await this.request<QueuedAgentMessage>("queue", {
      input,
      attachments,
      delivery: "steer",
      messageId: ids.messageId,
      sessionId: this.focusedSessionId,
      writeIntent: true,
      expectedRevision: this.currentRevision()
    });
  }

  async enqueue(input: string, attachments: AgentAttachment[] = [], requestIds?: RuntimeRequestIds): Promise<QueuedAgentMessage> {
    this.assertQueueable(input, attachments);
    const ids = normalizeRequestIds(requestIds);
    return await this.request<QueuedAgentMessage>("queue", {
      input,
      attachments,
      delivery: "queue",
      messageId: ids.messageId,
      sessionId: this.focusedSessionId,
      writeIntent: true,
      expectedRevision: this.currentRevision()
    });
  }

  async continueInterruptedTurn(): Promise<AgentRunOutcome | undefined> {
    const submitted = await this.startInterruptedTurn();
    return submitted?.completion;
  }

  async startInterruptedTurn(requestIds?: RuntimeRequestIds, mode: "exact" | "newTurn" = "exact"): Promise<SubmittedAgentRun | undefined> {
    return await this.startInterruptedTurnForSession(this.focusedSessionId, requestIds, mode);
  }

  async startInterruptedTurnForSession(sessionId: string | undefined, requestIds?: RuntimeRequestIds, mode: "exact" | "newTurn" = "exact"): Promise<SubmittedAgentRun | undefined> {
    const ids = normalizeRequestIds(requestIds);
    const completion = this.createCompletion(ids.runId);
    let result: { runId: string; messageId: string } | undefined;
    try {
      result = await this.request<{ runId: string; messageId: string } | undefined>("start-interrupted", {
        runId: ids.runId,
        messageId: ids.messageId,
        turnId: ids.turnId,
        allowUserInput: this.options.surface === "desktop",
        parentRunId: ids.parentRunId,
        continuationSource: ids.continuationSource,
        mode,
        sessionId,
        writeIntent: true,
        expectedRevision: this.currentRevision(sessionId)
      });
    } catch (error) {
      // 调用方拿不到 completion 句柄；重连恢复或 close() 后的拒绝也必须被观察。
      void completion.catch(() => undefined);
      if (!isTransientHostError(error)) {
        this.rejectCompletion(ids.runId, error);
      } else {
        this.scheduleReconnect();
      }
      throw error;
    }
    if (!result) {
      this.completions.delete(ids.runId);
      return undefined;
    }
    return { runId: result.runId, messageId: result.messageId, completion };
  }

  async waitForIdle(sessionId?: string): Promise<void> {
    if (this.closed) return;
    if (this.connectionRecoveryError) throw this.connectionRecoveryError;
    if (sessionId !== undefined) {
      const target = this.snapshots.get(sessionId) ?? (this.focusedSessionId === sessionId ? this.snapshot : undefined);
      if (!target || target.state.kind === "idle") return;
    } else if (this.snapshots.size > 0 && [...this.snapshots.values()].every((current) => current.state.kind === "idle")) {
      return;
    } else if (this.snapshots.size === 0 && (!this.snapshot || this.snapshot.state.kind === "idle")) {
      return;
    }
    await new Promise<void>((resolve, reject) => {
      // subscribe 会同步回放 pendingUpdates，settle 可能在 unsubscribe 返回前就触发。
      const waiter: { settled: boolean; unsubscribe?: () => void } = { settled: false };
      const settle = (error?: Error): void => {
        if (waiter.settled) return;
        waiter.settled = true;
        this.idleWaiters.delete(settle);
        waiter.unsubscribe?.();
        if (error) reject(error);
        else resolve();
      };
      waiter.unsubscribe = this.subscribeAllRuntimeEvents((update) => {
        if (sessionId !== undefined) {
          if (update.snapshot.info.sessionId === sessionId && update.snapshot.state.kind === "idle") settle();
        } else if ([...this.snapshots.values()].every((current) => current.state.kind === "idle")) {
          settle();
        }
      });
      // close() 或永久断线后不会再有 idle 事件，挂起的等待由 close() 统一了结。
      if (!waiter.settled) this.idleWaiters.add(settle);
    });
  }

  cancelCurrentRun(reason: AgentTurnCancellationReason): void {
    const runId = this.activeRunId();
    if (!runId) return;
    void this.request("cancel", { runId, reason, sessionId: this.focusedSessionId }).catch((error) => this.reportError(error));
  }

  cancelRun(runId: string, reason: AgentTurnCancellationReason): boolean {
    const active = this.activeRunId();
    if (active !== runId) return false;
    void this.request("cancel", { runId, reason, sessionId: this.focusedSessionId }).catch((error) => this.reportError(error));
    return true;
  }

  answerPermission(requestId: string, result: PermissionResult): void {
    void this.request("permission", { requestId, result, sessionId: this.focusedSessionId, writeIntent: true, expectedRevision: this.currentRevision() }).catch((error) => this.reportError(error));
  }

  async claimSession(session: string): Promise<void> {
    await this.request("session.claim", { session });
  }

  async releaseSessionClaim(session?: string): Promise<void> {
    await this.request("session.release", { session });
  }

  async resumeSession(session: string): Promise<ResumedAgentSession> {
    const sessionId = sessionIdFromFile(session);
    const resumed = await this.requestWithRuntimeRevision<ResumedAgentSession>("resume", { session }, sessionId);
    this.focusedSessionId = sessionId;
    const snapshot = this.snapshots.get(sessionId);
    if (snapshot) this.snapshot = snapshot;
    return resumed;
  }

  async listRuntimeSessions(): Promise<RuntimeHostSessionSummary[]> {
    let read: SessionListRead | undefined;
    try {
      const sessions = await this.request<RuntimeHostSessionSummary[]>("session.list", {}, undefined, (socket) => {
        // Backpressure may queue the frame before socket.write; protecting that interval is conservative.
        read = { socket, hostEpoch: this.hostEpoch, ordinal: ++this.sessionListOrdinal,
          snapshotWrites: new Set(), summaryWrites: new Set(), removals: new Set() };
        this.sessionListReads.add(read);
      });
      if (read !== undefined && !this.closed && !read.socket.destroyed && this.socket === read.socket
        && this.hostEpoch === read.hostEpoch && read.ordinal > this.committedSessionListOrdinal) {
        this.applyCursorlessSessionSummaries(sessions, read);
        this.committedSessionListOrdinal = read.ordinal;
      }
      // TUI consumes this return value directly; return the same reconciled view as cache readers.
      return this.runtimeSnapshots();
    } finally {
      if (read !== undefined) this.sessionListReads.delete(read);
    }
  }

  runtimeSnapshots(): RuntimeHostSessionSummary[] {
    const sessions = this.runtimeSessions.map((session) => ({ ...session, snapshot: this.snapshots.get(session.sessionId) ?? session.snapshot }));
    const known = new Set(sessions.map((session) => session.sessionId));
    // 新会话的事件可能比包含它的列表先到；不能把已收到的快照藏到下一次列表刷新。
    return [...sessions, ...[...this.snapshots.entries()].filter(([sessionId]) => !known.has(sessionId)).map(([sessionId, snapshot]) => ({
      sessionId,
      snapshot,
      primary: sessions.length === 0 && sessionId === this.focusedSessionId,
      lastActiveAt: Date.now()
    }))];
  }

  getFocusedSessionId(): string | undefined {
    return this.focusedSessionId;
  }

  async executeOneShot(input: string, attachments: AgentAttachment[], options: RunCommandOptions, runId: string): Promise<RunCommandResult & { output: string }> {
    return await this.executeRun(this.focusedSessionId!, input, attachments, options, runId);
  }

  async executeRun(sessionId: string, input: string, attachments: AgentAttachment[], options: RunCommandOptions, runId: string): Promise<RunCommandResult & { output: string }> {
    return await this.request("run.execute", { sessionId, input, attachments, options, runId });
  }

  async ensureSession(options: { restoreDecisions?: boolean; sessionId?: string; isolation?: RuntimeIsolation; writeIntent?: boolean; focus?: boolean; runOptions?: RunCommandOptions; processLifetime?: "runtime" | "execution-environment" } = {}): Promise<{ sessionId: string; snapshot: InteractiveRuntimeSnapshot }> {
    const result = await this.request<{
      sessionId: string;
      snapshot: InteractiveRuntimeSnapshot;
      sequence: number;
      sessions: RuntimeHostSessionSummary[];
    }>("session.ensure", { restoreDecisions: options.restoreDecisions, sessionId: options.sessionId, isolation: options.isolation, writeIntent: options.writeIntent, runOptions: options.runOptions, processLifetime: options.processLifetime });
    if (options.focus !== false) this.focusedSessionId = result.sessionId;
    this.applySessionSummaries(result.sessions, result.sequence);
    this.applySnapshot(result.snapshot, result.sequence, undefined, true);
    return { sessionId: result.sessionId, snapshot: result.snapshot };
  }

  async maskingOverview(): Promise<MaskingOverview> { return await this.request("privacy.overview", {}); }
  async maskingDetail(id: string): Promise<MaskRecord | undefined> { return await this.request("privacy.detail", { id }); }
  async clearMaskRecords(): Promise<void> { await this.request("privacy.clear", {}); }

  async focusSession(sessionId: string): Promise<InteractiveRuntimeSnapshot> {
    const result = await this.request<{ snapshot: InteractiveRuntimeSnapshot; sequence: number; sessions: RuntimeHostSessionSummary[] }>("snapshot", { sessionId });
    this.focusedSessionId = sessionId;
    this.applySessionSummaries(result.sessions, result.sequence);
    this.applySnapshot(result.snapshot, result.sequence, undefined, true);
    return result.snapshot;
  }

  async closeSession(sessionId: string): Promise<void> {
    await this.request("session.close", { sessionId });
    this.noteSessionListRemoval(sessionId);
    this.snapshots.delete(sessionId);
    this.snapshotSequences.delete(sessionId);
    this.runtimeSessions = this.runtimeSessions.filter((session) => session.sessionId !== sessionId);
    if (this.focusedSessionId === sessionId) {
      const primary = this.runtimeSessions.find((session) => session.primary);
      this.focusedSessionId = primary?.sessionId;
      this.snapshot = primary === undefined ? undefined : this.snapshots.get(primary.sessionId) ?? primary.snapshot;
    }
  }

  async worktreeList(): Promise<WorktreeRecord[]> {
    return await this.request<WorktreeRecord[]>("worktree.list", {});
  }

  async worktreeStatus(sessionId?: string): Promise<WorktreeStatusView[]> {
    return await this.request<WorktreeStatusView[]>("worktree.status", { sessionId });
  }

  async worktreeMerge(
    sessionId: string,
    options: { strategy?: "merge" | "squash"; deleteAfter?: boolean } = {}
  ): Promise<WorktreeMergeResult> {
    const result = await this.request<WorktreeMergeResult>("worktree.merge", {
      sessionId,
      strategy: options.strategy,
      deleteAfter: options.deleteAfter
    });
    await this.listRuntimeSessions();
    return result;
  }

  async worktreeRemove(sessionId: string, deleteBranch = false): Promise<void> {
    await this.request("worktree.remove", { sessionId, deleteBranch });
    await this.listRuntimeSessions();
  }

  async runExclusiveOperation<T>(_operation: RuntimeOperation, _execute: (signal: AbortSignal) => Promise<T>): Promise<T> {
    throw new Error("Remote runtime operations must use the Runtime Host command methods.");
  }

  async switchMessageVersion(messageId: string, direction: "prev" | "next", sessionId = this.focusedSessionId): Promise<void> {
    const result = await this.request<HostOperationResult<undefined>>("message.version", {
      messageId,
      direction,
      sessionId,
      writeIntent: true,
      expectedRevision: this.currentRevision(sessionId)
    });
    if (!result.accepted) throw errorFromHostOperation(result);
  }

  startBackgroundOperation<T extends { completion: Promise<unknown> }>(
    _operation: RuntimeOperation,
    _start: (signal: AbortSignal) => T
  ): T {
    throw new Error("Remote background operations must use executeCommand().");
  }

  async compactConversation(hint?: string): Promise<string> {
    return await this.request<string>("compact", { hint, sessionId: this.focusedSessionId, writeIntent: true, expectedRevision: this.currentRevision() });
  }

  getSnapshot(sessionId = this.focusedSessionId): InteractiveRuntimeSnapshot {
    const focused = sessionId === undefined ? this.snapshot : this.snapshots.get(sessionId);
    if (!focused) throw this.lastError ?? new Error("Runtime Host snapshot is not ready.");
    return focused;
  }

  subscribe(listener: (update: AgentRuntimeUpdate) => void): () => void {
    this.listeners.add(listener);
    if (this.pendingUpdates.length) {
      const updates = this.pendingUpdates.splice(0);
      for (const update of updates) {
        if (update.snapshot.info.sessionId === this.focusedSessionId) {
          listener({ ...update, snapshot: this.snapshots.get(update.snapshot.info.sessionId) ?? update.snapshot });
        }
      }
    }
    return () => this.listeners.delete(listener);
  }

  /** Desktop 状态聚合需要接收 Host 注册表中所有 session 的快照；TUI 仍使用 subscribe。 */
  subscribeAllRuntimeEvents(listener: (update: AgentRuntimeUpdate) => void): () => void {
    this.allListeners.add(listener);
    return () => this.allListeners.delete(listener);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.connectionState = { kind: "closed" };
    for (const waiter of this.readinessWaiters) waiter(new Error("Runtime Host client is closed."));
    this.connectionRecoveryAttempt = undefined;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    if (this.stableResetTimer) clearTimeout(this.stableResetTimer);
    this.stableResetTimer = undefined;
    for (const pending of this.pending.values()) pending.reject(new Error("Runtime Host client closed."));
    this.pending.clear();
    this.rejectCompletions(new Error("Runtime Host client closed."));
    this.ownerNotificationsSubscribed = false;
    this.ownerNotificationListeners.clear();
    for (const settle of [...this.idleWaiters]) settle();
    // 等本地 socket 完成关闭，让 Host 有机会在 close 回调中释放该 client 的
    // session claim/capability owner；最多等待 1 秒，不能把退出变成无限等待。
    await this.disconnectSocket();
  }

  async executeCommand(input: string, source: HostSurface, sessionId = this.focusedSessionId): Promise<RuntimeCommandResult | undefined> {
    return await this.request<RuntimeCommandResult | undefined>("command", {
      input,
      source,
      sessionId,
      writeIntent: commandWritesSession(input),
      expectedRevision: this.currentRevision(sessionId)
    });
  }

  async contextStatus(): Promise<ContextStatus> {
    return await this.request<ContextStatus>("agent.context", { sessionId: this.focusedSessionId });
  }

  async usage(): Promise<{ summary: UsageSummary; report: string; modelRequests?: unknown }> {
    return await this.request<{ summary: UsageSummary; report: string; modelRequests?: unknown }>("agent.usage", { sessionId: this.focusedSessionId });
  }

  async listModels(): Promise<ModelChoice[]> {
    return await this.request<ModelChoice[]>("agent.models", { sessionId: this.focusedSessionId });
  }

  async refreshModel(): Promise<ModelRuntimeInfo> {
    const sessionId = this.focusedSessionId;
    return await this.requestWithRuntimeRevision<ModelRuntimeInfo>("agent.refresh-model", { sessionId }, sessionId);
  }

  async switchModel(alias: string, thinking?: ThinkingSelection, sessionId = this.focusedSessionId): Promise<ModelRuntimeInfo> {
    return await this.requestWithRuntimeRevision<ModelRuntimeInfo>("agent.switch-model", { alias, thinking, sessionId }, sessionId);
  }

  async setPermissionMode(mode: PermissionMode): Promise<void> {
    const sessionId = this.focusedSessionId;
    const nextMode = await this.requestWithRuntimeRevision<PermissionMode>("agent.permission-mode", { mode, sessionId }, sessionId);
    const current = sessionId === undefined
      ? this.snapshot
      : this.snapshots.get(sessionId);
    if (current) {
      const next = { ...current, permissionMode: nextMode };
      for (const read of this.sessionListReads) read.snapshotWrites.add(next.info.sessionId);
      this.snapshots.set(next.info.sessionId, next);
      if (this.focusedSessionId === next.info.sessionId) this.snapshot = next;
    }
  }

  async startPlanDraft(sessionId: string, graphId: string, revision: number): Promise<unknown> {
    return await this.request("plan.start", { sessionId, graphId, revision });
  }

  async planList(sessionId: string): Promise<Array<ReturnType<typeof planStatus>>> {
    return await this.request("plan.list", { sessionId });
  }

  async runPermissionCommand(args: string[]): Promise<string> {
    const sessionId = this.focusedSessionId;
    return await this.requestWithRuntimeRevision<string>("agent.permission-command", { args, sessionId }, sessionId);
  }

  async listSessions(): Promise<SessionSummary[]> {
    return await this.request<SessionSummary[]>("agent.sessions", {});
  }

  async getPersonalizationState(sessionId = this.focusedSessionId): Promise<AgentPersonalizationState> {
    return await this.request("personalization.get", { sessionId });
  }

  async updateChatPersonalization(
    patch: ChatPersonalizationOverridePatch,
    expectedRevision: string,
    sessionId = this.focusedSessionId
  ): Promise<AgentPersonalizationState> {
    return await this.request("personalization.update-chat", { patch, expectedRevision, sessionId });
  }

  async updateGlobalPersonalization(
    update: GlobalPersonalizationUpdate,
    expectedRevision: string
  ): Promise<AgentPersonalizationState> {
    return await this.request("personalization.update-global", { update, expectedRevision });
  }

  async listSkills(): Promise<Awaited<ReturnType<CommandRuntime["listSkills"]>>> {
    return await this.request("skills.list", { sessionId: this.focusedSessionId });
  }

  async listTools(): Promise<Awaited<ReturnType<CommandRuntime["listTools"]>>> {
    return await this.request("tools.list", { sessionId: this.focusedSessionId });
  }

  async mcpStatus(): Promise<Awaited<ReturnType<CommandRuntime["mcp"]["listServers"]>>> {
    return await this.request("mcp.status", { sessionId: this.focusedSessionId });
  }

  async mcpDetails(server: string): Promise<Awaited<ReturnType<CommandRuntime["mcp"]["describeServer"]>>> {
    return await this.request("mcp.details", { server, sessionId: this.focusedSessionId });
  }

  async mcpReconnect(server: string): Promise<Awaited<ReturnType<CommandRuntime["mcp"]["reconnectServer"]>>> {
    return await this.request("mcp.reconnect", { server, sessionId: this.focusedSessionId });
  }

  async mcpConfigure(servers?: string[], force = false): Promise<void> {
    await this.request("mcp.configure", { servers, force });
  }

  async memory<T>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
    return await this.request<T>("memory", { action, ...payload });
  }

  async runMemorySleep(): Promise<unknown> {
    return await this.memory("sleep-run-now", {});
  }

  async listArchivedMemory(): Promise<unknown> {
    return await this.memory("archive-list", {});
  }

  async memorySleepStatus(): Promise<{ state: string; lastRun?: unknown; sleepRuns?: unknown[] }> {
    return await this.memory("sleep-status", {});
  }

  async memorySleepRuns(): Promise<unknown[]> {
    return await this.memory("sleep-runs", {});
  }

  async previewMemorySleep(): Promise<MemorySleepPreview> {
    return await this.memory("sleep-preview", {});
  }

  async cancelMemorySleep(): Promise<boolean> {
    const result = await this.request<{ cancelled: boolean }>("memory.sleep.cancel", {});
    return result.cancelled;
  }

  async memoryEmbeddingStatus(): Promise<MemoryEmbeddingRuntimeStatus> {
    return await this.request("memory.embedding.status", {});
  }

  async downloadMemoryEmbeddingModel(model: LocalEmbeddingModelId): Promise<MemoryEmbeddingRuntimeStatus> {
    return await this.request("memory.embedding.download", { model });
  }

  async cancelMemoryEmbeddingDownload(model: LocalEmbeddingModelId): Promise<{ cancelled: boolean; status: MemoryEmbeddingRuntimeStatus }> {
    return await this.request("memory.embedding.cancel-download", { model });
  }

  async deleteMemoryEmbeddingModel(model: LocalEmbeddingModelId): Promise<{
    filesDeleted: number;
    bytesFreed: number;
    status: MemoryEmbeddingRuntimeStatus;
  }> {
    return await this.request("memory.embedding.delete", { model });
  }

  async rebuildMemoryEmbeddingIndex(): Promise<MemoryEmbeddingRuntimeStatus> {
    return await this.request("memory.embedding.rebuild", {});
  }

  async cancelMemoryEmbeddingRebuild(): Promise<{ cancelled: boolean; status: MemoryEmbeddingRuntimeStatus }> {
    return await this.request("memory.embedding.cancel-rebuild", {});
  }

  /** 让 owner 按指定会话或新会话重建 AgentSession。 */
  async restartRuntime(sessionId?: string): Promise<InteractiveRuntimeSnapshot> {
    const targetSessionId = sessionId ?? this.primarySessionId();
    const result = await this.requestWithRuntimeRevision<{ snapshot: InteractiveRuntimeSnapshot; sequence: number }>("runtime.restart", { sessionId }, targetSessionId);
    this.focusedSessionId = result.snapshot.info.sessionId;
    this.applySnapshot(result.snapshot, result.sequence, undefined, true);
    return result.snapshot;
  }

  /** 删除主 session 前轮换 Host 的 primary；普通 restart 不改变 session 身份。 */
  async rotatePrimarySession(): Promise<InteractiveRuntimeSnapshot> {
    const primarySessionId = this.primarySessionId();
    const result = await this.requestWithRuntimeRevision<InteractiveRuntimeSnapshot>(
      "runtime.rotate-primary",
      { sessionId: primarySessionId },
      primarySessionId
    );
    this.focusedSessionId = result.info.sessionId;
    await this.refreshRuntimeSnapshot(result.info.sessionId);
    return result;
  }

  /** 让 owner 切到一个全新的空会话（草稿），返回新会话信息（含新的 sessionId）。 */
  async startDraft(isolation: RuntimeIsolation = "shared"): Promise<AgentSessionInfo> {
    if (isolation === "worktree") return (await this.ensureSession({ isolation })).snapshot.info;
    const primarySessionId = this.primarySessionId();
    const info = await this.requestWithRuntimeRevision<AgentSessionInfo>("runtime.start-draft", { sessionId: primarySessionId }, primarySessionId);
    this.focusedSessionId = info.sessionId;
    await this.refreshRuntimeSnapshot(info.sessionId);
    return info;
  }

  /** 在运行时空闲时接管另一个配置环境的 owner，保证持久化根仍只有一个 writer。 */
  async restartOwner(): Promise<void> {
    if (this.ownerRestartPromise) return await this.ownerRestartPromise;
    const replacement = this.replaceOwner();
    this.ownerRestartPromise = replacement;
    try {
      await replacement;
    } finally {
      if (this.ownerRestartPromise === replacement) this.ownerRestartPromise = undefined;
    }
  }

  /** Explicitly retry this client's stopped recovery without replaying business requests. */
  async retryConnection(): Promise<void> {
    if (this.initializationError) {
      this.initializationError = undefined;
      this.lastError = undefined;
      this.lifecycle = "initializing";
    }
    if (this.closed) throw new Error("Runtime Host client is closed.");
    if (this.retired) throw new Error("Runtime Host retired after becoming idle. Connect again before starting new work.");
    if (this.connectionRetryPromise) return await this.connectionRetryPromise;
    if (!this.connectionRecoveryError && this.isSynchronized()) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    const retry = (async () => {
      await this.reconnect();
      if (this.closed) throw new Error("Runtime Host client is closed.");
      if (this.retired) throw new Error("Runtime Host retired after becoming idle. Connect again before starting new work.");
      if (this.connectionRecoveryError) throw this.connectionRecoveryError;
      if (!this.isSynchronized()) {
        throw new Error("Runtime Host connection was lost before recovery finished.");
      }
    })();
    this.connectionRetryPromise = retry;
    try {
      await retry;
    } finally {
      if (this.connectionRetryPromise === retry) this.connectionRetryPromise = undefined;
    }
  }

  private async open(): Promise<void> {
    // hello 之后仍可能有界失败（owner 半死：应答了握手却不再处理请求）；
    // 初始请求失败要关闭 client，避免留下半开的 socket 让调用方误以为连接可用。
    try {
      await this.openSocket();
      const status = await this.requestRaw<RuntimeHostStatus>("host.subscribe", {}, this.handshakeTimeoutMs);
      this.applyHostStatus(status);
    } catch (error) {
      await this.close().catch(() => undefined);
      throw error;
    }
  }

  private openSocket(): Promise<void> {
    if (this.readyPromise) return this.readyPromise;
    // 旧 socket 可能只收到半个 JSON 帧；新握手必须从干净的 JSONL 边界开始。
    this.decoder = new RuntimeHostFrameDecoder();
    this.readyPromise = new Promise<void>((resolve, reject) => {
      const socket = net.createConnection(this.options.registration.endpoint);
      this.socket = socket;
      const writer = new BoundedHostSocketWriter(socket);
      this.socketWriter = writer;
      socket.setEncoding("utf8");
      const helloRequestId = randomUUID();
      let settled = false;
      const fail = (error: Error): void => {
        if (!settled) {
          settled = true;
          clearTimeout(handshakeTimer);
          this.pending.delete(helloRequestId);
          this.readyPromise = undefined;
          reject(error);
        }
      };
      // 握手必须有界：owner 进程存活但事件循环卡死时，socket 能连上却永远不回 hello；
      // 无界等待会让 TUI/Desktop 的启动流程永久停在「runtime 未就绪」，重启也无法恢复。
      const handshakeTimer = setTimeout(() => {
        fail(new Error(`Runtime Host handshake timed out after ${String(this.handshakeTimeoutMs)}ms; the owner process may be busy or unresponsive.`));
        socket.destroy();
      }, this.handshakeTimeoutMs);
      handshakeTimer.unref?.();
      socket.on("connect", () => {
        const registrationIdentity = this.options.registration.configRoot !== undefined
          && this.options.registration.agentRoot !== undefined
          ? { configRoot: this.options.registration.configRoot, agentRoot: this.options.registration.agentRoot }
          : undefined;
        const identity = this.environmentTakeoverHandshake && registrationIdentity !== undefined
          ? registrationIdentity
          : currentRuntimeHostIdentity(this.options.spawnOptions ?? { configDir: this.options.configDir });
        this.send(socket, {
          kind: "hello",
          requestId: helloRequestId,
          protocolVersion,
          rootHash: this.options.registration.rootHash,
          token: this.options.registration.token,
          configRoot: identity.configRoot,
          agentRoot: identity.agentRoot,
          clientId: this.clientId,
          surface: this.options.surface ?? "cli",
          keepAlive: this.options.keepAlive,
          capabilities: [...runtimeHostCapabilities]
        });
      });
      socket.on("data", (chunk: string) => this.readClientData(socket, chunk));
      socket.once("error", (error: Error) => {
        this.lastError = error;
        fail(error);
      });
      socket.once("close", () => {
        writer.dispose();
        if (this.socket !== socket) return;
        if (!settled) fail(new Error("Runtime Host connection closed during handshake."));
        const error = new Error("Runtime Host connection closed.");
        this.rejectPendingRequests(this.initializationError ?? error);
        for (const waiter of this.readinessWaiters) waiter(this.initializationError ?? error);
        this.decoder = new RuntimeHostFrameDecoder();
        this.socket = undefined;
        if (!this.closed && !this.retired) this.connectionState = { kind: "unsynchronized" };
        if (this.socketWriter === writer) this.socketWriter = undefined;
        this.readyPromise = undefined;
        this.noteConnectionDropped();
        if (!this.closed && !this.retired && !this.initializationError && !this.reconnectInProgress) this.scheduleReconnect();
      });
      this.pending.set(helloRequestId, {
        resolve: (value) => {
          settled = true;
          clearTimeout(handshakeTimer);
          this.environmentTakeoverHandshake = false;
          const result = value as { hostEpoch: string; persistenceRoot: string; sequence?: number; capabilities: string[]; negotiatedCapabilities?: string[] };
          const epochChanged = result.hostEpoch !== this.hostEpoch;
          this.applyHostEpoch(result.hostEpoch);
          // hello 只报告 Host 高水位；同 owner 不确认事件，新 owner 等 gap/订阅完成再确认。
          if (epochChanged) { this.hostCursorAvailable = result.sequence !== undefined; this.lifecycle = "initializing"; if (result.sequence !== undefined) this.sequence = result.sequence; }
          // v5↔v5 协商生效集优先；旧 host 不回该字段时退化为 host 全集（行为同现状）。
          this.capabilities = result.negotiatedCapabilities ?? result.capabilities;
          this.noteConnectionEstablished();
          resolve();
        },
        reject: fail
      });
    });
    return this.readyPromise;
  }

  /** 握手成功后启动稳定计时：稳定运行满 stableConnectionMs 才把退避计数清零。 */
  private noteConnectionEstablished(): void {
    // 连接刚建立不算稳定；只有在它之上连续存活满 stableConnectionMs 才重置退避计数。
    if (this.stableResetTimer) clearTimeout(this.stableResetTimer);
    this.stableResetTimer = setTimeout(() => {
      this.stableResetTimer = undefined;
      this.reconnectAttempts = 0;
    }, runtimeHostReconnectStableMs);
    this.stableResetTimer.unref?.();
  }

  private noteConnectionDropped(): void {
    if (this.stableResetTimer) clearTimeout(this.stableResetTimer);
    this.stableResetTimer = undefined;
  }

  private scheduleReconnect(): void {
    if (this.initializationError) return;
    if (this.reconnectTimer || this.closed || this.retired) return;
    // spawn 熔断已断开：host 连续即死，停止 respawn 风暴并把终结错误透出给调用方。
    const circuitError = runtimeHostSpawnCircuitFor(this.options.registration.endpoint).failureError();
    if (circuitError) {
      this.stopConnectionRecovery(circuitError);
      return;
    }
    this.reconnectAttempts += 1;
    const delayMs = runtimeHostReconnectDelayMs(this.reconnectAttempts, {
      minMs: runtimeHostReconnectMinMs,
      maxMs: runtimeHostReconnectMaxMs,
      stableConnectionMs: runtimeHostReconnectStableMs
    });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      void this.reconnect().catch((error) => {
        if (error instanceof RuntimeHostSpawnCircuitOpenError) return;
        this.reportError(error);
        this.scheduleReconnect();
      });
    }, delayMs);
    this.reconnectTimer.unref?.();
  }

  private reconnect(): Promise<void> {
    const connecting = this.performReconnect();
    this.connectionReadyPromise = connecting;
    void connecting.finally(() => { if (this.connectionReadyPromise === connecting) this.connectionReadyPromise = undefined; }).catch(() => undefined);
    return connecting;
  }

  private async performReconnect(): Promise<void> {
    if (this.closed || this.retired) return;
    const attempt = {};
    this.connectionRecoveryAttempt = attempt;
    try {
      let registration = await readRegistration(runtimeHostPaths(this.persistenceRoot));
      if (this.closed || this.retired || this.connectionRecoveryAttempt !== attempt) return;
      if (registration && !isProcessAlive(registration.pid)) {
        await removeStaleRegistration(registration);
        registration = undefined;
      }
      if (registration && !registrationMatchesCurrentEnvironment(registration, this.options.spawnOptions)) {
        throw new Error("Runtime Host belongs to a different Biny configuration environment.");
      }
      if (this.closed || this.retired || this.connectionRecoveryAttempt !== attempt) return;
      if (!registration && this.options.spawnOptions) {
        const child = spawnRuntimeHostProcess(this.persistenceRoot, this.options.spawnOptions);
        registration = await waitForHostRegistration(this.persistenceRoot, child);
      }
      if (!registration) throw new Error("Runtime Host registration is not available.");
      if (this.closed || this.retired || this.connectionRecoveryAttempt !== attempt) return;
      this.options.registration = registration;
      await this.openSocket();
      const socket = this.socket;
      const hostEpoch = this.hostEpoch;
      const currentConnection = (): boolean => !this.closed && !this.retired
        && this.connectionRecoveryAttempt === attempt && socket !== undefined && !socket.destroyed
        && this.socket === socket && this.hostEpoch === hostEpoch;
      if (!socket || !currentConnection()) return;
      let result: { hostEpoch: string; snapshot: InteractiveRuntimeSnapshot; sessions: RuntimeHostSessionSummary[]; sequence: number; replayed: boolean; capabilities: string[] };
      try {
        const status = await this.requestRaw<RuntimeHostStatus>("host.subscribe", {}, this.handshakeTimeoutMs);
        this.applyHostStatus(status);
        await this.waitForLifecycleReady();
        result = await this.requestRaw("subscribe", {
          afterSequence: this.consumedSequence,
          afterHostEpoch: this.consumedHostEpoch,
          sessions: undefined
        }, this.handshakeTimeoutMs, (dispatchedSocket) => {
          if (dispatchedSocket !== socket || !currentConnection()) throw new Error("Runtime Host connection changed before recovery subscription.");
        });
      } catch (error) {
        // Only destroy the transport owned by this attempt, never a newer connection.
        if (currentConnection()) socket?.destroy();
        throw error;
      }
      if (!currentConnection()) return;
      this.capabilities = result.capabilities;
      if (this.browserAutomationConfigured) await this.applyBrowserAutomationLease((dispatchedSocket) => {
        if (dispatchedSocket !== socket || !currentConnection()) throw new Error("Runtime Host connection changed before browser lease recovery.");
      });
      if (!currentConnection()) return;
      if (this.focusedSessionId === undefined) this.focusedSessionId = result.snapshot.info.sessionId;
      this.applySnapshot(result.snapshot, result.sequence, result.hostEpoch, this.focusedSessionId === result.snapshot.info.sessionId);
      this.applySessionSummaries(result.sessions, result.sequence);
      if (!currentConnection()) return;
      if (this.ownerNotificationsSubscribed) {
        await this.requestRaw("owner-notification.subscribe", {}, this.handshakeTimeoutMs, (dispatchedSocket) => {
          if (dispatchedSocket !== socket || !currentConnection()) throw new Error("Runtime Host connection changed before owner notification recovery.");
        });
      }
      if (!currentConnection()) return;
      this.acknowledgeEvents(result.sequence, result.hostEpoch);
      // A hello is not recovery: only a current subscribed, synchronized connection
      // admits new local observations. Already rejected observations stay settled.
      this.connectionState = { kind: "synchronized", socket };
      if (this.browserDecisionRecovery) void this.restoreBrowserDecisions().catch(error => this.reportError(error));
      runtimeHostSpawnCircuitFor(this.options.registration.endpoint).recordSuccess();
      this.connectionRecoveryError = undefined;
      this.connectionRecoveryAttempt = undefined;
      await this.recoverCompletions();
    } catch (error) {
      if (this.connectionRecoveryAttempt !== attempt) return;
      if (error instanceof RuntimeHostSpawnCircuitOpenError) {
        this.stopConnectionRecovery(error);
      }
      throw error;
    }
  }

  private stopConnectionRecovery(error: RuntimeHostSpawnCircuitOpenError): void {
    if (this.closed || this.retired || this.connectionRecoveryError || this.isSynchronized()) return;
    this.connectionRecoveryAttempt = undefined;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this.connectionRecoveryError = error;
    this.reportError(error);
    this.rejectCompletions(error);
    for (const settle of [...this.idleWaiters]) settle(error);
  }

  private async applyBrowserAutomationLease(assertCurrent?: (socket: net.Socket) => void): Promise<boolean> {
    if (!this.capabilities.includes("browser.automation.lease")) return false;
    await this.requestRaw("browser.automation.set", { browserAutomation: this.browserAutomationEndpoint ?? null }, this.handshakeTimeoutMs, assertCurrent);
    return true;
  }

  private async recoverCompletions(): Promise<void> {
    const socket = this.socket;
    const hostEpoch = this.hostEpoch;
    const currentConnection = (): boolean => socket !== undefined && !socket.destroyed
      && this.socket === socket && this.hostEpoch === hostEpoch && !this.closed && !this.retired;
    for (const [runId, pending] of [...this.completions.entries()]) {
      if (!currentConnection()) return;
      if (this.completions.get(runId) !== pending) continue;
      const assertCurrent = (dispatchedSocket: net.Socket): void => {
        if (dispatchedSocket !== socket || !currentConnection() || this.completions.get(runId) !== pending) {
          throw new Error("Runtime Host connection or completion changed during recovery.");
        }
      };
      try {
        const inspected = await this.request<unknown>("run.inspect", { runId }, undefined, assertCurrent);
        if (!currentConnection()) return;
        if (this.completions.get(runId) !== pending) continue;
        if (inspected === undefined) {
          this.completions.delete(runId);
          pending.reject(new Error(`Runtime run ${runId} was not admitted before the Host connection was lost.`));
          continue;
        }
        let record = asRecord(inspected);
        let terminalStatus = record.terminalStatus;
        if (typeof terminalStatus !== "string") {
          const sessionId = typeof record.sessionId === "string" && record.sessionId.length > 0 ? record.sessionId : undefined;
          if (sessionId === undefined) {
            this.completions.delete(runId);
            pending.reject(new Error(`Runtime run ${runId} was admitted, but no active Host execution could be recovered.`));
            continue;
          }
          // subscribe may have sampled idle before the pending admission settled.
          // Refresh the inspected owner, never the currently focused session.
          await this.refreshRuntimeSnapshot(sessionId, assertCurrent);
          if (!currentConnection()) return;
          if (this.completions.get(runId) !== pending) continue;
          if (this.activeRunId(sessionId) === runId) continue;
          // Terminal persistence precedes the idle snapshot. A second read closes
          // the window where the run finished after the first inspection.
          record = asRecord(await this.request<unknown>("run.inspect", { runId }, undefined, assertCurrent));
          if (!currentConnection()) return;
          if (this.completions.get(runId) !== pending) continue;
          terminalStatus = record.terminalStatus;
          if (record.sessionId !== sessionId || typeof terminalStatus !== "string") {
            this.completions.delete(runId);
            pending.reject(new Error(`Runtime run ${runId} was admitted, but no active Host execution could be recovered.`));
            continue;
          }
        }
        const terminalPayload = asRecord(record.terminalPayload);
        const projection = asRecord(terminalPayload.projection);
        const outcome: AgentRunOutcome = {
          runId,
          status: terminalStatus as AgentRunOutcome["status"],
          stopReason: readRecoveryStopReason(terminalPayload.stopReason),
          finishReason: typeof terminalPayload.finishReason === "string" ? terminalPayload.finishReason : undefined,
          steps: typeof terminalPayload.steps === "number" ? terminalPayload.steps : 0,
          output: typeof terminalPayload.output === "string" ? terminalPayload.output : "",
          durationMs: typeof projection.durationMs === "number" ? projection.durationMs : 0,
          error: typeof terminalPayload.error === "string" ? terminalPayload.error : undefined
        };
        if (!isAgentRunOutcome(outcome)) continue;
        this.completions.delete(runId);
        pending.resolve(outcome);
      } catch (error) {
        if (!currentConnection()) return;
        if (this.completions.get(runId) !== pending) continue;
        if (!isTransientHostError(error)) this.reportError(error);
      }
    }
  }

  private async replaceOwner(): Promise<void> {
    if (this.closed) throw new Error("Runtime Host client is closed.");
    if (this.options.spawnOptions === undefined) throw new Error("Runtime Host cannot be replaced from this client.");
    const current = await this.request<{ snapshot: InteractiveRuntimeSnapshot; sessions: RuntimeHostSessionSummary[]; sequence: number }>("snapshot", {});
    this.applySessionSummaries(current.sessions, current.sequence);
    this.focusedSessionId = current.snapshot.info.sessionId;
    this.applySnapshot(current.snapshot, current.sequence, undefined, true);
    if (current.snapshot.state.kind !== "idle") throw new Error("Cannot replace the Runtime Host while it is busy.");

    const paths = runtimeHostPaths(this.persistenceRoot);
    const registration = await readRegistration(paths);
    if (!registration) {
      await this.reconnect();
      return;
    }
    if (this.hostEpoch !== undefined && registration.hostEpoch !== this.hostEpoch) {
      await this.reconnect();
      return;
    }
    if (registration.pid === process.pid) throw new Error("Cannot replace a Runtime Host owned by the current process.");

    this.reconnectInProgress = true;
    try {
      try {
        process.kill(registration.pid, "SIGTERM");
      } catch (error) {
        if (!isNoSuchProcess(error)) throw error;
      }
      await waitForHostExit(paths, registration);
      await this.disconnectSocket();
      await this.reconnect();
    } finally {
      this.reconnectInProgress = false;
    }
  }

  private async disconnectSocket(): Promise<void> {
    const socket = this.socket;
    if (!socket) return;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        socket.off("close", onClose);
        resolve();
      }, 1_000);
      const onClose = (): void => {
        clearTimeout(timer);
        resolve();
      };
      socket.once("close", onClose);
      socket.destroy();
    });
  }

  private readClientData(socket: net.Socket, chunk: string): void {
    if (this.socket !== socket) return;
    try {
      for (const line of this.decoder.push(chunk)) {
        try {
          this.handleClientFrame(decodeHostFrame(line));
        } catch (error) {
          this.reportError(error);
        }
        if (socket.destroyed || this.socket !== socket) return;
      }
    } catch (error) {
      socket.destroy(asError(error));
    }
  }

  private handleClientFrame(frame: unknown): void {
    if (isHostStatusFrame(frame)) {
      if (frame.status.hostEpoch === this.hostEpoch) this.applyHostStatus(frame.status);
      return;
    }
    if (isRetiredFrame(frame)) {
      if (this.closed || this.retired || frame.hostEpoch !== this.hostEpoch || !this.capabilities.includes("host.idle-retirement")) return;
      this.connectionState = { kind: "retired" };
      if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
      // 正常回收不是连接故障；已发出的请求仍由 disconnect 明确失败，绝不重放。
      this.socket?.destroy();
      return;
    }
    if (isOwnerNotificationFrame(frame)) {
      for (const listener of this.ownerNotificationListeners) {
        try {
          const pending = listener({ notificationId: frame.notificationId, text: frame.text });
          if (pending instanceof Promise) void pending.catch((error) => this.reportError(error));
        } catch (error) {
          this.reportError(error);
        }
      }
      return;
    }
    if (isResponseFrame(frame)) {
      const pending = this.pending.get(frame.requestId);
      if (!pending) return;
      this.pending.delete(frame.requestId);
      if (frame.ok) pending.resolve(frame.result);
      else pending.reject(errorFromHostFrame(frame));
      return;
    }
    if (isEventFrame(frame)) {
      if (frame.hostEpoch === this.consumedHostEpoch && frame.sequence <= this.consumedSequence) return;
      const sessionId = frame.update.snapshot.info.sessionId;
      this.applySnapshot(frame.update.snapshot, frame.sequence, frame.hostEpoch);
      // 事件仍需交付，但接收方使用的状态必须是已采纳快照，不能被旧回放带回过去。
      const update = { ...frame.update, snapshot: this.snapshots.get(sessionId) ?? frame.update.snapshot };
      try {
        for (const listener of this.allListeners) listener(update);
        if (this.focusedSessionId === undefined) this.focusedSessionId = sessionId;
        if (sessionId === this.focusedSessionId) {
          if (this.listeners.size) {
            for (const listener of this.listeners) listener(update);
          } else {
            this.pendingUpdates.push(update);
            if (this.pendingUpdates.length > eventHistoryLimit) this.pendingUpdates.splice(0, this.pendingUpdates.length - eventHistoryLimit);
          }
        }
      } catch (error) {
        // 未交付完整的帧不能被后续帧越过；重连可能让已接收它的 listener 再次看到该事件。
        this.socket?.destroy();
        throw error;
      }
      this.acknowledgeEvents(frame.sequence, frame.hostEpoch);
      return;
    }
    if (isCompletionFrame(frame)) {
      const pending = this.completions.get(frame.runId);
      if (!pending) return;
      this.completions.delete(frame.runId);
      pending.resolve(frame.outcome);
      return;
    }
    if (isCapabilityOfferFrame(frame)) {
      for (const listener of this.capabilityOfferListeners) listener({ invocation: frame.invocation, registration: frame.registration });
      return;
    }
    if (isGapFrame(frame)) {
      this.focusedSessionId = this.focusedSessionId ?? frame.snapshot.info.sessionId;
      this.applySnapshot(frame.snapshot, frame.sequence, frame.hostEpoch, this.focusedSessionId === frame.snapshot.info.sessionId);
      this.applySessionSummaries(frame.sessions, frame.sequence);
      // gap 明确结束旧区间，snapshot 不能补回已淘汰的通知。
      this.acknowledgeEvents(frame.sequence, frame.hostEpoch);
      // A gap resynchronizes every listed session, not just the Host's primary.
      // Notify with reconciled cache entries so newer per-session observations win.
      const sessionIds = new Set([frame.snapshot.info.sessionId, ...(frame.sessions?.map((session) => session.sessionId) ?? [])]);
      for (const sessionId of sessionIds) {
        const snapshot = this.snapshots.get(sessionId);
        if (!snapshot) continue;
        const update: AgentRuntimeUpdate = { snapshot };
        for (const listener of this.allListeners) listener(update);
        if (this.focusedSessionId === sessionId) {
          if (this.listeners.size) {
            for (const listener of this.listeners) listener(update);
          } else {
            this.pendingUpdates.push(update);
            if (this.pendingUpdates.length > eventHistoryLimit) this.pendingUpdates.splice(0, this.pendingUpdates.length - eventHistoryLimit);
          }
        }
      }
    }
  }

  private request<T>(operation: string, payload: unknown, timeoutMs?: number, onDispatch?: (socket: net.Socket) => void): Promise<T> {
    if (["host.info", "host.subscribe", "host.close", "client.keep-alive"].includes(operation)) return this.requestRaw(operation, payload, timeoutMs, onDispatch);
    if (operationLane(operation, asRecord(payload)) === "query") {
      // 单次读取只等执行域可用；历史同步仍由 observer 和需要 revision 的写操作负责。
      return this.waitForLifecycleReady(60_000).then(() => this.requestRaw<T>(operation, payload, timeoutMs, onDispatch));
    }
    if (this.lifecycle === "ready" && this.isSynchronized()) return this.requestRaw(operation, payload, timeoutMs, onDispatch);
    return this.waitForReady().then(() => this.requestRaw<T>(operation, payload, timeoutMs, onDispatch));
  }

  private requestRaw<T>(operation: string, payload: unknown, timeoutMs?: number, onDispatch?: (socket: net.Socket) => void): Promise<T> {
    if (this.closed) return Promise.reject(new Error("Runtime Host client is closed."));
    if (this.retired) return Promise.reject(new Error("Runtime Host retired after becoming idle. Connect again before starting new work."));
    return this.openSocket().then(() => new Promise<T>((resolve, reject) => {
      const requestId = randomUUID();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const settle = (settlement: { ok: true; value: unknown } | { ok: false; error: Error }): void => {
        if (timer) clearTimeout(timer);
        if (settlement.ok) resolve(settlement.value as T);
        else reject(settlement.error);
      };
      this.pending.set(requestId, {
        resolve: (value) => settle({ ok: true, value }),
        reject: (error) => settle({ ok: false, error })
      });
      if (timeoutMs !== undefined) {
        timer = setTimeout(() => {
          this.pending.delete(requestId);
          reject(new Error(`Runtime Host request "${operation}" timed out after ${String(timeoutMs)}ms.`));
        }, timeoutMs);
        timer.unref?.();
      }
      const socket = this.socket;
      if (!socket || socket.destroyed) {
        this.pending.delete(requestId);
        settle({ ok: false, error: new Error("Runtime Host is disconnected.") });
        return;
      }
      try {
        onDispatch?.(socket);
      } catch (error) {
        this.pending.delete(requestId);
        settle({ ok: false, error: asError(error) });
        return;
      }
      this.send(socket, { kind: "request", requestId, operation, payload });
    }));
  }

  /** Runtime 重建会重置快照 revision；这些幂等控制写入可在刷新快照后安全重试一次。 */
  private async requestWithRuntimeRevision<T>(operation: string, payload: Record<string, unknown>, sessionId = this.focusedSessionId): Promise<T> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        return await this.request<T>(operation, { ...payload, expectedRevision: this.currentRevision(sessionId) });
      } catch (error) {
        if (attempt > 0 || !isRuntimeRevisionConflict(error)) throw error;
        await this.refreshRuntimeSnapshot(sessionId);
      }
    }
    throw new Error("Runtime Host revision retry was exhausted.");
  }

  private async refreshRuntimeSnapshot(sessionId?: string, assertCurrent?: (socket: net.Socket) => void): Promise<void> {
    const current = await this.request<{ snapshot: InteractiveRuntimeSnapshot; sessions: RuntimeHostSessionSummary[]; sequence: number }>("snapshot", { sessionId }, undefined, assertCurrent);
    // Recovery must validate its connection and pending handle before either
    // cache write, not only after this helper has returned.
    if (assertCurrent) {
      if (!this.socket) throw new Error("Runtime Host is disconnected.");
      assertCurrent(this.socket);
    }
    this.applySessionSummaries(current.sessions, current.sequence);
    this.applySnapshot(current.snapshot, current.sequence, undefined, sessionId === undefined || sessionId === this.focusedSessionId);
  }

  /**
   * subscribe/snapshot 响应在 Host execute 时取样，但客户端在 await 后的微任务里落地；
   * 窗口内到达的事件帧可能更新快照位置。同 epoch 下禁止回退，epoch 切换则整体替换。
   * 普通快照读取不确认事件；订阅恢复只使用独立的已消费游标。
   */
  private applySnapshot(snapshot: InteractiveRuntimeSnapshot, sequence: number, hostEpoch?: string, focused = false): void {
    if (hostEpoch !== undefined) this.applyHostEpoch(hostEpoch);
    const sessionId = snapshot.info.sessionId;
    // 全局游标可能来自其它会话，不能阻止当前会话的合法刷新。
    if (sequence < (this.snapshotSequences.get(sessionId) ?? -1)) return;
    for (const read of this.sessionListReads) read.snapshotWrites.add(sessionId);
    this.snapshots.set(sessionId, snapshot);
    this.snapshotSequences.set(sessionId, sequence);
    if (focused || this.focusedSessionId === undefined || this.focusedSessionId === sessionId) {
      this.snapshot = snapshot;
    }
    this.sequence = Math.max(this.sequence, sequence);
  }

  private applyHostEpoch(hostEpoch: string): void {
    if (hostEpoch === this.hostEpoch) return;
    this.hostEpoch = hostEpoch;
    this.sequence = 0;
    this.consumedSequence = 0;
    // 保留消费代次直到新 gap/回放完成，避免新 hello 后失败的重试跳过跨代 resync。
    this.snapshots.clear();
    this.snapshotSequences.clear();
    this.runtimeSessions = [];
    this.snapshot = undefined;
    this.pendingUpdates.length = 0;
  }

  private acknowledgeEvents(sequence: number, hostEpoch: string): void {
    if (hostEpoch !== this.consumedHostEpoch) this.consumedSequence = 0;
    this.consumedHostEpoch = hostEpoch;
    this.consumedSequence = Math.max(this.consumedSequence, sequence);
  }

  private applySessionSummaries(sessions: readonly RuntimeHostSessionSummary[] | undefined, sequence: number): void {
    if (sessions === undefined) return;
    const previousSessions = this.runtimeSessions;
    const liveSessionIds = new Set(sessions.map((session) => session.sessionId));
    for (const read of this.sessionListReads) {
      for (const session of sessions) read.summaryWrites.add(session.sessionId);
    }
    // 比响应更新的会话不能被旧列表删掉，也不能让列表内的旧快照覆盖新事件。
    this.runtimeSessions = [
      ...sessions.map((session) => ({ ...session })),
      ...this.runtimeSessions.filter((session) => !liveSessionIds.has(session.sessionId)
        && (this.snapshotSequences.get(session.sessionId) ?? -1) > sequence)
    ];
    const retainedSessionIds = new Set(this.runtimeSessions.map((session) => session.sessionId));
    for (const session of previousSessions) {
      if (!retainedSessionIds.has(session.sessionId)) this.noteSessionListRemoval(session.sessionId);
    }
    for (const sessionId of this.snapshots.keys()) {
      if (!liveSessionIds.has(sessionId) && (this.snapshotSequences.get(sessionId) ?? -1) <= sequence) {
        this.noteSessionListRemoval(sessionId);
        this.snapshots.delete(sessionId);
        this.snapshotSequences.delete(sessionId);
      }
    }
    for (const session of sessions) this.applySnapshot(session.snapshot, sequence);
    this.refreshFocusedSessionSnapshot();
  }

  private noteSessionListRemoval(sessionId: string): void {
    for (const read of this.sessionListReads) {
      read.snapshotWrites.add(sessionId);
      read.summaryWrites.add(sessionId);
      read.removals.add(sessionId);
    }
  }

  private applyCursorlessSessionSummaries(sessions: readonly RuntimeHostSessionSummary[], read: SessionListRead): void {
    const currentSummaries = new Map(this.runtimeSessions.map((session) => [session.sessionId, session]));
    const nextSummaries = new Map<string, RuntimeHostSessionSummary>();
    const listedIds = new Set(sessions.map((session) => session.sessionId));
    for (const session of sessions) {
      const sessionId = session.sessionId;
      if (read.removals.has(sessionId)) continue;
      // Snapshot and registry metadata already have separate owners in runtimeSnapshots().
      // Protect a whole owner, never merge snapshot fields or invent a Host sample sequence.
      const summary = read.summaryWrites.has(sessionId) ? currentSummaries.get(sessionId) : { ...session };
      if (summary !== undefined) nextSummaries.set(sessionId, summary);
      if (!read.snapshotWrites.has(sessionId)) this.snapshots.set(sessionId, session.snapshot);
    }
    for (const session of this.runtimeSessions) {
      if (!nextSummaries.has(session.sessionId)
        && (read.snapshotWrites.has(session.sessionId) || read.summaryWrites.has(session.sessionId))) {
        nextSummaries.set(session.sessionId, session);
      }
    }
    for (const sessionId of this.snapshots.keys()) {
      if (!listedIds.has(sessionId) && !read.snapshotWrites.has(sessionId) && !read.summaryWrites.has(sessionId)) {
        this.snapshots.delete(sessionId);
        this.snapshotSequences.delete(sessionId);
      }
    }
    // List commits do not mark other in-flight lists: an earlier list must not suppress a later one.
    // Hot sessions retain observed updates while untouched sessions still populate/prune on every reply.
    this.runtimeSessions = [...nextSummaries.values()];
    this.refreshFocusedSessionSnapshot();
  }

  private refreshFocusedSessionSnapshot(): void {
    const primary = this.runtimeSessions.find((session) => session.primary);
    if ((this.focusedSessionId === undefined || !this.snapshots.has(this.focusedSessionId)) && primary !== undefined) {
      this.focusedSessionId = primary.sessionId;
    }
    const focused = this.focusedSessionId === undefined ? undefined : this.snapshots.get(this.focusedSessionId);
    if (focused !== undefined) this.snapshot = focused;
  }

  private createCompletion(runId: string): Promise<AgentRunOutcome> {
    if (this.connectionRecoveryError) throw this.connectionRecoveryError;
    return new Promise<AgentRunOutcome>((resolve, reject) => this.completions.set(runId, { resolve, reject }));
  }

  private rejectCompletion(runId: string, error: unknown): void {
    const pending = this.completions.get(runId);
    if (!pending) return;
    this.completions.delete(runId);
    pending.reject(asError(error));
  }

  private activeRunId(sessionId = this.focusedSessionId): string | undefined {
    const state = (sessionId === undefined ? this.snapshot : this.snapshots.get(sessionId))?.state;
    return state?.kind === "runs" ? state.activeRun.runId : undefined;
  }

  private assertQueueable(input: string, attachments: AgentAttachment[]): void {
    if (!this.activeRunId()) throw new Error("There is no active run to receive a queued message.");
    if (!input.trim() && !attachments.length) throw new Error("Queued message cannot be empty.");
  }

  private reportError(error: unknown): void {
    this.lastError = asError(error);
  }

  private currentRevision(sessionId = this.focusedSessionId): number | undefined {
    return (sessionId === undefined ? this.snapshot : this.snapshots.get(sessionId))?.revision;
  }

  private primarySessionId(): string | undefined {
    return this.runtimeSessions.find((session) => session.primary)?.sessionId
      ?? (this.runtimeSessions.length === 0 ? this.snapshot?.info.sessionId : undefined);
  }

  private rejectPendingRequests(error: Error): void {
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
  }

  private rejectCompletions(error: Error): void {
    for (const completion of this.completions.values()) completion.reject(error);
    this.completions.clear();
  }

  private send(socket: net.Socket, frame: HostFrame): void {
    if (this.socket !== socket || this.socketWriter === undefined) return;
    this.socketWriter.send(frame);
  }
}
