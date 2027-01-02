import { hasNativeMediaContent } from "../../attachments/input.js";
import type { MaskRecord, MaskingOverview } from "../../privacy/record.js";
import type { ForkedSession } from "../../session/fork.js";
import type { RunCommandOptions, RunCommandResult } from "../oneShot.js";
import { randomUUID } from "node:crypto";
import { commandWritesSession } from "./operations.js";
import type { planStatus } from "../../extensions/plan.js";
import net from "node:net";
import type { AgentAttachment, AgentSessionInfo, ResumedAgentSession } from "../../agent/AgentSession.js";
import type { AgentCapabilitySelection } from "../../agent/capabilitySelection.js";
import type { AgentTurnCancellationReason } from "../../agent/types.js";
import type { AgentRunOutcome, InteractiveRuntimeHandle, QueuedAgentMessage, QueuedRunOptions, RuntimeRequestIds, SubmittedAgentRun } from "../InteractiveAgentRuntime.js";
import type { ContextStatus } from "../../agent/context/types.js";
import type { MemorySleepPreview } from "../../agent/context/memoryTypes.js";
import { runtimeIsBusy, type AgentRuntimeUpdate, type InteractiveRuntimeSnapshot, type RuntimeOperation } from "../agentEvents.js";
import { isOlderVersion } from "../../utils/installation.js";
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
import type { ProjectWork } from "../projectWork.js";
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
  runtimeHostLaunchVersion,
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
  RuntimeHostSpawnOptions,
  RuntimeIsolation
} from "./types.js";
import type { WorktreeMergeResult, WorktreeRecord, WorktreeStatusView } from "./worktree.js";
import { operationLane } from "./operations.js";
import { RuntimeHostFrameDecoder } from "./framing.js";
import { BoundedHostSocketWriter } from "./socket-writer.js";

interface RuntimeHostClientOptions extends HostClientOptions {
  registration: HostRegistration;
  environmentTakeover?: boolean;
}

interface PendingRequest<T> {
  resolve(value: T): void;
  reject(error: Error): void;
  timeout?: ReturnType<typeof setTimeout>;
}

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

