import { isDeepStrictEqual } from "node:util";
import { clearMaskRecords, maskingDetail, maskingOverview } from "../../privacy/record.js";
import { forkSession } from "../../session/fork.js";
import { filterPickerModelChoices } from "../../llm/ModelManager.js";
import { validateRunOptions, type RunCommandOptions } from "../oneShot.js";
import { randomUUID } from "node:crypto";
import path from "node:path";
import type { AgentSessionInfo } from "../../agent/AgentSession.js";
import type { AgentTurnCancellationReason } from "../../agent/types.js";
import { planStatus } from "../../extensions/plan.js";
import { chatPersonalizationOverridePatchSchema, memoryPolicySchema, } from "../../personalization/index.js";
import { readSessionCatalogRecord, writeSessionCatalogRecord } from "../../session/catalog.js";
import { ConversationMarkdownMirror } from "../../session/markdownArchive.js";
import { listSessionFiles, sessionIdFromFile } from "../../session/store.js";
import type { AgentAttachment } from "../../agent/AgentSession.js";
import type { BrowserAutomationEndpoint } from "../../tools/browser.js";
import { runtimeIsBusy, type InteractiveRuntimeSnapshot } from "../agentEvents.js";
import { AutomationTargetBusyError } from "../AutomationScheduler.js";
import type { CapabilityRegistrationInput, CapabilityStore } from "../CapabilityStore.js";
import type { CommandRuntime } from "../CommandRuntime.js";
import { cancelRuntimeGraph, executeRuntimeCommand, runtimeCommandOperation } from "../commands.js";
import type { InteractiveRuntimeHandle, QueuedAgentMessage, QueuedRunOptions, RuntimeRequestIds } from "../InteractiveAgentRuntime.js";
import type { SessionGoalExpected } from "../SessionGoalStore.js";
import { TaskCommunication } from "../TaskCommunication.js";
import { evaluateTaskRetry } from "../TaskRetryPolicy.js";
import { isTaskRunTerminal } from "../TaskRunStore.js";
import { readTaskDefinition } from "../taskVerification.js";
import { isNotFound } from "./lifecycle.js";
import { executeRuntimeHostMemoryOperation } from "./memory-operations.js";
import { OperationCompletion, OperationDispatcher, commandWritesSession, operationLane } from "./operations.js";
import { type HostRequestFrame } from "./protocol.js";
import { SessionRuntimeRegistry, type ManagedSessionRuntime } from "./registry.js";
import { RuntimeHostResourceRegistry } from "./resources.js";
import { createRuntimeHostBusinessComposition, type RuntimeHostBusinessComposition } from "./scheduling.js";
import { redactSecrets } from "../../utils/secrets.js";
import { isPersonalWorkspace } from "../personalMain.js";
import { recordPersonalRoutineSource } from "../personalRoutines.js";
import { listPersonalRuns } from "../personalRuns.js";
import type { HostRegistration, RuntimeHostFactory, RuntimeHostFactoryOptions } from "./types.js";
import { asRecord, optionalSafeInteger, optionalString, publicError, publicErrorCode, publicErrorData, readAttachments, readAutomationCreateInput, readCapabilityOwnerType, readCapabilitySelection, readFastMode, readLocalEmbeddingModel, readModelRoute, readOptionalRunStatus, readOptionalTaskStatus, readPermissionMode, readPermissionResult, readPromptContext, readPromptInput, readRequestIds, readRuntimeIsolation, readStoredFiles, readStringArray, readSurface, readTaskRetrySafety, readThinking, requiredInteger, requiredString } from "./validation.js";
import { ensureProjectMain } from "../projectMain.js";
import type { ProjectWorkRuntime } from "../projectWork.js";
import { WorktreeDirtyError, WorktreeManager, WorktreeUnavailableError } from "./worktree.js";
import { runReflection, type ReflectionResult } from "../reflectionOperation.js";
import { approveTaskRun, recoverTaskRuns } from "../taskOperations.js";
import type { HostConnection, RuntimeHostServer } from "./server.js";

function readSessionFilter(value: unknown): ReadonlySet<string> | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((sessionId) => typeof sessionId !== "string" || !sessionId.trim())) {
    throw new Error("Runtime Host subscribe sessions must be a string array.");
  }
  return new Set(value);
}

function readBrowserAutomationEndpoint(value: unknown): BrowserAutomationEndpoint | undefined {
  if (value === undefined || value === null) return undefined;
  const record = asRecord(value);
  return {
    endpoint: requiredString(record.endpoint, "browserAutomation.endpoint"),
    token: requiredString(record.token, "browserAutomation.token"),
    projectId: optionalString(record.projectId)
  };
}
export class RuntimeHostExecution {
  private readonly creations = new Set<Promise<import("../InteractiveAgentRuntime.js").InteractiveAgentHost>>();
  private readonly cleanupFailures: unknown[] = [];

  beginDrain(): void {
    this.businessComposition.stop();
    for (const entry of this.registry.list()) {
      entry.commands.setOwnerNotificationSink?.(undefined);
      if (entry.runtime.getSnapshot().state.kind !== "idle") entry.runtime.cancelCurrentRun("host_shutdown");
    }
    this.sessionGoalOwners.clear();
  }

  async releaseConnection(clientId: string): Promise<void> {
    if (!clientId) return;
    try {
      try { this.commands.capabilities.releaseOwner(clientId); }
      finally {
        try { await this.releasePreparedSessions(clientId); }
        finally { await this.host.releaseSessionWriters(clientId); }
      }
    } catch (error) {
      this.cleanupFailures.push(error);
      throw error;
    }
  }

  private async releasePreparedSessions(clientId: string): Promise<void> {
    for (const [sessionId, prepared] of this.oneShotSessions) {
      if (prepared.clientId !== clientId || prepared.started) continue;
      await this.host.dispatcher.dispatch("run", async () => {
        if (this.oneShotSessions.get(sessionId) !== prepared || prepared.started) return;
        try { await this.registry.closeSession(sessionId); }
        finally { this.oneShotSessions.delete(sessionId); }
      }, sessionId);
    }
  }

  private async pauseOwnedRunsForExit(connection: HostConnection): Promise<Array<{ sessionId: string; runId: string }>> {
    const writerSessions = this.host.sessionWriterSessionIds(connection.clientId);
    const goalSessions = [...this.sessionGoalOwners.entries()]
      .filter(([, owner]) => owner.clientId === connection.clientId)
      .map(([sessionId]) => sessionId);
    const ownedSessionIds = [...new Set([...writerSessions, ...goalSessions])];
    const paused = await Promise.all(ownedSessionIds.map(async (sessionId) => await this.host.dispatcher.dispatch(
      "run",
      async () => {
        const goalOwner = this.sessionGoalOwners.get(sessionId);
        const writerOwned = this.host.ownsSessionWriter(connection.clientId, sessionId);
        if (!writerOwned && goalOwner?.clientId !== connection.clientId) return undefined;
        const managed = this.registry.get(sessionId);
        const goals = managed?.commands.sessionGoals ?? this.commands.sessionGoals;
        const goal = goals?.get(sessionId);
        const goalOwned = goalOwner?.goalId === goal?.goalId
          ? goalOwner?.clientId === connection.clientId
          : writerOwned;
        if (goal?.status === "active" && goalOwned) {
          goals.pause(sessionId, goal);
          if (managed) this.host.publishSnapshot(managed.runtime);
        }
        const snapshot = managed?.runtime.getSnapshot();
        if (!managed || snapshot?.state.kind !== "runs") return undefined;
        const runId = snapshot.state.activeRun.runId;
        const goalRun = managed.commands.runtimeAuthority.getRun(runId)?.continuationSource?.startsWith("goal:");
        if (goalRun ? !goalOwned : !writerOwned) return undefined;
        if (!managed.runtime.cancelRun(runId, "paused")) return undefined;
        return { sessionId, runId };
      },
      sessionId
    )));
    return paused.filter((entry): entry is { sessionId: string; runId: string } => entry !== undefined);
  }

  async close(): Promise<void> {
    this.beginDrain();
    const failures: unknown[] = [];
    await this.registry.closeAll().catch(error => { failures.push(error); });
    await Promise.allSettled([...this.creations]);
    await this.host.waitForRequests();
    this.oneShotSessions.clear();
    await this.conversationMirror.close().catch(() => undefined);
    await this.resourceRegistry.close().catch(error => { failures.push(error); });
    failures.push(...this.cleanupFailures);
    if (failures.length) throw new AggregateError(failures, "Runtime Host execution cleanup failed.");
  }

  async hasRetainingWork(retainScheduled = true): Promise<boolean> {
    if (this.resourceRegistry.hasManagedProcesses()) return true;
    for (const { runtime, commands } of this.registry.list()) {
      const processes = await commands.managedProcesses.list({ includeExited: false });
      const heartbeat = commands.heartbeat.status();
      const snapshot = runtime.getSnapshot();
      const activeWork = runtimeIsBusy(snapshot)
        || Boolean(snapshot.queuedMessages?.length)
        || commands.hasBackgroundWork()
        || Boolean(processes.length)
        || heartbeat.running
        || commands.automationStore.listPending().some((entry) => entry.status === "running")
        || (retainScheduled ? ["queued", "running", "verifying"] as const : ["running", "verifying"] as const)
          .some((status) => Boolean(commands.taskRuns.list({ status, limit: 1 }).tasks.length));
      const scheduledWork = retainScheduled && (heartbeat.enabled
        || commands.automationStore.list().some((entry) => entry.status === "active")
        || commands.graphs.listGraphs().some((entry) => entry.status === "running"));
      const activeGoals = retainScheduled && commands.sessionGoals.list({ status: "active" }).length > 0;
      if (activeWork || scheduledWork || activeGoals) {
        return true;
      }
    }
    return false;
  }

  static async recoverCapabilities(root: string): Promise<void> {
    const { RuntimeEventAuthority } = await import("../RuntimeAuthority.js");
    const { CapabilityStore } = await import("../CapabilityStore.js");
    const authority = await RuntimeEventAuthority.open(root, { reconcileSessions: false });
    try {
      const capabilities = await CapabilityStore.open(root, authority);
      try { capabilities.recoverUnsettledInvocations("host_restarted"); }
      finally { capabilities.close(); }
    } finally { authority.close(); }
  }

  async initialize(signal: AbortSignal): Promise<void> {
    await this.worktrees.reconcile();
    signal.throwIfAborted();
    await recoverTaskRuns(this.commands, this.runtime.getSnapshot().info.sessionId, async sessionId => (await this.registry.ensure(sessionId, await this.factoryOptionsForSession(sessionId))).commands, signal);
  }

  readonly registry: SessionRuntimeRegistry;
  private get runtime(): InteractiveRuntimeHandle { return this.registry.primary().runtime; }
  private get commands(): CommandRuntime { return this.registry.primary().commands; }
  constructor(private readonly host: RuntimeHostServer, runtime: InteractiveRuntimeHandle, commands: CommandRuntime, registration: HostRegistration, createRuntime: RuntimeHostFactory, options: RuntimeHostExecutionOptions = {}) {
    this.createRuntime = async (sessionId, factoryOptions) => {
      const creating = (async () => {
        const host = await createRuntime(sessionId, factoryOptions?.runOptions || sessionId === undefined ? factoryOptions
          : { ...factoryOptions, runOptions: await this.workRunOptions(sessionId) });
        if (this.host.closePromise) {
          try { await host.runtime.close(); }
          catch (error) { this.cleanupFailures.push(error); throw error; }
          throw new Error("Runtime Host is shutting down.");
        }
        this.attachHostServices(host.commands);
        return host;
      })();
      this.creations.add(creating);
      try { return await creating; }
      finally { this.creations.delete(creating); }
    };
    this.conversationMirror = new ConversationMarkdownMirror(registration.agentRoot);
    this.resourceRegistry = options.resourceRegistry ?? new RuntimeHostResourceRegistry();
    this.worktrees = new WorktreeManager(
      options.workspaceRoot ?? registration.persistenceRoot,
      registration.persistenceRoot
    );
    this.attachHostServices(commands);
    host.detachInitialRuntimeSubscription();
    this.registry = new SessionRuntimeRegistry({ runtime, commands }, {
      createRuntime: this.createRuntime,
      sessionRuntimeCacheTarget: options.sessionRuntimeCacheTarget,
      // 回合结束后仍在后台运行子代理、提取记忆或技能的会话先留着：关闭它会中断子代理，新会话也要等提取做完才能打开。
      canEvict: (entry) => !this.oneShotSessions.has(entry.sessionId)
        && !entry.commands.hasBackgroundWork()
        && !this.host.hasSessionWriter(entry.sessionId)
        && !this.host.dispatcher.hasPendingSession(entry.sessionId)
        && !entry.commands.managedProcesses.hasRetainingWork(),
      onUpdate: (update, managed) => this.host.handleRuntimeUpdate(update, managed)
    });
    this.businessComposition = createRuntimeHostBusinessComposition({
      onActivity: () => { this.host.activityRevision += 1; this.host.idleSince = undefined; },
      onGraphChange: () => this.host.publishSnapshot(),
      getRuntime: () => this.runtime,
      getCommands: () => this.commands,
      createFreshRuntime: async (sessionId) => {
          if (sessionId !== undefined) {
            const existing = this.registry.get(sessionId);
            if (existing) {
              if (runtimeIsBusy(existing.runtime.getSnapshot())) throw new AutomationTargetBusyError(sessionId);
              return existing.runtime;
            }
            return (await this.registry.ensure(sessionId, await this.factoryOptionsForSession(sessionId))).runtime;
          }
          return (await this.registry.createFresh({ isolation: "shared", resourceRegistry: this.resourceRegistry })).runtime;
        },
      projectWork: {
        createRuntime: async (isolated, model) => await this.createWorkRuntime(isolated, model),
        models: () => filterPickerModelChoices(this.commands.agent.listModels()),
        resolveRuntime: async (sessionId) => {
          const { runtime } = this.registry.get(sessionId) ?? await this.registry.ensure(sessionId, await this.factoryOptionsForSession(sessionId));
          return { runtime, branch: (await this.worktrees.get(sessionId))?.branch };
        },
        merge: async (sessionId) => {
          // 首个会话的工作树不能在 Host 里拆掉，合并后留着。
          const deleteAfter = !this.registry.get(sessionId)?.primary;
          if (deleteAfter) await this.closeIdleSession(sessionId);
          await this.worktrees.merge(sessionId, { deleteAfter });
        },
        release: async (sessionId) => {
          if (this.registry.get(sessionId)?.primary) return false;
          const [status] = await this.worktrees.status(sessionId);
          if (!status || status.dirty || !status.mergedIntoBase || status.problem) return false;
          await this.closeIdleSession(sessionId);
          await this.worktrees.remove(sessionId, true);
          return true;
        },
        skipQuestion: (sessionId, runId, toolCallId) => {
          this.registry.get(sessionId)?.commands.userInput?.answer(sessionId, runId, toolCallId, { status: "skipped" });
        }
      },
      resolveSessionRuntime: async (sessionId) => {
          const existing = this.registry.get(sessionId);
          if (existing) return existing.runtime;
          return (await this.registry.ensure(sessionId, await this.factoryOptionsForSession(sessionId))).runtime;
        },
      resolveSessionCommands: async (sessionId) => {
          const existing = this.registry.get(sessionId);
          if (existing) return existing.commands;
          return (await this.registry.ensure(sessionId, await this.factoryOptionsForSession(sessionId))).commands;
        },
      listResidentSessions: () => this.registry.list(),
      sessionExists: async (sessionId) => this.registry.get(sessionId) !== undefined
        || (await listSessionFiles(this.host.registration.persistenceRoot)).includes(`${sessionId}.jsonl`),
      canStartAutomationRun: () => !this.host.admission.isDraining(),
      canStartGoalRun: () => !this.host.admission.isDraining() && this.primaryGoalSchedulingReady,
      admitGoal: async (sessionId, execute) => await this.host.dispatcher.dispatch("run", async () => {
        this.host.assertEventSequenceAvailable();
        this.host.admission.assertAdmission();
        return await execute();
      }, sessionId)
    });

  }

  private attachHostServices(commands: CommandRuntime): void {
    this.host.attachOwnerNotificationSink(commands);
    commands.setProjectWork?.(() => this.businessComposition.projectWork);
  }

  /** 新建一条做事的会话；项目用不了工作树（不是 Git 仓库、还没有提交）时在项目目录里做。 */
  private async createWorkRuntime(isolated: boolean, model?: string): Promise<ProjectWorkRuntime> {
    const runOptions = this.knownModel(model);
    if (isolated) {
      const sessionId = randomUUID();
      let options: RuntimeHostFactoryOptions | undefined;
      try {
        options = await this.prepareWorktreeSession(sessionId, undefined, true);
      } catch (error) {
        if (!(error instanceof WorktreeUnavailableError)) throw error;
      }
      if (options) {
        const { runtime } = await this.registry.createFresh({ ...options, runOptions, resourceRegistry: this.resourceRegistry });
        return { runtime, branch: (await this.worktrees.get(sessionId))?.branch };
      }
    }
    return { runtime: (await this.registry.createFresh({ isolation: "shared", runOptions, resourceRegistry: this.resourceRegistry })).runtime };
  }

  /** 做事的会话再载入时（重启、从卡片打开）接着用派出时定的模型，不改你平时选的那个。 */
  private async workRunOptions(sessionId: string): Promise<RunCommandOptions | undefined> {
    const catalog = await readSessionCatalogRecord(this.host.registration.persistenceRoot, sessionId).catch(() => undefined);
    return catalog?.background?.kind === "work" ? this.knownModel(await this.businessComposition.projectWork.modelOf(sessionId)) : undefined;
  }

  /** 模型后来被删掉的，改用当前选的。 */
  private knownModel(model: string | undefined): RunCommandOptions | undefined {
    return model && this.commands.agent.listModels().some(({ alias }) => alias === model) ? { model } : undefined;
  }

  private async closeIdleSession(sessionId: string): Promise<void> {
    const managed = this.registry.get(sessionId);
    if (!managed) return;
    if (runtimeIsBusy(managed.runtime.getSnapshot())) throw new Error(`Session ${sessionId} is still busy.`);
    await this.registry.closeSession(sessionId);
    this.host.forgetClosedSessionWriter(sessionId);
  }

  private readonly oneShotSessions = new Map<string, { options: RunCommandOptions; started: boolean; clientId: string }>();

  private readonly sessionGoalOwners = new Map<string, { clientId: string; goalId: string }>();

  private primaryGoalSchedulingReady = true;

  private readonly diaryDispatcher = new OperationDispatcher();

  readonly businessComposition: RuntimeHostBusinessComposition;

  readonly conversationMirror: ConversationMarkdownMirror;

  private readonly worktrees: WorktreeManager;

  private readonly resourceRegistry: RuntimeHostResourceRegistry;

  private readonly createRuntime: RuntimeHostFactory;

  private readonly runtimeRestartPromises = new Map<string, Promise<{ snapshot: InteractiveRuntimeSnapshot; sequence: number }>>();