/** 旧版本的 Host 有活在跑时，隔多久再看一次能不能换。 */
const ownerUpgradeRetryMs = 30_000;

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
  private readonly pendingUpdates: AgentRuntimeUpdate[] = [];
  private readonly snapshots = new Map<string, InteractiveRuntimeSnapshot>();
  private readonly snapshotSequences = new Map<string, number>();
  /** 上一个 Host 里的会话，等新 Host 报出它加载了哪些。 */
  private readonly previousSnapshots = new Map<string, InteractiveRuntimeSnapshot>();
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
  private upgradeTimer: ReturnType<typeof setInterval> | undefined;
  private upgradeSettled = false;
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

  /** 多次启动 Host 都失败、已经停止重连的原因。 */
  get connectionFailure(): Error | undefined {
    return this.connectionRecoveryError;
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

  /** 排队、改队列和审批都不带修订号：运行中的每个事件都会改变它，流式输出时会随机失败。目标由运行、消息和请求编号限定。 */
  async queueRunMessageForSession(
    sessionId: string | undefined,
    input: string,
    delivery: "steer" | "queue",
    attachments: AgentAttachment[] = [],
    requestIds?: RuntimeRequestIds,
    expectedRunId?: string,
    options?: QueuedRunOptions
  ): Promise<HostOperationResult<QueuedAgentMessage>> {
    const ids = normalizeRequestIds(requestIds);
    return await this.request("run.queue", {
      input,
      delivery,
      attachments,
      expectedRunId,
      ...options,
      messageId: ids.messageId,
      sessionId,
      writeIntent: true
    });
  }

  async mutateQueuedRunMessageForSession(
    sessionId: string,
    action: "update" | "remove" | "move" | "steer" | "send-all",
    payload: { messageId?: string; input?: string; targetMessageId?: string; placeAfter?: boolean } = {}
  ): Promise<void> {
    await this.request("run.queue.mutate", {
      sessionId,
      action,
      messageId: payload.messageId,
      input: payload.input,
      targetMessageId: payload.targetMessageId,
      placeAfter: payload.placeAfter,
      writeIntent: true
    });
  }

  async cancelRunRequest(
    runId: string,
    reason: AgentTurnCancellationReason,
    sessionId?: string
  ): Promise<HostOperationResult<{ runId: string }>> {
    return await this.request("run.cancel", { runId, reason, sessionId });
  }

  /** 暂停由这个客户端启动的任务和目标。`exiting` 为真时，后台随后不再接收它的新任务。 */
  async pauseOwnedRuns(exiting: boolean): Promise<Array<{ sessionId: string; runId: string }>> {
    if (!this.capabilities.includes("runtime.client-owned-control")) {
      throw new Error("Runtime Host cannot safely pause only this client's runs.");
    }
    return await this.request("client.pause-owned-runs", { exiting });
  }

  async answerPermissionRequest(requestId: string, result: PermissionResult, sessionId?: string): Promise<HostOperationResult<{ requestId: string }>> {
    return await this.request("run.permission", { requestId, result, sessionId, writeIntent: true });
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

  /** sourceSessionId：在哪条对话里要求建的；个人助手工作区里据此记下例行任务的来源。 */
  async automationCreate(input: AutomationCreateInput & { sourceSessionId?: string }): Promise<HostOperationResult<unknown>> {
    return await this.request("automation.create", input);
  }

  async automationUpdate(automationId: string, input: Omit<AutomationCreateInput, "automationId">): Promise<HostOperationResult<unknown>> {
    return await this.request("automation.update", { ...input, automationId });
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

  /** 个人助手主对话派出一次后台运行；sessionId 是派出它的主对话。 */
  async personalRunStart(title: string, task: string, sessionId: string): Promise<HostOperationResult<unknown>> {
    return await this.request("personal.run.start", { title, task, sessionId });
  }

  /** 给一条消息加或删表情；by 为 assistant 时是 Biny 自己加的（只能删自己加的）。 */
  async messageReact(sessionId: string, messageId: string | undefined, emoji: string, options: { by?: "user" | "assistant"; remove?: boolean } = {}): Promise<HostOperationResult<unknown>> {
    return await this.request("message.react", { sessionId, messageId, emoji, by: options.by, remove: options.remove });
  }

  async personalRunList(): Promise<HostOperationResult<unknown>> {
    return await this.request("personal.run.list", {});
  }

  async personalRunMessage(runId: string, message: string): Promise<HostOperationResult<unknown>> {
    return await this.request("personal.run.message", { runId, message });
  }

  async personalRunStop(runId: string): Promise<HostOperationResult<unknown>> {
    return await this.request("personal.run.stop", { runId });
  }

  /** 项目里的事：补充要求（做完、失败、中断的会接着做）、停下、收下、合并回项目、处理 PR 上等你定的。 */
  async projectWorkMessage(workId: string, message: string, attachments: AgentAttachment[] = []): Promise<HostOperationResult<unknown>> {
    return await this.request("project.work.message", { workId, message, attachments });
  }

  async projectWorkAction(action: "stop" | "accept" | "merge" | "handle", workId: string): Promise<HostOperationResult<unknown>> {
    return await this.request(`project.work.${action}`, { workId });
  }

  /** 个人助手转来的活：由项目的 Host 放进自己的项目对话，不占用会话的写入权。 */
  async projectHandoff(input: { messageId: string; projectName: string; message: string }): Promise<HostOperationResult<{ sessionId: string }>> {
    if (!this.capabilities.includes("project.handoff")) throw new Error("Not handed over: this project is still running an older version of Biny. Quit and reopen Biny, then try again. Nothing was sent to the project.");
    return await this.request("project.handoff", input);
  }

  async projectWorkList(): Promise<ProjectWork[]> {
    return await this.request("project.work.list", {}) as ProjectWork[];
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

  async steer(input: string, attachments: AgentAttachment[] = [], requestIds?: RuntimeRequestIds): Promise<QueuedAgentMessage> {
    this.assertQueueable(input, attachments);
    const ids = normalizeRequestIds(requestIds);
    return await this.request<QueuedAgentMessage>("queue", {
      input,
      attachments,
      delivery: "steer",
      messageId: ids.messageId,
      sessionId: this.focusedSessionId,
      writeIntent: true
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
      writeIntent: true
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
    void this.request("permission", { requestId, result, sessionId: this.focusedSessionId, writeIntent: true }).catch((error) => this.reportError(error));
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
        read = { socket, hostEpoch: this.hostEpoch, ordinal: ++this.sessionListOrdinal,
          snapshotWrites: new Set(), summaryWrites: new Set(), removals: new Set() };
        this.sessionListReads.add(read);
      });
      if (read !== undefined && !this.closed && !read.socket.destroyed && this.socket === read.socket
        && this.hostEpoch === read.hostEpoch && read.ordinal > this.committedSessionListOrdinal) {
        this.applyCursorlessSessionSummaries(sessions, read);
        this.committedSessionListOrdinal = read.ordinal;
      }
      return this.runtimeSnapshots();
    } finally {
      if (read !== undefined) this.sessionListReads.delete(read);
    }
  }

  runtimeSnapshots(): RuntimeHostSessionSummary[] {
    const sessions = this.runtimeSessions.map((session) => ({ ...session, snapshot: this.snapshots.get(session.sessionId) ?? session.snapshot }));
    const known = new Set(sessions.map((session) => session.sessionId));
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

  async ensureSession(options: { sessionId?: string; isolation?: RuntimeIsolation; writeIntent?: boolean; focus?: boolean; runOptions?: RunCommandOptions; processLifetime?: "runtime" | "execution-environment" } = {}): Promise<{ sessionId: string; snapshot: InteractiveRuntimeSnapshot }> {
    const result = await this.request<{
      sessionId: string;
      snapshot: InteractiveRuntimeSnapshot;
      sequence: number;
      sessions: RuntimeHostSessionSummary[];
    }>("session.ensure", { sessionId: options.sessionId, isolation: options.isolation, writeIntent: options.writeIntent, runOptions: options.runOptions, processLifetime: options.processLifetime });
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
      let primary = this.runtimeSessions.find((session) => session.primary);
      if (!primary) {
        // 关掉的是默认会话，Host 已经换上新的，取回来再切过去。
        await this.listRuntimeSessions();
        primary = this.runtimeSessions.find((session) => session.primary);
      }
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

  subscribeAllRuntimeEvents(listener: (update: AgentRuntimeUpdate) => void): () => void {
    this.allListeners.add(listener);
    return () => this.allListeners.delete(listener);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.connectionState = { kind: "closed" };
    if (this.upgradeTimer) clearInterval(this.upgradeTimer);
    this.upgradeTimer = undefined;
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

  async restartRuntime(sessionId?: string): Promise<InteractiveRuntimeSnapshot> {
    const targetSessionId = sessionId ?? this.primarySessionId();
    const result = await this.requestWithRuntimeRevision<{ snapshot: InteractiveRuntimeSnapshot; sequence: number }>("runtime.restart", { sessionId }, targetSessionId);
    this.focusedSessionId = result.snapshot.info.sessionId;
    this.applySnapshot(result.snapshot, result.sequence, undefined, true);
    return result.snapshot;
  }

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

  async startDraft(isolation: RuntimeIsolation = "shared"): Promise<AgentSessionInfo> {
    if (isolation === "worktree") return (await this.ensureSession({ isolation })).snapshot.info;
    const primarySessionId = this.primarySessionId();
    const info = await this.requestWithRuntimeRevision<AgentSessionInfo>("runtime.start-draft", { sessionId: primarySessionId }, primarySessionId);
    this.focusedSessionId = info.sessionId;
    await this.refreshRuntimeSnapshot(info.sessionId);
    return info;
  }

  /**
   * 升级后旧版本的 Host 可能还在跑：空闲就换成当前版本，有活在跑就先连着用，之后空下来再换。
   * 换过一次仍是旧版本（例如登录项指着另一份旧安装）就不再换，免得来回重启。
   */
  async keepOwnerCurrent(spawnOptions = this.options.spawnOptions): Promise<void> {
    if (this.upgradeSettled || !spawnOptions || !this.ownerIsOlder(spawnOptions)) return;
    // 只连接、不启动的客户端（桌面端预热）到真正要用时才带上启动参数。
    this.options.spawnOptions = spawnOptions;
    if (await this.replaceOutdatedOwner()) return;
    this.upgradeTimer ??= setInterval(() => {
      void this.replaceOutdatedOwner().then(
        (settled) => { if (settled) this.stopUpgradeTimer(); },
        (error: unknown) => { this.reportError(error); this.scheduleReconnect(); }
      );
    }, ownerUpgradeRetryMs);
    this.upgradeTimer.unref?.();
  }

  private stopUpgradeTimer(): void {
    if (this.upgradeTimer) clearInterval(this.upgradeTimer);
    this.upgradeTimer = undefined;
  }

  /** 和将要启动的那份程序比，而不是和自己比：命令行可能要借已装的桌面版启动 Host。 */
  private ownerIsOlder(spawnOptions: RuntimeHostSpawnOptions): boolean {
    return isOlderVersion(this.options.registration.appVersion, runtimeHostLaunchVersion(spawnOptions));
  }

  /** 返回 true 表示不用再试。 */
  private async replaceOutdatedOwner(): Promise<boolean> {
    if (this.closed || this.retired || !this.options.spawnOptions || !this.ownerIsOlder(this.options.spawnOptions)) return true;
    const epoch = this.hostEpoch;
    try {
      if (this.lifecycle !== "ready" || this.reconnectInProgress || this.pending.size || await this.ownerHasWork()) return false;
      await this.restartOwner();
      this.upgradeSettled = true;
      return true;
    } catch (error) {
      // 旧 Host 没停下来时仍然可用；已经停了而新的没起来，照常走重连。
      if (this.hostEpoch === epoch && this.socket && !this.socket.destroyed) return false;
      throw error;
    }
  }

  private async ownerHasWork(): Promise<boolean> {
    if (this.capabilities.includes("host.busy")) {
      return (await this.request<{ busy: boolean }>("host.busy", {}, this.handshakeTimeoutMs)).busy;
    }
    // 更早的 Host 不能直接回答，按看得到的会话、任务和后台进程判断。
    const { sessions } = await this.request<{ sessions: RuntimeHostSessionSummary[] }>("snapshot", {}, this.handshakeTimeoutMs);
    if (sessions.some(({ snapshot }) => runtimeIsBusy(snapshot) || Boolean(snapshot.queuedMessages?.length))) return true;
    for (const status of ["running", "verifying"]) {
      const { tasks } = await this.request<{ tasks: unknown[] }>("task.list", { status, limit: 1 }, this.handshakeTimeoutMs);
      if (tasks.length) return true;
    }
    try {
      for (const { sessionId } of sessions) {
        if ((await this.processList(sessionId, { includeExited: false })).length) return true;
      }
    } catch (error) {
      // 0.1.3 还不能列出后台进程；会话和任务都空闲就可以换。
      if (!/^Unknown Runtime Host operation/u.test(asError(error).message)) throw error;
    }
    return false;
  }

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
          if (epochChanged) { this.hostCursorAvailable = result.sequence !== undefined; this.lifecycle = "initializing"; if (result.sequence !== undefined) this.sequence = result.sequence; }
          this.capabilities = result.negotiatedCapabilities ?? result.capabilities;
          this.noteConnectionEstablished();
          resolve();
        },
        reject: fail
      });
    });
    return this.readyPromise;
  }

  private noteConnectionEstablished(): void {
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
    const focusedSessionId = this.focusedSessionId;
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
      this.connectionState = { kind: "synchronized", socket };
      runtimeHostSpawnCircuitFor(this.options.registration.endpoint).recordSuccess();
      this.connectionRecoveryError = undefined;
      this.connectionRecoveryAttempt = undefined;
      // 换了 Host 之后，正在看的会话可能还没加载；不重新打开，下一句话就会发进新的默认会话。
      if (focusedSessionId !== undefined && focusedSessionId !== result.snapshot.info.sessionId
        && !result.sessions.some((session) => session.sessionId === focusedSessionId)) {
        // 还没说过话的新会话没有文件，打不开时留在 Host 的默认会话上。
        await this.focusSession(focusedSessionId).catch(() => undefined);
      }
      this.settlePreviousSessions();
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
    this.settlePreviousSessions();
    for (const [sessionId, snapshot] of this.snapshots) {
      const stopped = this.notifyUnloaded(snapshot);
      this.snapshots.set(sessionId, stopped);
      if (this.snapshot === snapshot) this.snapshot = stopped;
    }
  }

  /** 换了 Host 之后，没有重新加载的会话不会再有更新。 */
  private settlePreviousSessions(): void {
    const previous = [...this.previousSnapshots];
    this.previousSnapshots.clear();
    for (const [sessionId, snapshot] of previous) if (!this.snapshots.has(sessionId)) this.notifyUnloaded(snapshot);
  }

  /** 执行会话的进程已经结束。按空闲通知一次，界面才会放下它的运行状态。 */
  private notifyUnloaded(snapshot: InteractiveRuntimeSnapshot): InteractiveRuntimeSnapshot {
    if (snapshot.state.kind === "idle" && !snapshot.queuedMessages?.length && !snapshot.backgroundProcesses?.length) return snapshot;
    const idle: InteractiveRuntimeSnapshot = { ...snapshot, state: { kind: "idle" }, queuedMessages: undefined, backgroundProcesses: undefined };
    for (const listener of this.allListeners) listener({ snapshot: idle });
    return idle;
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
          await this.refreshRuntimeSnapshot(sessionId, assertCurrent);
          if (!currentConnection()) return;
          if (this.completions.get(runId) !== pending) continue;
          if (this.activeRunId(sessionId) === runId) continue;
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
    this.focusedSessionId ??= current.snapshot.info.sessionId;
    this.applySnapshot(current.snapshot, current.sequence, undefined, this.focusedSessionId === current.snapshot.info.sessionId);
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
      this.acknowledgeEvents(frame.sequence, frame.hostEpoch);
      const sessionIds = new Set([frame.snapshot.info.sessionId, ...(frame.sessions?.map((session) => session.sessionId) ?? [])]);
      for (const sessionId of sessionIds) {
        const snapshot = this.snapshots.get(sessionId);
        if (!snapshot) continue;
        const update: AgentRuntimeUpdate = { snapshot, resync: true };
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
    if (assertCurrent) {
      if (!this.socket) throw new Error("Runtime Host is disconnected.");
      assertCurrent(this.socket);
    }
    this.applySessionSummaries(current.sessions, current.sequence);
    this.applySnapshot(current.snapshot, current.sequence, undefined, sessionId === undefined || sessionId === this.focusedSessionId);
  }

  private applySnapshot(snapshot: InteractiveRuntimeSnapshot, sequence: number, hostEpoch?: string, focused = false): void {
    if (hostEpoch !== undefined) this.applyHostEpoch(hostEpoch);
    const sessionId = snapshot.info.sessionId;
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
    for (const [sessionId, snapshot] of this.snapshots) this.previousSnapshots.set(sessionId, snapshot);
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