  async execute(connection: HostConnection, frame: HostRequestFrame): Promise<unknown> {
    if (this.host.closePromise) throw new Error("Runtime Host is shutting down.");
    const payload = asRecord(frame.payload);
    const admissionOperation = frame.operation === "command"
      ? runtimeCommandOperation(requiredString(payload.input, "input")) ?? frame.operation
      : frame.operation;
    this.host.assertRequestAdmission(connection, admissionOperation);
    const graphEventOptions = frame.operation === "graph.events" ? readGraphEventPageOptions(payload) : undefined;
    if (frame.operation === "session.goal.get") {
      const sessionId = optionalString(payload.sessionId) ?? this.registry.primary().sessionId;
      const store = this.registry.get(sessionId)?.commands.sessionGoals ?? this.commands.sessionGoals;
      return store.get(sessionId);
    }
    if (frame.operation === "session.fork") {
      this.host.assertRequestAdmission(connection, frame.operation);
      return await forkSession(this.host.registration.persistenceRoot, optionalString(payload.session), { upToEvent: optionalSafeInteger(payload.upToEvent) });
    }
    if (frame.operation === "session.list") return this.host.sessionSummaries();
    if (frame.operation === "client.pause-owned-runs") return await this.pauseOwnedRunsForExit(connection);
    if (frame.operation.startsWith("owner-notification.")) {
      return await this.host.executeOwnerNotificationRequest(connection, frame.operation, payload);
    }
    if (frame.operation === "session.ensure") {
      const runOptions = payload.runOptions as RunCommandOptions | undefined;
      if (runOptions !== undefined) validateRunOptions(runOptions);
      if (payload.processLifetime !== undefined && payload.processLifetime !== "runtime" && payload.processLifetime !== "execution-environment") throw new Error("Invalid process lifetime.");
      const requestedSessionId = optionalString(payload.sessionId);
      const requestedIsolation = readRuntimeIsolation(payload.isolation);
      const writeIntent = payload.writeIntent === true;
      const sessionId = requestedSessionId ?? (requestedIsolation === "worktree" ? randomUUID() : undefined);
      if (writeIntent && sessionId !== undefined) this.host.assertSessionWriterAvailable(connection, sessionId);
      if (sessionId !== undefined) await this.runtimeRestartPromises.get(sessionId);
      const resident = sessionId === undefined ? undefined : this.registry.get(sessionId);
      if (resident && runOptions) throw new Error("Run overrides require a new session.");
      if (resident && requestedIsolation === undefined) {
        this.registry.touch(resident.sessionId);
        if (writeIntent) await this.host.claimSessionWriter(connection, resident.sessionId);
        return {
          sessionId: resident.sessionId,
          snapshot: resident.runtime.getSnapshot(),
          sessions: this.host.sessionSummaries(),
          sequence: this.host.sequence
        };
      }
      const catalog = sessionId === undefined
        ? undefined
        : await readSessionCatalogRecord(this.host.registration.persistenceRoot, sessionId);
      let sessionFileExists = false;
      if (sessionId !== undefined) {
        try {
          sessionFileExists = (await listSessionFiles(this.host.registration.persistenceRoot)).includes(`${sessionId}.jsonl`);
        } catch (error) {
          if (!isNotFound(error)) throw error;
        }
      }
      if (runOptions && sessionFileExists) throw new Error("Run overrides require a new session.");
      const worktree = sessionId === undefined ? undefined : await this.worktrees.get(sessionId);
      const configuredIsolation = worktree === undefined ? catalog?.isolation ?? "shared" : "worktree";
      if (requestedIsolation !== undefined && requestedIsolation !== configuredIsolation
        && (catalog !== undefined || worktree !== undefined || sessionFileExists || (sessionId !== undefined && this.registry.get(sessionId) !== undefined))) {
        throw new Error(`Session ${sessionId} is already configured for ${configuredIsolation} isolation.`);
      }
      const isolation = requestedIsolation ?? configuredIsolation;
      const existing = sessionId === undefined ? undefined : this.registry.get(sessionId);
      if (existing !== undefined && !this.runtimeMatchesIsolation(existing.runtime, isolation, worktree)) {
        throw new Error(`Session ${sessionId} is already attached to a different checkout; isolation is immutable while it is active.`);
      }
      const factoryOptions = isolation === "worktree"
        ? await this.prepareWorktreeSession(sessionId!, catalog, !sessionFileExists)
        : requestedSessionId === undefined
          ? undefined
          : { sessionId: requestedSessionId, fresh: !sessionFileExists, isolation: "shared" as const };
      const managed = requestedSessionId === undefined
        ? await this.registry.createFresh({ sessionId, ...factoryOptions, isolation, runOptions, processLifetime: payload.processLifetime, resourceRegistry: this.resourceRegistry })
        : await this.registry.ensure(requestedSessionId, { ...factoryOptions, runOptions, processLifetime: payload.processLifetime, resourceRegistry: this.resourceRegistry });
      if (runOptions) {
        if (connection.socket.destroyed) {
          await this.registry.closeSession(managed.sessionId);
          throw new Error("One-shot caller disconnected before preparation completed.");
        }
        this.oneShotSessions.set(managed.sessionId, { options: structuredClone(runOptions), started: false, clientId: connection.clientId });
      }
      if (writeIntent) {
        this.host.assertSessionWriterAvailable(connection, managed.sessionId);
        if (sessionFileExists) {
          await this.host.claimSessionWriter(connection, managed.sessionId);
        } else {
          this.host.registerSessionWriter(connection, managed.sessionId);
        }
      }
      return {
        sessionId: managed.sessionId,
        snapshot: managed.runtime.getSnapshot(),
        sessions: this.host.sessionSummaries(),
        sequence: this.host.sequence
      };
    }
    if (frame.operation === "session.close") {
      const sessionId = requiredString(payload.sessionId, "sessionId");
      if ((await this.worktrees.get(sessionId))?.taskRunId) throw new Error("Task worktrees must be managed through their task, not closed as interactive sessions.");
      this.host.assertSessionWriterAvailable(connection, sessionId);
      await this.registry.closeSession(sessionId);
      this.oneShotSessions.delete(sessionId);
      this.host.forgetClosedSessionWriter(sessionId);
      try {
        await this.worktrees.remove(sessionId, true);
      } catch (error) {
        if (!(error instanceof WorktreeDirtyError)) throw error;
        return { worktreeKept: true, reason: error.message };
      }
      return undefined;
    }
    if (frame.operation === "worktree.list") return await this.worktrees.list();
    if (frame.operation === "worktree.status") return await this.worktrees.status(optionalString(payload.sessionId));
    if (frame.operation === "worktree.merge") {
      const sessionId = requiredString(payload.sessionId, "sessionId");
      const record = await this.assertTaskWorktreeIdle(sessionId);
      if (record?.taskRunId) {
        for (const parent of this.registry.list().filter(entry => entry.commands.workspaceRoot === (record.sourceRoot ?? this.worktrees.repoRoot))) {
          this.host.assertSessionWriterAvailable(connection, parent.sessionId);
          if (parent.runtime.getSnapshot().state.kind !== "idle") throw new Error("Cannot merge into a busy parent workspace.");
        }
      }
      const managed = record?.taskRunId ? undefined
        : this.registry.get(sessionId) ?? await this.registry.ensure(sessionId, await this.worktrees.runtimeFactoryOptions(sessionId));
      if (managed && managed.runtime.getSnapshot().state.kind !== "idle") throw new Error(`Cannot merge a busy session runtime: ${sessionId}.`);
      const strategy = payload.strategy === undefined ? undefined : payload.strategy === "squash" ? "squash" : payload.strategy === "merge" ? "merge" : undefined;
      if (payload.strategy !== undefined && strategy === undefined) throw new Error("Worktree merge strategy must be merge or squash.");
      const deleteAfter = payload.deleteAfter === true;
      if (deleteAfter && managed?.primary) throw new Error("The primary Runtime Host session cannot remove its worktree runtime.");
      if (deleteAfter && managed && !managed.primary) {
        this.host.assertSessionWriterAvailable(connection, sessionId);
        await this.registry.closeSession(sessionId);
        this.host.forgetClosedSessionWriter(sessionId);
      }
      return await this.worktrees.merge(sessionId, { strategy, deleteAfter });
    }
    if (frame.operation === "worktree.remove") {
      const sessionId = requiredString(payload.sessionId, "sessionId");
      await this.assertTaskWorktreeIdle(sessionId);
      this.host.assertSessionWriterAvailable(connection, sessionId);
      const managed = this.registry.get(sessionId);
      if (managed && managed.runtime.getSnapshot().state.kind !== "idle") throw new Error(`Cannot remove a busy session runtime: ${sessionId}.`);
      if (managed?.primary) throw new Error("The primary Runtime Host session cannot remove its worktree runtime.");
      if (managed) {
        await this.registry.closeSession(sessionId);
        this.host.forgetClosedSessionWriter(sessionId);
      }
      await this.worktrees.remove(sessionId, payload.deleteBranch === true);
      return undefined;
    }
    if (frame.operation === "privacy.overview" || frame.operation === "privacy.detail" || frame.operation === "privacy.clear") {
      const sessionIds = this.registry.list().map((entry) => entry.runtime.getSnapshot().info.sessionId);
      if (frame.operation === "privacy.overview") return maskingOverview(sessionIds);
      if (frame.operation === "privacy.detail") return maskingDetail(requiredString(payload.id, "id"), sessionIds);
      clearMaskRecords(sessionIds);
      return undefined;
    }
    if (frame.operation === "snapshot") {
      const managed = await this.runtimeEntry(frame.operation, payload);
      return { snapshot: managed.runtime.getSnapshot(), sessions: this.host.sessionSummaries(), sequence: this.host.sequence };
    }
    if (frame.operation === "input.list" || frame.operation === "input.answer") {
      const sessionId = requiredString(payload.sessionId, "sessionId");
      const requests = this.registry.get(sessionId)?.commands.userInput;
      if (frame.operation === "input.list") return requests?.list() ?? [];
      if (!requests) throw new Error("User input request is no longer pending in this session.");
      return requests.answer(sessionId, requiredString(payload.runId, "runId"), requiredString(payload.toolCallId, "toolCallId"), payload.response);
    }
    if (frame.operation === "process.list" || frame.operation === "process.output" || frame.operation === "process.stop") {
      const sessionId = requiredString(payload.sessionId, "sessionId");
      const processes = this.registry.get(sessionId)?.commands.managedProcesses;
      if (frame.operation === "process.list") {
        return processes ? await processes.list({ includeExited: payload.includeExited !== false }) : [];
      }
      if (!processes) throw new Error("后台进程已结束或不在当前运行时中。");
      const processId = requiredString(payload.processId, "processId");
      if (frame.operation === "process.output") {
        const [process, output] = await Promise.all([
          processes.status(processId),
          processes.readOutput(processId, {
            offset: optionalSafeInteger(payload.offset),
            maxBytes: optionalSafeInteger(payload.maxBytes),
            fromEnd: payload.fromEnd === true ? true : undefined
          })
        ]);
        return { process, output };
      }
      return await processes.stop(processId, optionalString(payload.reason) ?? "Stopped by user");
    }
    if (frame.operation === "task.continue") {
      const sessionId = requiredString(payload.sessionId, "sessionId");
      const taskRunId = requiredString(payload.taskRunId, "taskRunId");
      const scoped = new TaskCommunication(this.commands.taskRuns, sessionId);
      try { scoped.read(taskRunId); } finally { scoped.close(); }
      const resident = await this.registry.ensure(sessionId);
      return await resident.commands.continueTaskRun(taskRunId, requiredString(payload.message, "message"), optionalString(payload.messageId));
    }
    if (frame.operation === "task.message" || frame.operation === "task.wait" || frame.operation === "task.inspect") {
      const sessionId = requiredString(payload.sessionId, "sessionId");
      const resident = this.registry.get(sessionId);
      const communication = resident?.commands.taskCommunication ?? new TaskCommunication(this.commands.taskRuns, sessionId);
      const taskRunId = requiredString(payload.taskRunId, "taskRunId");
      communication.read(taskRunId);
      if (frame.operation === "task.message") {
        if (!resident?.commands.taskCommunication) throw new Error("Task has no resident Worker; use explicit task resume before sending messages.");
        return communication.send(taskRunId, requiredString(payload.message, "message"), optionalString(payload.messageId));
      }
      try {
        if (frame.operation === "task.inspect") return await communication.inspect(taskRunId, {
          attemptId: optionalString(payload.attemptId), afterSequence: optionalSafeInteger(payload.afterSequence),
          afterRevision: optionalSafeInteger(payload.afterRevision), limit: optionalSafeInteger(payload.limit),
          waitMs: resident ? optionalSafeInteger(payload.waitMs) : 0, summary: payload.summary === true
        });
        const task = await communication.wait(taskRunId, payload.waitMs as number | undefined, payload.afterRevision as number | undefined);
        return { task, messages: communication.messages(taskRunId) };
      } finally { if (!resident?.commands.taskCommunication) communication.close(); }
    }
    if (frame.operation === "task.get" || frame.operation === "task.events") {
      const taskRunId = requiredString(payload.taskRunId, "taskRunId");
      const commands = await this.taskReadEntry(payload, taskRunId);
      return frame.operation === "task.get"
        ? commands.taskRuns.get(taskRunId)
        : commands.taskRuns.events(taskRunId, optionalSafeInteger(payload.limit) ?? 100);
    }
    const graphRead = frame.operation === "graph.inspect" || frame.operation === "graph.list" || frame.operation === "graph.events";
    const graphReadCommand = frame.operation === "command" && payload.expectedRevision === undefined
      && (admissionOperation === "graph.inspect" || admissionOperation === "graph.events");
    if (graphRead || graphReadCommand) {
      const query = await this.graphReadEntry(payload, graphRead ? optionalString(payload.graphId) : undefined);
      if (graphRead) {
        if (frame.operation === "graph.list") return query.commands.graphs.listGraphs();
        const graphId = requiredString(payload.graphId, "graphId");
        return frame.operation === "graph.inspect"
          ? query.commands.graphs.inspectGraph(graphId)
          : query.commands.graphs.listGraphEvents(graphId, graphEventOptions);
      }
      const source = readSurface(payload.source ?? connection.surface);
      this.host.assertRequestAdmission(connection, admissionOperation);
      return await executeRuntimeCommand(query.runtime ?? this.runtime, query.commands,
        requiredString(payload.input, "input"), source === "desktop" ? "desktop" : "tui");
    }
    if (frame.operation === "run.inspect") {
      await this.host.waitForPendingRunAdmissions(requiredString(payload.runId, "runId"));
    }
    if (frame.operation === "run.inspect" || frame.operation === "run.list" || frame.operation === "runtime.events") {
      const authority = await this.runReadAuthority(payload, frame.operation === "run.inspect" ? requiredString(payload.runId, "runId") : undefined);
      if (frame.operation === "run.inspect") return authority?.getRun(requiredString(payload.runId, "runId"));
      if (frame.operation === "run.list") return authority?.listRuns({
        sessionId: optionalString(payload.sessionId),
        status: readOptionalRunStatus(payload.status),
        limit: optionalSafeInteger(payload.limit),
        cursor: optionalString(payload.cursor)
      }) ?? { runs: [], hasMore: false };
      return authority?.readEvents({
        afterSequence: optionalSafeInteger(payload.afterSequence),
        limit: optionalSafeInteger(payload.limit),
        runId: optionalString(payload.runId),
        sessionId: optionalString(payload.sessionId)
      }) ?? { events: [], hasMore: false, gap: false };
    }
    const managed = await this.runtimeEntry(frame.operation, payload);
    this.host.assertRequestAdmission(connection, admissionOperation);
    const runtime = managed.runtime;
    const commands = managed.commands;
    switch (frame.operation) {
      case "session.command": {
        const command = requiredString(payload.command, "command");
        const scope = optionalString(payload.scope);
        if (command === "AskUserQuestion") {
          if (!runtime.requestUserInput) throw new Error("Interactive questions are unavailable in this runtime.");
          return new OperationCompletion(runtime.requestUserInput(payload.input, scope));
        }
        const execute = async (signal?: AbortSignal) => {
          const result = await commands.sessionCommand(command, payload.input, scope, optionalSafeInteger(payload.revision), signal);
          if (command !== "TodoShow") this.host.publishSnapshot(runtime);
          return result;
        };
        if (scope !== undefined && command !== "ToolCall" || command === "TodoShow" || command === "GoalGet" || command === "PlanStatus") return await execute();
        await this.host.ensureSessionWriter(connection, runtime);
        if (command === "ToolCall") {
          const controller = new AbortController();
          const disconnected = (): void => controller.abort(new Error("Tool caller disconnected."));
          connection.socket.once("close", disconnected);
          if (connection.socket.destroyed) disconnected();
          const completion = runtime.runExclusiveOperation("tool", signal => execute(AbortSignal.any([signal, controller.signal])))
            .finally(() => connection.socket.off("close", disconnected));
          return new OperationCompletion(completion);
        }
        return new OperationCompletion(runtime.runExclusiveOperation("plan", execute));
      }
      case "plan.list": {
        const sessionId = runtime.getSnapshot().info.sessionId;
        return commands.graphs.listSupervisedGraphIds(sessionId)
          .map((graphId) => planStatus(commands, graphId, sessionId));
      }
      case "session.goal.set":
        return await this.host.executeAdmission(async () => {
          const goal = commands.sessionGoals.set(runtime.getSnapshot().info.sessionId, requiredString(payload.objective, "objective"), {
            tokenBudget: readGoalTokenBudget(payload.tokenBudget), expected: readGoalExpected(payload.expected)
          });
          if (connection.clientId) this.sessionGoalOwners.set(goal.sessionId, { clientId: connection.clientId, goalId: goal.goalId });
          this.businessComposition.scheduleGoals();
          this.host.publishSnapshot(runtime);
          return goal;
        }, runtime);
      case "session.goal.resume":
        return await this.host.executeAdmission(async () => {
          const goal = commands.sessionGoals.resume(runtime.getSnapshot().info.sessionId, readGoalExpected(payload.expected));
          if (connection.clientId) this.sessionGoalOwners.set(goal.sessionId, { clientId: connection.clientId, goalId: goal.goalId });
          this.businessComposition.scheduleGoals();
          this.host.publishSnapshot(runtime);
          return goal;
        }, runtime);
      case "session.goal.pause":
      case "session.goal.clear":
        return await this.host.executeControl(async () => {
          const sessionId = runtime.getSnapshot().info.sessionId;
          const expected = readGoalExpected(payload.expected);
          const previous = commands.sessionGoals.get(sessionId);
          const goal = frame.operation === "session.goal.pause"
            ? commands.sessionGoals.pause(sessionId, expected)
            : commands.sessionGoals.clear(sessionId, expected);
          if (previous?.status === "active") runtime.cancelCurrentRun("paused");
          if (frame.operation === "session.goal.clear") this.sessionGoalOwners.delete(sessionId);
          this.host.publishSnapshot(runtime);
          return goal;
        }, runtime);
      case "plan.start":
        await this.host.ensureSessionWriter(connection, runtime);
        return new OperationCompletion(runtime.runExclusiveOperation("plan", async (signal) => {
          const revision = optionalSafeInteger(payload.revision);
          if (revision === undefined) throw new Error("Draft revision is required.");
          return await commands.startPlanDraft(requiredString(payload.graphId, "graphId"), revision, signal);
        }));
      case "subscribe":
        return this.host.subscribeConnection(
          connection,
          optionalSafeInteger(payload.afterSequence),
          optionalString(payload.afterHostEpoch),
          readSessionFilter(payload.sessions)
        );
      case "run.execute": {
        const options = payload.options as RunCommandOptions;
        validateRunOptions(options);
        await this.host.ensureSessionWriter(connection, runtime);
        this.host.assertRequestAdmission(connection, admissionOperation);
        const sessionId = managed.sessionId;
        const prepared = this.oneShotSessions.get(sessionId);
        if (!prepared || prepared.started || prepared.clientId !== connection.clientId) throw new Error("One-shot execution requires a fresh prepared session.");
        if (!isDeepStrictEqual(prepared.options, options)) throw new Error("Run options differ from the prepared session.");
        const input = requiredString(payload.input, "input");
        const attachments = readAttachments(payload.attachments);
        const runId = requiredString(payload.runId, "runId");
        prepared.started = true;
        return new OperationCompletion(runtime.executeOneShot(input, attachments, prepared.options, runId).finally(async () => {
          try { await this.registry.closeSession(sessionId); }
          finally { this.oneShotSessions.delete(sessionId); }
        }));
      }
      case "run.submit": {
        if (this.oneShotSessions.has(managed.sessionId)) throw new Error("Prepared one-shot sessions require run.execute.");
        try {
          this.host.admission.assertAdmission();
          const snapshot = runtime.getSnapshot();
          const expected = optionalSafeInteger(payload.expectedRevision);
          if (expected !== undefined && expected !== snapshot.revision) {
            return {
              accepted: false,
              sessionId: snapshot.info.sessionId,
              revision: snapshot.revision,
              reason: `Runtime Host revision conflict: expected ${String(expected)}, current ${String(snapshot.revision)}.`,
              errorCode: "run_revision_conflict_before_admission",
              errorData: { expectedRevision: expected, currentRevision: snapshot.revision }
            };
          }
          await this.host.ensureSessionWriter(connection, runtime);
          this.host.assertRequestAdmission(connection, admissionOperation);
          const ids = readRequestIds(payload);
          const attachments = readAttachments(payload.attachments);
          const input = readPromptInput(payload.input, attachments);
          const submitted = (runtime.submitUserPrompt ?? runtime.submitPrompt).call(
            runtime,
            input,
            attachments,
            ids,
            readPromptContext(payload.promptContext),
            readCapabilitySelection(payload.capabilitySelection),
            readModelRoute(payload.modelRoute),
            readFastMode(payload.fastMode)
          );
          this.host.trackCompletion(submitted);
          return { accepted: true, sessionId: runtime.getSnapshot().info.sessionId, revision: runtime.getSnapshot().revision,
            result: { runId: submitted.runId, messageId: submitted.messageId } };
        } catch (error) {
          return { accepted: false, sessionId: runtime.getSnapshot().info.sessionId, revision: runtime.getSnapshot().revision,
            reason: publicError(error), errorCode: publicErrorCode(error), errorData: publicErrorData(error) };
        }
      }
      case "queue": {
        const aside = await this.sideReplyApplies(runtime, payload);
        await this.host.ensureSessionWriter(connection, runtime);
        this.host.assertRequestAdmission(connection, admissionOperation);
        const ids = readRequestIds(payload);
        const attachments = readAttachments(payload.attachments);
        const input = readPromptInput(payload.input, attachments);
        const delivery = payload.delivery === "steer" ? "steer" : "queue";
        return await this.queueMessage(runtime, aside ? "aside" : delivery, input, attachments, ids, {});
      }
      case "run.queue":
        return await this.host.executeAdmission(async () => {
          const aside = await this.sideReplyApplies(runtime, payload);
          await this.host.ensureSessionWriter(connection, runtime);
          this.host.assertRequestAdmission(connection, admissionOperation);
          const ids = readRequestIds(payload);
          const attachments = readAttachments(payload.attachments);
          const input = readPromptInput(payload.input, attachments);
          const delivery = payload.delivery === "steer" ? "steer" : "queue";
          if (delivery === "steer" && payload.expectedRunId !== undefined) {
            const state = runtime.getSnapshot().state;
            if (state.kind !== "runs" || state.activeRun?.runId !== requiredString(payload.expectedRunId, "expectedRunId")) throw new Error("当前任务已切换，补充未发送。");
          }
          return await this.queueMessage(runtime, aside ? "aside" : delivery, input, attachments, ids, {
            promptContext: readPromptContext(payload.promptContext),
            capabilitySelection: readCapabilitySelection(payload.capabilitySelection),
            fastMode: readFastMode(payload.fastMode)
          });
        }, runtime);
      case "run.queue.mutate": {
        const action = requiredString(payload.action, "action");
        if (action === "send-all" || action === "steer") this.host.assertEventSequenceAvailable();
        await this.host.ensureSessionWriter(connection, runtime);
        if (action === "send-all") {
          if (!runtime.sendQueuedRunMessagesNow) throw new Error("Queued message controls are unavailable.");
          await runtime.sendQueuedRunMessagesNow();
          return undefined;
        }
        const messageId = requiredString(payload.messageId, "messageId");
        if (action === "update") {
          if (!runtime.updateQueuedRunMessage) throw new Error("Queued message controls are unavailable.");
          if (typeof payload.input !== "string") throw new Error("Runtime Host field input must be a string.");
          await runtime.updateQueuedRunMessage(messageId, payload.input);
          return undefined;
        }
        if (action === "remove") {
          if (!runtime.removeQueuedRunMessage) throw new Error("Queued message controls are unavailable.");
          await runtime.removeQueuedRunMessage(messageId);
          return undefined;
        }
        if (action === "move") {
          if (!runtime.moveQueuedRunMessage) throw new Error("Queued message controls are unavailable.");
          await runtime.moveQueuedRunMessage(
            messageId,
            requiredString(payload.targetMessageId, "targetMessageId"),
            payload.placeAfter === true
          );
          return undefined;
        }
        if (action === "steer") {
          if (!runtime.steerQueuedRunMessage) throw new Error("Queued message controls are unavailable.");
          await runtime.steerQueuedRunMessage(messageId);
          return undefined;
        }
        throw new Error(`Unknown queued message action: ${action}.`);
      }
      case "session.claim":
        await this.host.claimSessionWriter(connection, requiredString(payload.session, "session"));
        return undefined;
      case "session.release": {
        const session = optionalString(payload.session);
        if (session === undefined) await this.releasePreparedSessions(connection.clientId);
        await this.host.releaseSessionWriter(connection, session);
        return undefined;
      }
      case "resume":
        this.assertRevision(payload, runtime);
        await this.host.claimSessionWriter(connection, requiredString(payload.session, "session"));
        return await runtime.resumeSession(requiredString(payload.session, "session"));
      case "message.version":
        return await this.host.executeControl(async () => {
          await this.host.ensureSessionWriter(connection, runtime);
          this.assertRevision(payload, runtime);
          const direction = payload.direction === "prev" || payload.direction === "next" ? payload.direction : undefined;
          if (direction === undefined) throw new Error("Message version direction must be prev or next.");
          await runtime.switchMessageVersion(requiredString(payload.messageId, "messageId"), direction);
          return undefined;
        }, runtime);
      case "start-interrupted": {
        this.assertRevision(payload, runtime);
        await this.host.ensureSessionWriter(connection, runtime);
        this.host.assertRequestAdmission(connection, admissionOperation);
        if (payload.mode !== undefined && payload.mode !== "exact" && payload.mode !== "newTurn") {
          throw new Error("Invalid interrupted turn mode.");
        }
        const submitted = await runtime.startInterruptedTurn(readRequestIds(payload), payload.mode === "newTurn" ? "newTurn" : "exact");
        if (submitted) this.host.trackCompletion(submitted);
        return submitted === undefined
          ? undefined
          : { runId: submitted.runId, messageId: submitted.messageId };
      }
      case "cancel": {
        const reason = readCancellationReason(payload.reason);
        this.pauseGoalForRun(runtime, commands, requiredString(payload.runId, "runId"));
        return runtime.cancelRun(
          requiredString(payload.runId, "runId"),
          reason
        );
      }
      case "permission":
        runtime.answerPermission(requiredString(payload.requestId, "requestId"), readPermissionResult(payload.result));
        return undefined;
      case "run.cancel":
        return await this.host.executeControl(async () => {
          const runId = requiredString(payload.runId, "runId");
          const reason = readCancellationReason(payload.reason);
          this.pauseGoalForRun(runtime, commands, runId);
          const accepted = runtime.cancelRun(runId, reason);
          if (!accepted) throw new Error(`Run ${runId} is not active.`);
          return { runId };
        }, runtime);
      case "run.permission":
        return await this.host.executeControl(async () => {
          runtime.answerPermission(requiredString(payload.requestId, "requestId"), readPermissionResult(payload.result));
          return { requestId: requiredString(payload.requestId, "requestId") };
        }, runtime);
      case "run.continue":
        return await this.host.executeAdmission(async () => {
          await this.host.ensureSessionWriter(connection, runtime);
          this.host.assertRequestAdmission(connection, admissionOperation);
          return await this.continueRun(payload, runtime, commands);
        }, runtime);
      case "task.create":
        return await this.host.executeAdmission(async () => {
          const task = commands.taskRuns;
          readTaskDefinition(payload.task);
          const record = task.create({
            task: payload.task,
            taskRunId: optionalString(payload.taskRunId),
            sessionId: optionalString(payload.sessionId) ?? runtime.getSnapshot().info.sessionId,
            parentRunId: optionalString(payload.parentRunId)
          });
          return record;
        }, runtime);
      case "reflection.run":
        return await this.host.executeAdmission<ReflectionResult>(async () => {
          const result = await runReflection(runtime, commands, requiredString(payload.dateKey, "dateKey"), payload.force === true,
            readRequestIds(payload), async () => {
              await this.host.ensureSessionWriter(connection, runtime);
              this.host.assertRequestAdmission(connection, admissionOperation);
            }, submitted => this.host.trackCompletion(submitted));
          return "completion" in result ? new OperationCompletion(result.completion) : result;
        }, runtime);
      case "diary.refresh": {
        const sessionId = managed.sessionId;
        return new OperationCompletion(this.diaryDispatcher.dispatch("mutation", async () => {
          if (this.host.closePromise) throw new Error("Runtime Host is shutting down.");
          if (connection.exitingForPause) throw new Error("This Runtime Host client is exiting and cannot start new work.");
          this.host.admission.assertAdmission();
          const current = await this.runtimeEntry(frame.operation, { sessionId });
          return await this.host.executeAdmission(async () => await current.commands.refreshDailyDiary(
            requiredString(payload.dateKey, "dateKey"), { force: payload.force === true }
          ), current.runtime);
        }));
      }
      case "heartbeat.status":
        return commands.heartbeat.status();
      case "heartbeat.run":
        return await this.host.executeAdmission(async () => new OperationCompletion(commands.heartbeat.triggerNow().then(
          (triggered) => ({ triggered, status: commands.heartbeat.status() })
        )), runtime);
      case "task.start":
        return await this.host.executeAdmission(async () => {
          const started = await commands.startTaskRun(requiredString(payload.taskRunId, "taskRunId"), {
            retrySafety: readTaskRetrySafety(payload.retrySafety)
          });
          return commands.taskRuns.get(started.task.taskRunId);
        }, runtime);
      case "task.run":
        return await this.host.executeAdmission(async () => {
          const taskRunId = requiredString(payload.taskRunId, "taskRunId");
          const started = await commands.startTaskRun(taskRunId, {
            retrySafety: readTaskRetrySafety(payload.retrySafety)
          });
          return new OperationCompletion(started.completion.then(() => commands.taskRuns.get(taskRunId)));
        }, runtime);
      case "task.cancel":
        return await this.host.executeControl(async () => {
          const taskRunId = requiredString(payload.taskRunId, "taskRunId");
          const reason = optionalString(payload.reason) ?? "TaskRun cancelled.";
          return commands.cancelTaskRun(taskRunId, reason);
        }, runtime);
      case "task.approve":
        return await this.host.executeAdmission(async () => {
          const approval = await approveTaskRun(runtime, commands,
            requiredString(payload.taskRunId, "taskRunId"), requiredString(payload.approvalId, "approvalId"), this.host.registration.persistenceRoot);
          return new OperationCompletion(approval.completion);
        }, runtime);
      case "task.resume":
        return await this.host.executeAdmission(async () => {
          const started = await commands.resumeTaskRun(requiredString(payload.taskRunId, "taskRunId"));
          return commands.taskRuns.get(started.task.taskRunId);
        }, runtime);
      case "task.retry":
        return await this.host.executeAdmission(async () => {
          const taskRunId = requiredString(payload.taskRunId, "taskRunId");
          const decision = evaluateTaskRetry(commands.taskRuns.get(taskRunId));
          if (!decision.allowed) throw new Error(`Task retry rejected (${decision.code}): ${decision.reason}`);
          commands.taskRuns.retry(taskRunId);
          const started = await commands.startTaskRun(taskRunId, { retrySafety: decision.attempt.retrySafety });
          return commands.taskRuns.get(started.task.taskRunId);
        }, runtime);
      case "task.list":
        return commands.taskRuns.list({
          status: readOptionalTaskStatus(payload.status),
          limit: optionalSafeInteger(payload.limit),
          cursor: optionalSafeInteger(payload.cursor),
          order: optionalString(payload.order) as "asc" | "desc" | undefined
        });
      case "automation.create":
        return await this.host.executeAdmission(async () => {
          const created = commands.automationStore.create(readAutomationCreateInput(payload));
          // 个人助手工作区里从对话建的例行任务记下来源；记不下只少一行说明，不影响任务本身。
          const sourceSessionId = optionalString(payload.sourceSessionId);
          if (sourceSessionId && await isPersonalWorkspace(commands.persistenceRoot)) {
            await recordPersonalRoutineSource({ persistenceRoot: commands.persistenceRoot, automationId: created.automationId, sessionId: sourceSessionId })
              .catch((error: unknown) => console.warn(`[biny] 例行任务来源没有记下：${redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 300)}`));
          }
          return created;
        }, runtime);
      case "automation.update": {
        const { automationId: _ignored, ...input } = readAutomationCreateInput(payload);
        return await this.host.executeControl(async () => commands.automationStore.update(requiredString(payload.automationId, "automationId"), input), runtime);
      }
      case "automation.list":
        return commands.automationStore.list();
      case "automation.pause":
        return await this.host.executeControl(async () => commands.automationStore.pause(requiredString(payload.automationId, "automationId")), runtime);
      case "automation.resume":
        return await this.host.executeControl(async () => commands.automationStore.resume(requiredString(payload.automationId, "automationId")), runtime);
      case "automation.delete":
        return await this.host.executeControl(async () => {
          commands.automationStore.delete(requiredString(payload.automationId, "automationId"));
          return undefined;
        }, runtime);
      case "automation.run":
        return await this.host.executeAdmission(async () => {
          return new OperationCompletion(this.businessComposition.runAutomation(requiredString(payload.automationId, "automationId")));
        }, runtime);
      case "automation.pending":
        return commands.automationStore.listPending(optionalString(payload.automationId));
      case "message.react":
        return await this.host.executeControl(async () => {
          const sessionId = requiredString(payload.sessionId, "sessionId");
          const managed = this.registry.get(sessionId) ?? await this.registry.ensure(sessionId, await this.factoryOptionsForSession(sessionId));
          if (!managed.runtime.react) throw new Error("This session cannot take reactions.");
          // 没指定消息时回应你最近说的那句：对话里的 Biny 用 `biny react` 回表情就是这样。
          const messageId = optionalString(payload.messageId) ?? await managed.commands.agent.latestUserMessageId();
          if (!messageId) throw new Error("There is no message to react to yet.");
          return await managed.runtime.react(messageId, {
            emoji: requiredString(payload.emoji, "emoji"),
            by: payload.by === "assistant" ? "assistant" : "user",
            remove: payload.remove === true
          });
        }, runtime);
      case "personal.run.start":
        return await this.host.executeAdmission(async () => await this.businessComposition.personalRuns.dispatch({
          title: requiredString(payload.title, "title"),
          task: requiredString(payload.task, "task"),
          parentSessionId: requiredString(payload.sessionId, "sessionId")
        }), runtime);
      case "personal.run.list":
        return await listPersonalRuns();
      case "personal.run.message":
        return await this.host.executeControl(async () => await this.businessComposition.personalRuns.message(
          requiredString(payload.runId, "runId"), requiredString(payload.message, "message")), runtime);
      case "personal.run.stop":
        return await this.host.executeControl(async () => await this.businessComposition.personalRuns.stopRun(requiredString(payload.runId, "runId")), runtime);
      case "project.handoff":
        return await this.host.executeAdmission(async () => await this.receiveHandoff(
          requiredString(payload.messageId, "messageId"), requiredString(payload.projectName, "projectName"), requiredString(payload.message, "message")), runtime);
      case "project.work.list":
        return await this.businessComposition.projectWork.list();
      case "project.work.message":
        return await this.host.executeControl(async () => await this.businessComposition.projectWork.message(
          requiredString(payload.workId, "workId"), optionalString(payload.message) ?? "", readStoredFiles(payload.attachments)), runtime);
      case "project.work.stop":
        return await this.host.executeControl(async () => await this.businessComposition.projectWork.stopWork(requiredString(payload.workId, "workId")), runtime);
      case "project.work.accept":
        return await this.host.executeControl(async () => await this.businessComposition.projectWork.accept(requiredString(payload.workId, "workId")), runtime);
      case "project.work.merge":
        return await this.host.executeControl(async () => await this.businessComposition.projectWork.merge(requiredString(payload.workId, "workId")), runtime);
      case "project.work.handle":
        return await this.host.executeControl(async () => await this.businessComposition.projectWork.handlePullRequest(requiredString(payload.workId, "workId")), runtime);
      case "graph.pause":
        return await this.host.executeControl(async () => commands.graphs.pauseGraph(requiredString(payload.graphId, "graphId")), runtime);
      case "graph.resume":
        return await this.host.executeAdmission(async () => commands.graphs.resumeGraph(requiredString(payload.graphId, "graphId")), runtime);
      case "graph.cancel":
        return await this.host.executeControl(async () => await this.cancelGraph(requiredString(payload.graphId, "graphId"), runtime, commands), runtime);
      case "capability.register":
        return await this.host.executeAdmission(async () => {
          const ownerType = readCapabilityOwnerType(payload.ownerType);
          if (ownerType !== "client") throw new Error("Remote clients may only register client-owned capabilities.");
          const input: CapabilityRegistrationInput = {
            registrationId: optionalString(payload.registrationId),
            ownerType,
            ownerId: connection.clientId,
            capabilityName: requiredString(payload.capabilityName, "capabilityName"),
            schema: payload.schema,
            expiresAt: optionalString(payload.expiresAt)
          };
          return commands.capabilities.register(input);
        }, runtime);
      case "capability.replace":
        return await this.host.executeAdmission(async () => this.withCapabilityRegistrationOwner(
          connection,
          requiredString(payload.registrationId, "registrationId"),
          (capabilities, registrationId) => capabilities.replace(registrationId, payload.schema, optionalString(payload.expiresAt))
        ));
      case "capability.admit":
        return await this.host.executeAdmission(async () => this.withCapabilityRegistrationOwner(
          connection,
          requiredString(payload.registrationId, "registrationId"),
          (capabilities, registrationId) => capabilities.admit(registrationId)
        ));
      case "capability.reject":
        return await this.host.executeControl(async () => this.withCapabilityRegistrationOwner(
          connection,
          requiredString(payload.registrationId, "registrationId"),
          (capabilities, registrationId) => capabilities.reject(registrationId, optionalString(payload.reason) ?? "rejected")
        ));
      case "capability.release":
        return await this.host.executeControl(async () => this.withCapabilityRegistrationOwner(
          connection,
          requiredString(payload.registrationId, "registrationId"),
          (capabilities, registrationId) => capabilities.release(registrationId, optionalString(payload.reason) ?? "released")
        ));
      case "capability.list":
        return this.commands.capabilities.list(payload.ownerId === undefined ? undefined : connection.clientId);
      case "capability.invoke":
        return await this.host.executeAdmission(async () => {
          const registrationId = requiredString(payload.registrationId, "registrationId");
          const registration = this.commands.capabilities.get(registrationId);
          if (!registration || registration.ownerType !== "client") {
            throw new Error("Remote clients may only invoke client-owned capabilities.");
          }
          const invocation = this.commands.capabilities.invoke({
            registrationId,
            offerId: optionalString(payload.offerId),
            sessionId: optionalString(payload.sessionId),
            turnId: optionalString(payload.turnId),
            toolCallId: optionalString(payload.toolCallId),
            request: payload.request
          }, optionalString(payload.invocationId));
          const owner = [...this.host.connections].find((candidate) => candidate.clientId === registration.ownerId && candidate.authenticated);
          if (owner) this.host.send(owner, { kind: "capability-offer", invocation, registration });
          return invocation;
        });
      case "capability.accept":
        return await this.host.executeAdmission(async () => this.withCapabilityOwner(connection, requiredString(payload.invocationId, "invocationId"), (capabilities, invocationId) => capabilities.accept(invocationId)));
      case "capability.start":
        return await this.host.executeAdmission(async () => this.withCapabilityOwner(connection, requiredString(payload.invocationId, "invocationId"), (capabilities, invocationId) => capabilities.start(invocationId)));
      case "capability.result":
        return await this.host.executeAdmission(async () => this.withCapabilityOwner(connection, requiredString(payload.invocationId, "invocationId"), (capabilities, invocationId) => capabilities.result(invocationId, payload.result)));
      case "capability.chunk":
        return await this.host.executeAdmission(async () => this.withCapabilityOwner(connection, requiredString(payload.invocationId, "invocationId"), (capabilities, invocationId) => capabilities.chunk(invocationId, requiredInteger(payload.chunkIndex, "chunkIndex"), payload.data, payload.final === true)));
      case "capability.fail":
        return await this.host.executeControl(async () => this.withCapabilityOwner(connection, requiredString(payload.invocationId, "invocationId"), (capabilities, invocationId) => capabilities.fail(invocationId, optionalString(payload.error) ?? "capability failed")));
      case "capability.cancel":
        return await this.host.executeControl(async () => this.withCapabilityOwner(connection, requiredString(payload.invocationId, "invocationId"), (capabilities, invocationId) => capabilities.cancel(invocationId, optionalString(payload.reason) ?? "capability cancelled")));
      case "capability.get":
        return commands.capabilities.getInvocation(requiredString(payload.invocationId, "invocationId"));
      case "wait-idle":
        if (optionalString(payload.sessionId) === undefined) {
          await Promise.all(this.registry.list().map((entry) => entry.runtime.waitForIdle()));
        } else {
          await runtime.waitForIdle();
        }
        return undefined;
      case "compact":
        await this.host.ensureSessionWriter(connection, runtime);
        this.assertRevision(payload, runtime);
        return new OperationCompletion(runtime.compactConversation(optionalString(payload.hint)));
      case "command": {
        if (commandWritesSession(requiredString(payload.input, "input"))) await this.host.ensureSessionWriter(connection, runtime);
        this.assertRevision(payload, runtime);
        const source = readSurface(payload.source ?? connection.surface);
        this.host.assertRequestAdmission(connection, admissionOperation);
        const execution = executeRuntimeCommand(
          runtime,
          commands,
          requiredString(payload.input, "input"),
          source === "desktop" ? "desktop" : "tui"
        ).then((result) => {
          if (admissionOperation.startsWith("session.goal.")) {
            const sessionId = runtime.getSnapshot().info.sessionId;
            const goal = commands.sessionGoals.get(sessionId);
            if (connection.clientId && goal && (admissionOperation === "session.goal.set" || admissionOperation === "session.goal.resume")) {
              this.sessionGoalOwners.set(sessionId, { clientId: connection.clientId, goalId: goal.goalId });
            }
            if (admissionOperation === "session.goal.clear") this.sessionGoalOwners.delete(sessionId);
            this.businessComposition.scheduleGoals();
            this.host.publishSnapshot(runtime);
          }
          return result;
        });
        return operationLane(frame.operation, payload) === "run" ? new OperationCompletion(execution) : await execution;
      }
      case "agent.context":
        return await commands.agent.contextStatus();
      case "agent.usage":
        return {
          summary: commands.agent.usageSummary(),
          report: commands.agent.usageReport(),
          modelRequests: commands.agent.modelRequestSummary()
        };
      case "agent.models":
        return commands.agent.listModels();
      case "agent.refresh-model":
        this.assertRevision(payload, runtime);
        return await runtime.runExclusiveOperation("refresh_model", async () => {
          const info = await commands.agent.refreshModelFromDisk();
          this.host.publishSnapshot(runtime);
          return info;
        });
      case "agent.switch-model":
        this.assertRevision(payload, runtime);
        return await runtime.runExclusiveOperation(
          "switch_model",
          async () => {
            const info = await commands.agent.switchModel(requiredString(payload.alias, "alias"), readThinking(payload.thinking));
            this.host.publishSnapshot(runtime);
            return info;
          }
        );
      case "agent.permission-mode":
        this.assertRevision(payload, runtime);
        await runtime.runExclusiveOperation(
          "permission",
          async () => await commands.agent.setPermissionMode(readPermissionMode(payload.mode))
        );
        this.host.publishSnapshot(runtime);
        return runtime.getSnapshot().permissionMode;
      case "agent.permission-command": {
        this.assertRevision(payload, runtime);
        const permissionCommandResult = await runtime.runExclusiveOperation(
          "permission",
          async () => await commands.agent.runPermissionCommand(readStringArray(payload.args, "args"))
        );
        this.host.publishSnapshot(runtime);
        return permissionCommandResult;
      }
      case "agent.sessions":
        return await commands.agent.listSessions();
      case "personalization.get":
        return await commands.agent.getPersonalizationState();
      case "personalization.update-chat":
        return await runtime.runExclusiveOperation(
          "personalization",
          async () => await commands.agent.updateChatPersonalization(
            chatPersonalizationOverridePatchSchema.parse(payload.patch),
            requiredString(payload.expectedRevision, "expectedRevision")
          )
        );
      case "personalization.update-global": {
        const update = asRecord(payload.update);
        return await runtime.runExclusiveOperation(
          "personalization",
          async () => await commands.agent.updateGlobalPersonalization({
            memory: update.memory === undefined
              ? undefined
              : memoryPolicySchema.parse(update.memory)
          }, requiredString(payload.expectedRevision, "expectedRevision"))
        );
      }
      case "skills.list":
        return commands.listSkills();
      case "tools.list":
        return commands.listTools();
      case "browser.automation.set": {
        if (connection.surface !== "desktop") throw new Error("Only a Desktop client can manage the built-in browser capability.");
        if (!connection.negotiatedCapabilities.includes("browser.automation.lease")) {
          throw new Error("Runtime Host does not support browser capability leases.");
        }
        const browserAutomation = readBrowserAutomationEndpoint(payload.browserAutomation);
        this.host.setBrowserAutomation(browserAutomation, connection.clientId);
        return { attached: browserAutomation !== undefined };
      }
      case "mcp.status":
        return commands.mcp.listServers();
      case "mcp.details":
        return await commands.mcp.describeServer(requiredString(payload.server, "server"));
      case "mcp.reconnect":
        return await runtime.runExclusiveOperation(
          "mcp",
          async () => await commands.mcp.reconnectServer(requiredString(payload.server, "server"))
        );
      case "mcp.configure": {
        if (payload.servers !== undefined && (!Array.isArray(payload.servers) || !payload.servers.every(name => typeof name === "string" && name.length > 0 && name.length <= 120))) {
          throw new Error("MCP server names are invalid.");
        }
        const names = payload.servers === undefined ? undefined : [...new Set(payload.servers as string[])];
        const groups = new Map<CommandRuntime["mcp"], ReturnType<SessionRuntimeRegistry["list"]>>();
        for (const entry of this.registry.list()) {
          const group = groups.get(entry.commands.mcp) ?? [];
          group.push(entry);
          groups.set(entry.commands.mcp, group);
        }
        const failures: unknown[] = [];
        for (const entries of groups.values()) {
          const configure = async (index: number): Promise<void> => {
            const entry = entries[index];
            if (entry) return await entry.runtime.runExclusiveOperation("mcp", async () => await configure(index + 1));
            try { await entries[0]!.commands.configureMcp(names, payload.force === true); }
            finally { for (const owner of entries) owner.commands.refreshExtensionTools?.(); }
          };
          try { await configure(0); }
          catch (error) { failures.push(error); }
        }
        if (failures.length) throw new AggregateError(failures, failures.map(error => error instanceof Error ? error.message : String(error)).join("; "));
        return undefined;
      }
      case "memory":
        return await executeRuntimeHostMemoryOperation(commands, payload);
      case "memory.sleep.cancel":
        return { cancelled: await this.commands.agent.cancelMemoryMaintenance() };
      case "memory.embedding.status":
        return await commands.agent.memoryEmbeddingStatus();
      case "memory.embedding.download":
        await commands.agent.downloadMemoryEmbeddingModel(readLocalEmbeddingModel(payload.model));
        return await commands.agent.memoryEmbeddingStatus();
      case "memory.embedding.cancel-download":
        return {
          cancelled: await commands.agent.cancelMemoryEmbeddingDownload(readLocalEmbeddingModel(payload.model)),
          status: await commands.agent.memoryEmbeddingStatus()
        };
      case "memory.embedding.delete":
        return {
          ...(await commands.agent.removeMemoryEmbeddingModel(readLocalEmbeddingModel(payload.model))),
          status: await commands.agent.memoryEmbeddingStatus()
        };
      case "memory.embedding.rebuild":
        await commands.agent.rebuildMemoryEmbeddingIndex();
        return await commands.agent.memoryEmbeddingStatus();
      case "memory.embedding.cancel-rebuild":
        return {
          cancelled: await commands.agent.cancelMemoryEmbeddingRebuild(),
          status: await commands.agent.memoryEmbeddingStatus()
        };
      case "runtime.restart":
        {
          const sessionId = optionalString(payload.sessionId);
          const target = sessionId === undefined
            ? this.registry.primary()
            : await this.registry.ensure(sessionId, await this.factoryOptionsForSession(sessionId));
          this.assertRevision(payload, target.runtime);
          if (sessionId !== undefined) await this.host.claimSessionWriter(connection, sessionId);
          const result = await this.restartRuntime(sessionId);
          if (sessionId !== undefined) {
            this.host.registerSessionWriter(connection, sessionId);
          }
          return result;
        }
      case "runtime.start-draft": {
        const sessionId = optionalString(payload.sessionId);
        const target = sessionId === undefined
          ? this.registry.primary()
          : await this.registry.ensure(sessionId, await this.factoryOptionsForSession(sessionId));
        this.assertRevision(payload, target.runtime);
        return await this.startDraftRuntime(target.sessionId);
      }
      case "runtime.rotate-primary": {
        const target = this.registry.primary();
        this.assertRevision(payload, target.runtime);
        return await this.rotatePrimaryRuntime();
      }
      default:
        throw new Error(`Unknown Runtime Host operation: ${frame.operation}`);
    }
  }

  private pauseGoalForRun(runtime: InteractiveRuntimeHandle, commands: CommandRuntime, runId: string): void {
    const snapshot = runtime.getSnapshot();
    if (snapshot.state.kind !== "runs" || snapshot.state.activeRun.runId !== runId) return;
    const goal = commands.sessionGoals.get(snapshot.info.sessionId);
    if (goal?.status === "active") commands.sessionGoals.pause(goal.sessionId, goal);
  }

  private withCapabilityOwner<T>(connection: HostConnection, invocationId: string, execute: (capabilities: CapabilityStore, invocationId: string) => T): T {
    const invocation = this.commands.capabilities.getInvocation(invocationId);
    if (!invocation) throw new Error(`Capability invocation ${invocationId} was not found.`);
    const registration = this.commands.capabilities.get(invocation.registrationId);
    if (!registration || registration.ownerType !== "client" || registration.ownerId !== connection.clientId) {
      throw new Error("Capability invocation owner mismatch.");
    }
    return execute(this.commands.capabilities, invocationId);
  }

  private withCapabilityRegistrationOwner<T>(
    connection: HostConnection,
    registrationId: string,
    execute: (capabilities: CapabilityStore, registrationId: string) => T
  ): T {
    const registration = this.commands.capabilities.get(registrationId);
    if (!registration || registration.ownerType !== "client" || registration.ownerId !== connection.clientId) {
      throw new Error("Capability registration owner mismatch.");
    }
    return execute(this.commands.capabilities, registrationId);
  }

  /** 在取得写权限之前先看清楚：后面从核对到投递之间不能再等待。 */
  private async sideReplyApplies(runtime: InteractiveRuntimeHandle, payload: Record<string, unknown>): Promise<boolean> {
    const { sessionId, provider } = runtime.getSnapshot().info;
    if (provider === "acp") return false;
    return await this.businessComposition.sideReplies.applies(sessionId, payload);
  }

  /** 像你在项目对话里说的一样开一轮，正忙就排队。由 Host 自己提交，桌面端随时可以接着说、批准或停下。 */
  private async receiveHandoff(messageId: string, projectName: string, message: string): Promise<{ sessionId: string }> {
    const sessionId = await ensureProjectMain(this.host.registration.persistenceRoot, projectName);
    await this.host.dispatcher.dispatch("run", async () => {
      this.host.assertEventSequenceAvailable();
      this.host.admission.assertAdmission();
      const { runtime } = this.registry.get(sessionId) ?? await this.registry.ensure(sessionId, await this.factoryOptionsForSession(sessionId));
      const ids = { messageId, allowUserInput: true };
      if (runtimeIsBusy(runtime.getSnapshot())) await runtime.enqueue(message, [], ids);
      else this.host.trackCompletion((runtime.submitUserPrompt ?? runtime.submitPrompt).call(runtime, message, [], ids));
    }, sessionId);
    return { sessionId };
  }

  /** 主对话忙时的纯文字消息先排队，再由短回复决定它是当场答完还是插进本轮；其它消息按指定的方式投递。 */
  private async queueMessage(
    runtime: InteractiveRuntimeHandle,
    delivery: "steer" | "queue" | "aside",
    input: string,
    attachments: AgentAttachment[],
    ids: RuntimeRequestIds,
    options: QueuedRunOptions
  ): Promise<QueuedAgentMessage> {
    if (delivery === "steer") return await runtime.steer(input, attachments, ids);
    const queued = await runtime.enqueue(input, attachments, ids, options);
    if (delivery === "aside") this.businessComposition.sideReplies.answer(runtime, runtime.getSnapshot().info.sessionId, queued.messageId, input);
    return queued;
  }

  private async cancelGraph(graphId: string, runtime = this.runtime, commands = this.commands): Promise<unknown> {
    return await cancelRuntimeGraph(runtime, commands, graphId);
  }

  private async continueRun(
    payload: Record<string, unknown>,
    runtime = this.runtime,
    commands = this.commands
  ): Promise<{ runId: string; messageId: string }> {
    const authority = commands.runtimeAuthority;
    const sourceRunId = requiredString(payload.sourceRunId, "sourceRunId");
    const source = authority?.getRun(sourceRunId);
    if (!source) throw new Error(`Continuation source run ${sourceRunId} was not found.`);
    if (source.terminalStatus !== "incomplete" && source.terminalStatus !== "blocked" && source.terminalStatus !== "unknown") {
      throw new Error(`Run ${sourceRunId} is not resumable.`);
    }
    const ids = readRequestIds(payload);
    const childRunId = ids.runId ?? randomUUID();
    const claim = authority?.claimContinuation(sourceRunId, childRunId);
    const existingChild = claim === undefined ? undefined : authority?.getRun(claim.childRunId);
    if (existingChild) {
      const childPayload = asRecord(existingChild.payload);
      return {
        runId: existingChild.runId,
        messageId: typeof childPayload.messageId === "string" ? childPayload.messageId : ids.messageId ?? randomUUID()
      };
    }
    try {
      const submitted = await runtime.startInterruptedTurn({
        ...ids,
        runId: claim?.childRunId ?? childRunId,
        turnId: source.turnId,
        parentRunId: sourceRunId,
        continuationSource: "safe_boundary_continuation"
      });
      if (!submitted) throw new Error("There is no interrupted turn available for continuation.");
      this.host.trackCompletion(submitted);
      return { runId: submitted.runId, messageId: submitted.messageId };
    } catch (error) {
      if (claim) authority?.releaseContinuationClaim(sourceRunId, claim.childRunId, "continuation admission failed");
      throw error;
    }
  }

  private async runReadAuthority(payload: Record<string, unknown>, runId?: string): Promise<CommandRuntime["runtimeAuthority"]> {
    const requestedSessionId = optionalString(payload.sessionId)
      ?? (typeof payload.session === "string" ? sessionIdFromFile(payload.session) : undefined);
    const routingSessionId = this.registry.get(requestedSessionId ?? "")?.sessionId ?? this.registry.primary().sessionId;
    await this.runtimeRestartPromises.get(routingSessionId);
    if (this.host.closePromise) throw new Error("Runtime Host is shutting down.");
    const routing = this.registry.get(routingSessionId) ?? this.registry.primary();
    const runSessionId = runId === undefined ? undefined : routing.commands.runtimeAuthority?.getRun(runId)?.sessionId;
    if (requestedSessionId !== undefined && runSessionId !== undefined && requestedSessionId !== runSessionId) {
      throw new Error(`Run ${runId} belongs to session ${runSessionId}, not ${requestedSessionId}.`);
    }
    const sessionId = requestedSessionId ?? runSessionId ?? this.registry.primary().sessionId;
    await this.runtimeRestartPromises.get(sessionId);
    const sourceSessionId = (this.registry.get(sessionId) ?? this.registry.get(routingSessionId) ?? this.registry.primary()).sessionId;
    await this.runtimeRestartPromises.get(sourceSessionId);
    if (this.host.closePromise) throw new Error("Runtime Host is shutting down.");
    return (this.registry.get(sessionId) ?? this.registry.get(sourceSessionId) ?? this.registry.primary()).commands.runtimeAuthority;
  }

  private async taskReadEntry(payload: Record<string, unknown>, taskRunId: string): Promise<CommandRuntime> {
    const requestedSessionId = optionalString(payload.sessionId)
      ?? (typeof payload.session === "string" ? sessionIdFromFile(payload.session) : undefined);
    const routingSessionId = this.registry.get(requestedSessionId ?? "")?.sessionId ?? this.registry.primary().sessionId;
    await this.runtimeRestartPromises.get(routingSessionId);
    const routing = this.registry.get(routingSessionId) ?? this.registry.primary();
    const taskSessionId = routing.commands.taskRuns.get(taskRunId)?.sessionId;
    if (requestedSessionId !== undefined && taskSessionId !== undefined && requestedSessionId !== taskSessionId) {
      throw new Error(`TaskRun ${taskRunId} belongs to session ${taskSessionId}, not ${requestedSessionId}.`);
    }
    const sessionId = requestedSessionId ?? taskSessionId ?? this.registry.primary().sessionId;
    await this.runtimeRestartPromises.get(sessionId);
    const sourceSessionId = (this.registry.get(sessionId) ?? this.registry.get(routingSessionId) ?? this.registry.primary()).sessionId;
    await this.runtimeRestartPromises.get(sourceSessionId);
    return (this.registry.get(sessionId) ?? this.registry.get(sourceSessionId) ?? this.registry.primary()).commands;
  }

  private async graphReadEntry(payload: Record<string, unknown>, graphId?: string): Promise<{
    commands: CommandRuntime; runtime?: InteractiveRuntimeHandle;
  }> {
    const requestedSessionId = optionalString(payload.sessionId)
      ?? (typeof payload.session === "string" ? sessionIdFromFile(payload.session) : undefined);
    const routingSessionId = this.registry.get(requestedSessionId ?? "")?.sessionId ?? this.registry.primary().sessionId;
    if (graphId !== undefined) await this.runtimeRestartPromises.get(routingSessionId);
    const routing = this.registry.get(routingSessionId) ?? this.registry.primary();
    const graphSessionId = graphId === undefined ? undefined : routing.commands.graphs.getGraph(graphId)?.supervisorSessionId;
    if (requestedSessionId !== undefined && graphSessionId !== undefined && requestedSessionId !== graphSessionId) {
      throw new Error(`Plan ${graphId} belongs to another session.`);
    }
    const sessionId = requestedSessionId ?? graphSessionId ?? this.registry.primary().sessionId;
    await this.runtimeRestartPromises.get(sessionId);
    const sourceSessionId = (this.registry.get(sessionId) ?? this.registry.get(routingSessionId) ?? this.registry.primary()).sessionId;
    await this.runtimeRestartPromises.get(sourceSessionId);
    const resident = this.registry.get(sessionId);
    return {
      commands: (resident ?? this.registry.get(sourceSessionId) ?? this.registry.primary()).commands,
      runtime: resident?.runtime
    };
  }

  private async runtimeEntry(operation: string, payload: Record<string, unknown>): Promise<ManagedSessionRuntime> {
    const explicitSessionId = optionalString(payload.sessionId);
    if (operation === "session.command" && optionalString(payload.scope) !== undefined) {
      const owner = explicitSessionId === undefined ? undefined : this.registry.get(explicitSessionId);
      if (!owner) throw new Error("Session command context expired or belongs to another run.");
      return owner;
    }
    const sessionFromFile = typeof payload.session === "string" ? sessionIdFromFile(payload.session) : undefined;
    const taskRunId = operation.startsWith("task.") ? optionalString(payload.taskRunId) : undefined;
    const graphId = operation.startsWith("graph.") || operation.startsWith("plan.") ? optionalString(payload.graphId) : undefined;
    const sourceRunId = operation === "run.continue"
      ? optionalString(payload.sourceRunId)
      : operation === "cancel" || operation === "run.cancel"
        ? optionalString(payload.runId)
        : undefined;
    const routingSessionId = this.registry.get(explicitSessionId ?? sessionFromFile ?? "")?.sessionId ?? this.registry.primary().sessionId;
    if (taskRunId !== undefined || graphId !== undefined || sourceRunId !== undefined) {
      await this.runtimeRestartPromises.get(routingSessionId);
    }
    const routingCommands = (this.registry.get(routingSessionId) ?? this.registry.primary()).commands;
    const task = taskRunId === undefined ? undefined : routingCommands.taskRuns.get(taskRunId);
    const pendingResumes = operation === "task.cancel" && task !== undefined && task.sessionId === undefined
      ? this.registry.list().flatMap(entry => {
        const pending = entry.commands.pendingTaskResume?.(task.taskRunId);
        return pending ? [{ entry, pending }] : [];
      }) : [];
    if (pendingResumes.length > 1) throw new Error("TaskRun has ambiguous pending resume admissions; cancellation was not routed.");
    const pendingOwner = pendingResumes[0];
    if (operation === "task.cancel" && task?.sessionId === undefined && task?.status === "blocked" && !pendingOwner) {
      throw new Error("Ownerless blocked TaskRun has no validated pending resume admission; cancellation cannot be routed safely.");
    }
    if (pendingOwner && pendingOwner.pending.sessionId !== pendingOwner.entry.sessionId) {
      throw new Error("Pending TaskRun resume session changed; cancellation was not routed.");
    }
    const taskSessionId = task?.sessionId ?? pendingOwner?.pending.sessionId;
    const graphSessionId = graphId === undefined ? undefined : routingCommands.graphs.getGraph(graphId)?.supervisorSessionId;
    const authority = routingCommands.runtimeAuthority;
    const sourceRun = sourceRunId === undefined ? undefined : authority.getRun(sourceRunId);
    const sourceSessionId = sourceRun?.sessionId;
    const requestedSessionId = explicitSessionId ?? sessionFromFile;
    if (requestedSessionId !== undefined && graphSessionId !== undefined && requestedSessionId !== graphSessionId) {
      throw new Error(`Plan ${graphId} belongs to another session.`);
    }
    if (requestedSessionId !== undefined && taskSessionId !== undefined && requestedSessionId !== taskSessionId) {
      throw new Error(`TaskRun ${taskRunId} belongs to session ${taskSessionId}, not ${requestedSessionId}.`);
    }
    if (requestedSessionId !== undefined && sourceSessionId !== undefined && requestedSessionId !== sourceSessionId) {
      throw new Error(`Run ${sourceRunId} belongs to session ${sourceSessionId}, not ${requestedSessionId}.`);
    }
    const sessionId = requestedSessionId ?? taskSessionId ?? sourceSessionId ?? graphSessionId ?? this.registry.primary().sessionId;
    await this.runtimeRestartPromises.get(sessionId);
    const resident = this.registry.get(sessionId);
    if (resident) {
      this.registry.touch(sessionId);
      return resident;
    }
    return await this.registry.ensure(sessionId, await this.factoryOptionsForSession(sessionId));
  }

  private async assertTaskWorktreeIdle(sessionId: string) {
    const record = await this.worktrees.get(sessionId);
    if (record?.taskRunId) {
      const taskRunId = record.taskRunId;
      const task = this.commands.taskRuns.get(taskRunId);
      if (!task || !isTaskRunTerminal(task.status)
        || this.registry.list().some(entry => entry.commands.isTaskExecuting?.(taskRunId))) {
        throw new Error("Cannot merge or remove a task worktree while its task or dispatched processes may still be running.");
      }
    }
    return record;
  }

  private async prepareWorktreeSession(
    sessionId: string,
    catalog: Awaited<ReturnType<typeof readSessionCatalogRecord>>,
    fresh: boolean
  ): Promise<RuntimeHostFactoryOptions> {
    const worktree = await this.worktrees.ensure(sessionId);
    if (catalog?.isolation !== "worktree") {
      const now = new Date().toISOString();
      await writeSessionCatalogRecord(this.host.registration.persistenceRoot, {
        version: 1,
        sessionId,
        rootSessionId: catalog?.rootSessionId ?? sessionId,
        parentSessionId: catalog?.parentSessionId,
        branchPoint: catalog?.branchPoint,
        title: catalog?.title,
        pinned: catalog?.pinned,
        archived: catalog?.archived,
        unread: catalog?.unread,
        labels: catalog?.labels,
        personalization: catalog?.personalization,
        isolation: "worktree",
        createdAt: catalog?.createdAt ?? now,
        updatedAt: now
      });
    }
    return { workspaceRoot: worktree.worktreePath, sessionId, fresh, isolation: "worktree" };
  }

  private assertRevision(payload: Record<string, unknown>, runtime = this.runtime): void {
    const expected = optionalSafeInteger(payload.expectedRevision);
    if (expected === undefined) return;
    const current = runtime.getSnapshot().revision;
    if (expected !== current) {
      throw new Error(`Runtime Host revision conflict: expected ${String(expected)}, current ${String(current)}.`);
    }
  }

  async restartRuntime(sessionId?: string): Promise<{ snapshot: InteractiveRuntimeSnapshot; sequence: number }> {
    const targetSessionId = sessionId ?? this.registry.primary().sessionId;
    const existing = this.runtimeRestartPromises.get(targetSessionId);
    if (existing) return await existing;
    const restart = this.performRuntimeRestart(sessionId);
    this.runtimeRestartPromises.set(targetSessionId, restart);
    try {
      return await restart;
    } finally {
      if (this.runtimeRestartPromises.get(targetSessionId) === restart) this.runtimeRestartPromises.delete(targetSessionId);
    }
  }

  private async startDraftRuntime(_targetSessionId?: string): Promise<AgentSessionInfo> {
    const managed = await this.registry.createFresh({ isolation: "shared", resourceRegistry: this.resourceRegistry });
    this.host.publishSnapshot(managed.runtime);
    return managed.runtime.getSnapshot().info;
  }

  private async rotatePrimaryRuntime(): Promise<InteractiveRuntimeSnapshot> {
    const current = this.registry.primary();
    if (runtimeIsBusy(current.runtime.getSnapshot())) {
      throw new Error(`Cannot replace the primary session while it is busy: ${current.sessionId}.`);
    }
    const previousSessionId = current.sessionId;
    const next = await this.createRuntime(undefined, {
      workspaceRoot: undefined,
      sessionId: undefined,
      fresh: true,
      isolation: "shared",
      resourceRegistry: this.resourceRegistry
    });
    const managed = await this.registry.replacePrimary(next);
    this.host.forgetClosedSessionWriter(previousSessionId);
    this.primaryGoalSchedulingReady = true;
    this.businessComposition.recoverGraphs();
    this.businessComposition.scheduleGoals();
    this.host.publishSnapshot(managed.runtime);
    return managed.runtime.getSnapshot();
  }

  private async performRuntimeRestart(sessionId?: string): Promise<{ snapshot: InteractiveRuntimeSnapshot; sequence: number }> {
    const target = sessionId === undefined
      ? this.registry.primary()
      : await this.registry.ensure(sessionId, await this.factoryOptionsForSession(sessionId));
    const busy = (): Error => new Error(`Cannot rebuild the Runtime Host while session ${target.sessionId} is busy.`);
    if (target.runtime.getSnapshot().state.kind !== "idle") throw busy();
    const queue = target.runtime.takeHeldQueue?.();
    if (target.runtime.getSnapshot().queuedMessages?.length) throw busy();
    const previousSessionId = target.sessionId;
    if (target.primary) this.primaryGoalSchedulingReady = false;
    await target.runtime.close();
    const factoryOptions = await this.factoryOptionsForSession(previousSessionId);
    const next = await this.createRuntime(previousSessionId, queue ? { ...factoryOptions, heldQueue: queue } : factoryOptions);
    const managed = await this.registry.replace(previousSessionId, next);
    if (managed.primary) this.primaryGoalSchedulingReady = true;
    if (this.host.hasSessionWriter(previousSessionId)) await managed.runtime.claimSession(previousSessionId);
    this.businessComposition.recoverGraphs();
    this.businessComposition.scheduleGoals();
    this.host.publishSnapshot(managed.runtime);
    return { snapshot: managed.runtime.getSnapshot(), sequence: this.host.sequence };
  }

  async factoryOptionsForSession(sessionId: string): Promise<RuntimeHostFactoryOptions | undefined> {
    const existing = await this.worktrees.runtimeFactoryOptions(sessionId);
    if (existing) return { ...existing, resourceRegistry: this.resourceRegistry };
    const catalog = await readSessionCatalogRecord(this.host.registration.persistenceRoot, sessionId);
    let sessionFileExists = false;
    try {
      sessionFileExists = (await listSessionFiles(this.host.registration.persistenceRoot)).includes(`${sessionId}.jsonl`);
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
    if (catalog?.isolation !== "worktree") {
      return sessionFileExists
        ? { resourceRegistry: this.resourceRegistry }
        : { sessionId, fresh: true, isolation: "shared", resourceRegistry: this.resourceRegistry };
    }
    return {
      ...(await this.prepareWorktreeSession(sessionId, catalog, !sessionFileExists)),
      resourceRegistry: this.resourceRegistry
    };
  }

  private runtimeMatchesIsolation(runtime: InteractiveRuntimeHandle, isolation: "shared" | "worktree", worktree: Awaited<ReturnType<WorktreeManager["get"]>>): boolean {
    const workspaceRoot = path.resolve(runtime.getSnapshot().info.workspaceRoot);
    if (isolation === "worktree") return worktree !== undefined && workspaceRoot === path.resolve(worktree.worktreePath);
    return workspaceRoot === path.resolve(this.worktrees.repoRoot);
  }
}

function readCancellationReason(value: unknown): AgentTurnCancellationReason {
  if (value === "interrupted" || value === "replaced" || value === "cancelled" || value === "paused" || value === "host_shutdown") return value;
  throw new Error("Cancellation reason must be interrupted, replaced, cancelled, paused, or host_shutdown.");
}

function readGraphEventPageOptions(payload: Record<string, unknown>): { afterSequence?: number; limit?: number } {
  const options: { afterSequence?: number; limit?: number } = {};
  for (const field of ["afterSequence", "limit"] as const) {
    const value = payload[field];
    if (value === undefined) continue;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < (field === "limit" ? 1 : 0) || (field === "limit" && value > 1000)) {
      throw new Error(field === "limit" ? "Graph events limit must be an integer between 1 and 1000." : "Graph events afterSequence must be a non-negative safe integer.");
    }
    options[field] = value;
  }
  return options;
}

function readGoalExpected(value: unknown): SessionGoalExpected | undefined {
  if (value === undefined) return undefined;
  const record = asRecord(value);
  const revision = optionalSafeInteger(record.revision);
  if (revision === undefined) throw new Error("Goal expected revision must be a non-negative safe integer.");
  return { goalId: requiredString(record.goalId, "goalId"), revision };
}

function readGoalTokenBudget(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) throw new Error("Goal token budget must be a positive safe integer.");
  return value;
}

export interface RuntimeHostExecutionOptions { workspaceRoot?: string; sessionRuntimeCacheTarget?: number; resourceRegistry?: RuntimeHostResourceRegistry; }
