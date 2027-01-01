import { assertSupervisionCommand, isGoalControlCommand } from "./supervisionCommand.js";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { createFileConfigStore, type AgentConfigStore } from "../config/store.js";
import type { AgentConfig } from "../config/schema.js";
import { AgentSession, type AgentAttachment } from "../agent/AgentSession.js";
import type { AgentModel } from "../agent/core/types.js";
import type { AgentTurnOutcome, AgentPermissionRequest, AgentPermissionResult } from "../agent/types.js";
import { ModelManager } from "../llm/ModelManager.js";
import type { ToolModelSelectionState } from "../llm/toolModelRequest.js";
import { resolveToolModel, resolveToolModelAlias, resolveToolModelCandidates } from "../llm/toolModel.js";
import { runSkillExtraction } from "../agent/skillExtraction.js";
import { preselectCapabilities } from "../agent/capabilityPreselection.js";
import { SessionRecorder, type SessionEvent } from "../session/recorder.js";
import { readSessionEvents } from "../session/events.js";
import { agentDir, ensureAgentDirs } from "../session/store.js";
import { createToolRegistry, ToolRegistry, type ToolCatalogDefinition } from "../tools/registry.js";
import { getToolExposure, isToolModelVisible } from "../tools/exposure.js";
import { createTodoTool } from "../tools/todo.js";
import { createAskUserQuestionTool } from "../tools/askUserQuestion.js";
import { createProjectHandoffTool, projectHandoffToolName } from "../tools/projectHandoff.js";
import { createProjectWorkTool, projectWorkToolName, type ProjectWorkActions } from "../tools/projectWork.js";
import { listPersonalPreferences, personalPreferencesPrompt } from "./personalPreferences.js";
import { listHandoffProjects } from "./projectHandoff.js";
import { readProjectMainPointer } from "./projectMain.js";
import { UserInputRequests } from "./userInput.js";

import { TodoStore } from "../session/todoStore.js";
import { CheckpointStore } from "../session/checkpointStore.js";
import { PermissionManager } from "../permission/PermissionManager.js";
import { createSkillResourceTool, createSkillTool, type SkillBundle, type SkillDefinition } from "../extensions/skills.js";
import { skillPathsForSelection, skillPromptForSelection } from "../extensions/skills.js";
import type { Tool, ToolRisk, ToolSource } from "../tools/types.js";
import { perfNow, recordPerfPhase } from "../observability/perfTiming.js";
import { loadPlugins, loadPluginsFromRoot } from "../extensions/plugins.js";
import { PluginLifecycleRegistry } from "../extensions/pluginLifecycle.js";
import { redactSecrets } from "../utils/redaction.js";
import type { McpToolHost } from "../extensions/mcp.js";
import { builtinSubagentModel } from "../extensions/coderRuntime.js";
import { createSubagentTool, createTaskStatusTool, createTaskCancelTool, prepareSubagentTask, runSubagentTask as executeSubagentTask, type PreparedSubagentTask, type SubagentOptions } from "../extensions/subagent.js";
import { TaskCommunication } from "./TaskCommunication.js";
import { createPlanTools } from "../extensions/plan.js";
import { createSessionGoalTools } from "../extensions/sessionGoal.js";
import { buildSubagentDefinitionsPrompt, findSubagentDefinition, loadSubagentDefinitions, type SubagentDefinition } from "../extensions/agents.js";
import { createCheckpointEvidenceTool } from "../extensions/checkpointEvidence.js";
import { createToolCounts, formatExtensionReport, type ExtensionSection, type ExtensionStatus } from "../extensions/report.js";
import { createModelSettings, createProviderCredentialPersistence, type ModelSettings } from "../llm/modelFactory.js";
import type { ProviderCredentialPersistence } from "../llm/ProviderRuntime.js";
import {
  SubagentTaskIncompleteError,
  SubagentTaskManager,
  type SubagentTaskRunOptions,
  type SubmittedSubagentTask
} from "./SubagentTaskManager.js";
import { ManagedProcessService, type ManagedProcessLifetime } from "./ManagedProcessService.js";
import { subagentAccessMode } from "./subagentAccess.js";
import { modelReasoningConfig } from "../ai/capabilities.js";
import { attachmentRoot, ensureAttachmentRoot } from "../attachments/store.js";
import { AiRegistry } from "../llm/AiRegistry.js";
import { RuntimeEventAuthority } from "./RuntimeAuthority.js";
import { DurableTaskRunStore, isTaskRunTerminal, type TaskRetrySafety, type TaskRunWithAttempts } from "./TaskRunStore.js";
import { evaluateTaskRetry } from "./TaskRetryPolicy.js";
import { readWorkerAttemptCheckpoint, runTaskClosure, type TaskClosureResult } from "./TaskClosure.js";
import { isSessionWriterConflictError, SessionLeaseStore } from "./SessionLease.js";
import { resolveHeartbeatSessionId, rotateHeartbeatSession } from "./heartbeatSession.js";
import { isPersonalWorkspace, readPersonalMainPointer } from "./personalMain.js";
import { enqueuePersonalNotice } from "./personalNotices.js";
import { personalToolGate } from "./personalPolicy.js";
import { readWorkerSessionCheckpoint } from "./WorkerSession.js";
import { WorktreeManager } from "./host/worktree.js";
import { AutomationStore } from "./AutomationScheduler.js";
import { GoalGraphStore } from "./GoalGraphStore.js";
import { SessionGoalStore } from "./SessionGoalStore.js";
import { recordSessionGoalRequestUsage } from "./sessionGoalUsage.js";
import { CapabilityStore } from "./CapabilityStore.js";
import { RuntimeHostResourceScope, type RuntimeHostResourceRegistry, type RuntimeResourceSnapshot, type RuntimeResourceReadiness } from "./host/resources.js";
import { listEnabledGlobalPlugins, listEnabledProjectPlugins } from "../extensions/pluginRegistry.js";
import { globalPluginRoot } from "../config/paths.js";
import { heartbeatTaskReviewPrompt, HeartbeatNotificationDeduper, HeartbeatScheduler, isHeartbeatQuietOutput, type HeartbeatTaskReviewItem } from "../agent/context/heartbeat.js";
import { createBrowserTools, type BrowserAutomationEndpoint } from "../tools/browser.js";
import { attachDesktopComputerMcp, desktopComputerMcpName } from "../computer/desktopMcp.js";
import { createComputerMcpLease } from "../computer/mcpLease.js";
import { createWebFetchTool } from "../tools/web/fetch.js";
import { createWebSearchTool } from "../tools/web/search.js";
import { ToolExecutionCoordinator } from "../agent/toolExecutionCoordinator.js";
import { sendTelegramOwnerNotification } from "../channels/telegram.js";
import type { AgentSessionEvent, AgentToolEvent } from "../agent/types.js";
import { attachRemoteWorkspaceTools } from "../remoteHosts/runtime.js";
import {
  isTaskVerificationEvidence,
  isTaskVerificationPermissionResult,
  pendingTaskVerificationApproval,
  readTaskDefinition,
  type TaskVerificationContract,
  recoverTaskCheckExecution,
  taskCheckRecoveryToolCallIds,
  taskCheckToolCallId,
  taskVerificationPermissionRequiredReason,
  type TaskCommandExecution,
  type TaskVerificationApproval
} from "./taskVerification.js";

export interface CommandRuntime {
  workspaceRoot: string;
  persistenceRoot: string;
  /** 对话附件的存放目录；没有单独指定时在 persistenceRoot 下。 */
  attachmentRoot?: string;
  config: AgentConfig;
  agent: AgentSession;
  managedProcesses: ManagedProcessService;
  checkpoints: CheckpointStore | undefined;
  mcp: McpToolHost;
  configureMcp(servers?: string[], force?: boolean): Promise<void>;
  runtimeAuthority: RuntimeEventAuthority;
  taskRuns: DurableTaskRunStore;
  automationStore: AutomationStore;
  heartbeat: HeartbeatScheduler;
  resolveToolModelForRun?(signal?: AbortSignal): Promise<ModelManager | undefined>;
  graphs: GoalGraphStore;
  sessionGoals: SessionGoalStore;
  capabilities: CapabilityStore;
  subagents: SubagentTaskManager | undefined;
  taskCommunication?: TaskCommunication;
  isTaskExecuting(taskRunId: string): boolean;
  userInput?: UserInputRequests;
  setUserInputRun?(run?: { sessionId: string; runId: string }): void;
  /** Runtime Host 提供「项目里的事」服务。 */
  setProjectWork?(service: () => ProjectWorkActions): void;
  /** 每轮开始前：这条会话是项目对话或个人助手主对话时提供对应的分派工具，否则收回。 */
  prepareMainConversation?(sessionId: string): Promise<void>;
  setOwnerNotificationSink?(sink: ((notification: string) => Promise<void>) | undefined): void;
  extensionReport(section?: ExtensionSection): string;
  extensionStatus(): ExtensionStatus;
  listSkills(): SkillDefinition[];
  listTools(): RuntimeToolCatalogEntry[];
  refreshSkills(force?: boolean): Promise<void>;
  refreshExtensionTools?(): void;
  setBrowserAutomation?(endpoint?: BrowserAutomationEndpoint): void;
  captureRunResourceSnapshot?(runId: string): void;
  runSkillPaths?(runId: string): string[];
  releaseRunResourceSnapshot?(runId: string): void;
  resourceSnapshot?(): RuntimeResourceReadiness;
  subscribeResourceChanges?(listener: (snapshot: RuntimeResourceSnapshot) => void): () => void;
  listSubagentAgents(): Promise<SubagentDefinition[]>;
  startSubagentTask(task: string, options?: SubagentTaskRunOptions): SubmittedSubagentTask;
  startTaskRun(taskRunId: string, options?: { retrySafety?: TaskRetrySafety }): Promise<{
    task: TaskRunWithAttempts;
    completion: Promise<TaskClosureResult>;
  }>;
  resumeTaskRun(taskRunId: string): Promise<{
    task: TaskRunWithAttempts;
    completion: Promise<TaskClosureResult>;
  }>;
  continueTaskRun(taskRunId: string, message: string, requestId?: string, signal?: AbortSignal): Promise<Record<string, unknown>>;
  canResumeWorkerTask(taskRunId: string): Promise<boolean>;
  pendingTaskResume?(taskRunId: string): { attemptId: string; sessionId: string } | undefined;
  runTaskWithVerification(input: {
    prompt: string;
    attachments?: AgentAttachment[];
    verification: TaskVerificationContract;
    signal?: AbortSignal;
    attemptSignal?: AbortSignal;
    confirmPermission?: (request: AgentPermissionRequest) => Promise<AgentPermissionResult>;
  }): Promise<{
    taskRunId: string;
    closure: TaskClosureResult;
    turnOutcome?: AgentTurnOutcome;
  }>;
  cancelTaskRun(taskRunId: string, reason?: string): TaskRunWithAttempts;
  startPlanDraft(graphId: string, revision: number, signal?: AbortSignal): Promise<unknown>;
  sessionCommand(command: string, input: unknown, scope?: string, revision?: number, signal?: AbortSignal, onEvent?: (event: AgentSessionEvent) => void): Promise<unknown>;
  executeTaskCheck(input: {
    command: string;
    checkId: string;
    contractFingerprint: string;
    cwd?: string;
    timeoutMs?: number;
    taskRunId: string;
    attemptId: string;
    approval?: TaskVerificationApproval;
    signal?: AbortSignal;
  }): Promise<TaskCommandExecution>;
  refreshDailyDiary(dateKey: string, options?: { force?: boolean }): Promise<unknown>;
  hasBackgroundWork(): boolean;
  setSubagentParentRunId(parentRunId?: string, supervision?: boolean): void;
  close(): Promise<void>;
}

export interface RuntimeToolCatalogEntry {
  name: string;
  description: string;
  source: ToolSource;
  risk?: ToolRisk;
  exposure?: ToolCatalogDefinition["exposure"];
  namespace?: ToolCatalogDefinition["namespace"];
  parameters?: ToolCatalogDefinition["parameters"];
  outputSchema?: ToolCatalogDefinition["outputSchema"];
}

const backgroundOwners = new Set<{ start(): void; stop(): void }>();
/** 心跳会话历史（不含系统提示与工具定义）的估算上限，超过后换新会话。 */
const heartbeatHistoryTokenLimit = 16_000;

export interface CommandRuntimeOptions {
  persistenceRoot?: string;
  worktreeRoot?: string;
  processLifetime?: ManagedProcessLifetime;
  configStore?: AgentConfigStore;
  attachmentRoot?: string;
  sessionId?: string;
  resourceScope?: RuntimeHostResourceScope;
  resourceBoot?: "blocking" | "background";
  resourceRegistry?: RuntimeHostResourceRegistry;
  browserAutomation?: BrowserAutomationEndpoint;
}

type CommandRuntimeStartupCleanup = Partial<Record<
  "background" | "subagents" | "heartbeatAgent" | "agent" | "processes" | "recorder" | "resources"
  | "automation" | "graphs" | "sessionGoals" | "capabilities" | "communication" | "taskRuns" | "authority",
  () => unknown
>>;

export async function createCommandRuntime(workspaceRoot: string, options: CommandRuntimeOptions = {}): Promise<CommandRuntime> {
  const cleanup: CommandRuntimeStartupCleanup = {};
  try {
    return await initializeCommandRuntime(workspaceRoot, options, cleanup);
  } catch (error) {
    for (const owner of ["background", "subagents", "heartbeatAgent", "agent", "processes", "recorder", "resources",
      "automation", "graphs", "sessionGoals", "capabilities", "communication", "taskRuns", "authority"] as const) {
      try { await cleanup[owner]?.(); }
      catch {}
    }
    throw error;
  }
}

async function initializeCommandRuntime(
  workspaceRoot: string,
  options: CommandRuntimeOptions,
  cleanup: CommandRuntimeStartupCleanup
): Promise<CommandRuntime> {
  const persistenceRoot = options.persistenceRoot ?? workspaceRoot;
  const projectAttachmentRoot = options.attachmentRoot ?? attachmentRoot(persistenceRoot);
  const configStore = options.configStore ?? createFileConfigStore(persistenceRoot);
  const config = await configStore.load(workspaceRoot);
  const providerCredentials = createProviderCredentialPersistence(configStore, workspaceRoot);
  const resourceScope = options.resourceScope
    ?? options.resourceRegistry?.acquire(workspaceRoot, config)
    ?? new RuntimeHostResourceScope(workspaceRoot, config);
  const ownsResourceScope = options.resourceScope === undefined && options.resourceRegistry === undefined;
  let computerLease = createComputerMcpLease(resourceScope.mcp);
  const boundComputerTools = new WeakMap<Tool, Tool>();
  const bindComputerTool = (tool: Tool): Tool => {
    if (tool.namespace?.name !== desktopComputerMcpName) return tool;
    let bound = boundComputerTools.get(tool);
    if (!bound) {
      bound = { ...tool, resolveExecution: async args => {
        const lease = computerLease;
        lease.signal.throwIfAborted();
        const execution = await tool.resolveExecution(args);
        if ("isError" in execution) return execution;
        return { ...execution, execute: async context => {
          lease.signal.throwIfAborted();
          return await execution.execute({ ...context, computerMcpLeaseId: lease.id,
            signal: context.signal ? AbortSignal.any([context.signal, lease.signal]) : lease.signal });
        } };
      } };
      boundComputerTools.set(tool, bound);
    }
    return bound;
  };
  const releaseSessionResources = async (): Promise<void> => {
    await computerLease.close();
    computerLease = createComputerMcpLease(resourceScope.mcp);
  };
  let goBackend: import("./goBackend/runtimeBackend.js").RuntimeGoBackend | undefined;
  let resourceRelease: Promise<void> | undefined;
  const releaseResourceScope = (): Promise<void> => resourceRelease ??= (async () => {
    const failures: unknown[] = [];
    try { await computerLease.close(); } catch (error) { failures.push(error); }
    try { await goBackend?.close(); } catch (error) { failures.push(error); }
    try {
      if (ownsResourceScope) await resourceScope.close();
      else if (options.resourceRegistry) await options.resourceRegistry.release(resourceScope);
      else resourceScope.release();
    } catch (error) { failures.push(error); }
    if (failures.length) throw new AggregateError(failures, "Runtime extension cleanup failed.");
  })();
  cleanup.resources = releaseResourceScope;
  const runSkillSnapshots = new Map<string, SkillBundle>();
  const skillsForRun = (runId?: string): SkillBundle => runId === undefined
    ? resourceScope.skills
    : runSkillSnapshots.get(runId) ?? resourceScope.skills;
  const resourceBoot = options.resourceBoot ?? (ownsResourceScope ? "blocking" : "background");
  const resourceStart = resourceScope.start();
  const ai = new AiRegistry();
  // 提前并发启动 git 快照探测；ensureAttachmentRoot 内部依赖 ensureAgentDirs，保持串行避免重复检查。
  const checkpointsPromise = config.checkpoints.enabled ? CheckpointStore.open(workspaceRoot) : Promise.resolve(undefined);
  void checkpointsPromise.catch(() => undefined);
  await ensureAgentDirs(persistenceRoot);
  await ensureAttachmentRoot(persistenceRoot);
  const runtimeAuthority = await RuntimeEventAuthority.open(persistenceRoot);
  cleanup.authority = () => runtimeAuthority.close();
  const taskRuns = await DurableTaskRunStore.open(persistenceRoot, runtimeAuthority);
  cleanup.taskRuns = () => taskRuns.close();
  const automationStore = await AutomationStore.open(persistenceRoot, runtimeAuthority);
  cleanup.automation = () => automationStore.close();
  const graphs = await GoalGraphStore.open(persistenceRoot, runtimeAuthority);
  cleanup.graphs = () => graphs.close();
  const sessionGoals = await SessionGoalStore.open(persistenceRoot, runtimeAuthority);
  cleanup.sessionGoals = () => sessionGoals.close();
  const capabilities = await CapabilityStore.open(persistenceRoot, runtimeAuthority);
  cleanup.capabilities = () => capabilities.close();
  const recorder = new SessionRecorder(persistenceRoot, options.sessionId, undefined, runtimeAuthority.asSink());
  cleanup.recorder = () => recorder.close();
  const taskCommunication = new TaskCommunication(taskRuns, recorder.sessionId);
  cleanup.communication = () => taskCommunication.close();
  const managedProcessOptions = {
    workspaceRoot,
    persistenceRoot,
    processLifetime: options.processLifetime
  };
  const managedProcesses = options.resourceRegistry?.createManagedProcesses(managedProcessOptions) ?? new ManagedProcessService(managedProcessOptions);
  cleanup.processes = () => managedProcesses.close();
  const todos = new TodoStore(persistenceRoot, recorder.sessionId);
  const managedProcessesInit = managedProcesses.initialize();
  const todosInit = todos.initialize();
  void todosInit.catch(() => undefined);
  await managedProcessesInit;
  let toolModelSelectionState: ToolModelSelectionState = { unavailableConnections: new Map() };
  let toolModelConfigHash: string | undefined;
  let toolModelConfig = config;
  const selectionStateForConfig = (current: AgentConfig): ToolModelSelectionState => {
    const hash = createHash("sha256").update(JSON.stringify({ toolModel: current.toolModel, toolModelThinking: current.toolModelThinking, providers: current.providers, models: current.models })).digest("hex");
    if (hash !== toolModelConfigHash) toolModelSelectionState = { unavailableConnections: new Map() };
    toolModelConfigHash = hash;
    toolModelConfig = current;
    return toolModelSelectionState;
  };
  const commandScopes = new Map<string, { context: import("../tools/types.js").ToolExecutionContext; goal: ReturnType<AgentSession["currentSessionGoalRequest"]>; controller: AbortController; supervision: boolean; actions: Set<string> }>();
  // 整个运行时共用一个 Go 后端和一个子进程，首次用到时才启动进程。开关关闭时不加载相关代码。
  const goModules = config.goBackend.enabled ? config.goBackend.modules : undefined;
  if (goModules?.workspaceScan || goModules?.searchProjection || goModules?.readPage || goModules?.sessionSummary) {
    const { openRuntimeGoBackend } = await import("./goBackend/runtimeBackend.js");
    goBackend = openRuntimeGoBackend(config.goBackend, path.join(agentDir(persistenceRoot), "logs"));
  }
  const scanWorkspace = goModules?.workspaceScan ? goBackend?.scanWorkspace : undefined;
  const readPage = goModules?.readPage ? goBackend?.readPage : undefined;
  const summarizeSessionFile = goModules?.sessionSummary ? goBackend?.summarizeSessionFile : undefined;
  // 在这个线程里执行：索引 worker 被强制终止时，它起的子进程会留成僵尸进程。
  const projectSearchBatch = goModules?.searchProjection ? goBackend?.projectSearchBatch : undefined;
  const managementTools = new ToolRegistry();
  const toolRegistry = createToolRegistry(
    { workspaceRoot, ignore: config.workspace.ignore, attachmentRoot: projectAttachmentRoot, scanWorkspace, readPage },
    config.web.search,
    managedProcesses,
    config.web.fetch,
    config.sandbox,
    config.web.cookies,
    () => resolveToolModelCandidates(toolModelConfig, providerCredentials),
    options.browserAutomation,
    () => selectionStateForConfig(toolModelConfig),
    (context, args) => {
      if (supervisionRun) assertSupervisionCommand(args.command, args.background);
      if (args.background) return undefined;
      const token = randomUUID();
      const controller = new AbortController();
      const lease = { context, controller, goal: agent?.currentSessionGoalRequest(), supervision: supervisionRun, actions: new Set<string>() };
      commandScopes.set(token, lease);
      return {
        env: { BINY_AGENT_SESSION_ID: context.sessionId ?? agent?.getInfo().sessionId ?? recorder.sessionId, BINY_AGENT_CONTEXT: token },
        resultMetadata: () => ({ goalControlOnly: isGoalControlCommand(args.command) && lease.actions.size > 0 && [...lease.actions].every(action => action === "GoalGet" || action === "GoalUpdate") ? true : undefined }),
        dispose: () => { commandScopes.delete(token); controller.abort(new Error("Foreground command has ended.")); }
      };
    },
    async () => (await configStore.load(workspaceRoot)).agent.rtkEnabled
  );
  // 远程项目：本机目录只放会话与设置，文件与命令工具改道到绑定的 SSH 主机；后台进程与管理工具不支持远端。
  const remoteWorkspace = await attachRemoteWorkspaceTools(toolRegistry, { workspaceRoot, ignore: config.workspace.ignore, attachmentRoot: projectAttachmentRoot });
  // 会话和子代理按编辑模式重建 Read 时用。远程项目不交给 Go：那里的文件不在本机。
  const sessionReadPage = remoteWorkspace ? undefined : readPage;
  const browserToolNames = ["BrowserRead", "BrowserOpen", "BrowserListEnvironments", "BrowserListProfiles", "BrowserProfileHistory", "BrowserReadDom", "BrowserDOMSnapshot", "BrowserDOMAction", "BrowserLocatorRead", "BrowserLocatorAction", "BrowserCUA", "BrowserScreenshot", "BrowserTabFloat", "BrowserClick", "BrowserType", "BrowserPress", "BrowserWait", "BrowserBack", "BrowserForward", "BrowserReload", "BrowserClose", "BrowserScroll", "BrowserSelectOption", "BrowserSetChecked", "BrowserViewport", "BrowserEval", "BrowserCDP", "BrowserDialogStatus", "BrowserDialogRespond", "BrowserDialogAutoReply", "BrowserClipboardRead", "BrowserClipboardWrite", "BrowserUpload", "BrowserDownload", "BrowserExport", "ComputerLaunch", "ComputerMirror", "ComputerList", "ComputerObserve", "ComputerAction", "ComputerSequence"];
  let registeredMcpTools: string[] = [];
  let browserAutomationAttached = false;
  const setBrowserAutomation = (endpoint?: BrowserAutomationEndpoint): void => {
    const detachComputer = browserAutomationAttached && endpoint === undefined;
    browserAutomationAttached = endpoint !== undefined;
    for (const name of [...browserToolNames, "WebSearch", "WebFetch"]) toolRegistry.unregister(name);
    registeredMcpTools = registeredMcpTools.filter(name => !browserToolNames.includes(name));
    if (endpoint) {
      void attachDesktopComputerMcp(resourceScope.mcp, endpoint).catch(() => undefined);
      for (const tool of resourceScope.mcp.createTools().filter(tool => tool.namespace?.name === desktopComputerMcpName)) {
        toolRegistry.registerMcpTool(bindComputerTool(tool));
        registeredMcpTools.push(tool.name);
      }
      for (const tool of createBrowserTools(endpoint, { workspaceRoot, ignore: config.workspace.ignore })) toolRegistry.registerBuiltinTool(tool);
      toolRegistry.registerBuiltinTool(createWebSearchTool(config.web.search, config.web.cookies, endpoint));
    } else if (detachComputer) void resourceScope.mcp.detachLocalServer(desktopComputerMcpName).catch(() => undefined);
    if (endpoint || config.web.fetch.enabled !== false) {
      toolRegistry.registerBuiltinTool(createWebFetchTool(config.web.fetch, config.web.cookies, {
        browser: endpoint,
        visibleBrowsing: config.web.search.visibleBrowsing
      }));
    }
  };
  setBrowserAutomation(options.browserAutomation);
  const [checkpoints] = await Promise.all([checkpointsPromise, todosInit]);
  managementTools.registerBuiltinTool(createTodoTool(todos));
  const userInput = new UserInputRequests();
  const permissionManager = new PermissionManager({ ...config.permission, source: "global config.json + project .biny/settings.json" });
  const mcpHost = resourceScope.mcp;
  let agent: AgentSession | undefined = undefined;
  let modelManager: ModelManager | undefined = undefined;
  let subagentParentRunId: string | undefined;
  let supervisionRun = false;
  const currentSkillBundle = (): SkillBundle => subagentParentRunId === undefined
    ? resourceScope.skills
    : skillsForRun(subagentParentRunId);
  let subagentDefinitions: SubagentDefinition[] = [];
  const durableSubagentBindings = new Map<string, {
    taskRunId: string;
    attemptId: string;
    completedStatus: "completed" | "verifying";
  }>();
  const taskCheckPromises = new Map<string, { taskRunId: string; completion: Promise<TaskCommandExecution> }>();
  const durableTaskPromises = new Map<string, Promise<TaskClosureResult>>();
  const durableTaskControllers = new Map<string, AbortController>();
  const workerContinuations = new Map<string, PreparedSubagentTask>();
  const workerGoalBindings = new Map<string, { parentSessionId: string; parentRunId: string; sessionGoalId?: string; communication: boolean }>();
  const workerResumeAdmissions = new Map<string, {
    attemptId: string; sessionId?: string; controller: AbortController;
    promise: ReturnType<CommandRuntime["resumeTaskRun"]>;
  }>();
  let closing = false;
  let startTaskRun: CommandRuntime["startTaskRun"] = async () => {
    throw new Error("TaskRun execution is not initialized.");
  };
  let resumeTaskRun: CommandRuntime["resumeTaskRun"] = async () => {
    throw new Error("TaskRun resume is not initialized.");
  };
  let runTaskWithVerification: CommandRuntime["runTaskWithVerification"] = async () => {
    throw new Error("Verified one-shot task execution is not initialized.");
  };
  let cancelTaskRun: CommandRuntime["cancelTaskRun"] = () => {
    throw new Error("TaskRun cancellation is not initialized.");
  };
  const refreshExtensionTools = (): void => {
    const previous = new Set(registeredMcpTools);
    const registered = new Map(toolRegistry.listEntries().map((entry) => [entry.tool.name, entry]));
    registeredMcpTools = [];
    for (const tool of [...resourceScope.createTools().map(bindComputerTool), ...resourceScope.createResourceTools()]) {
      const existing = registered.get(tool.name);
      if (previous.has(tool.name) && existing?.source === "mcp") {
        previous.delete(tool.name);
        if (existing.tool === tool) {
          registeredMcpTools.push(tool.name);
          continue;
        }
        toolRegistry.unregister(tool.name);
      }
      try {
        toolRegistry.registerMcpTool(tool);
        registeredMcpTools.push(tool.name);
        try {
          capabilities.ensureHostCapability(`host:mcp:${tool.name}`, tool.parameters);
        } catch {}
      } catch {}
    }
    for (const name of previous) {
      if (registered.get(name)?.source === "mcp") toolRegistry.unregister(name);
    }
  };
  const loadAgentDefinitions = (): Promise<SubagentDefinition[]> => loadSubagentDefinitions({
    workspaceRoot,
    projectPaths: config.extensions.subagent.agentPaths
  });
  const taskWorktrees = new WorktreeManager(options.worktreeRoot ?? workspaceRoot, persistenceRoot);
  const taskWorktreeId = (taskRunId: string): string => `task-${createHash("sha256").update(taskRunId).digest("hex").slice(0, 40)}`;
  const taskWorkspace = async (taskRunId: string, create: boolean): Promise<string> => {
    const id = taskWorktreeId(taskRunId);
    const registered = await taskWorktrees.get(id);
    if (registered) return (await taskWorktrees.ensure(id, { taskRunId, sourceRoot: workspaceRoot })).worktreePath;
    const task = taskRuns.get(taskRunId);
    if (!task) throw new Error(`TaskRun ${taskRunId} does not exist.`);
    const priorRoot = task.attempts.map(attempt => readWorkerAttemptCheckpoint(attempt.artifacts)?.workspaceRoot).find(root => root !== undefined);
    if (priorRoot !== undefined) {
      if (priorRoot !== workspaceRoot) throw new Error("The original task worktree registration is missing; its execution was not recreated.");
      return workspaceRoot;
    }
    const definition = readTaskDefinition(task.task);
    const named = definition.agent ? findSubagentDefinition(await loadAgentDefinitions(), definition.agent) : undefined;
    if ((definition.isolation ?? named?.isolation) !== "worktree") return workspaceRoot;
    if (!create) throw new Error("The isolated task has no registered worktree; its execution was not recreated.");
    return (await taskWorktrees.ensure(id, { taskRunId, sourceRoot: workspaceRoot })).worktreePath;
  };
  const taskWorkerOptions = async (taskRunId: string, create: boolean): Promise<SubagentOptions> => {
    const root = await taskWorkspace(taskRunId, create);
    if (root === workspaceRoot) return subagentOptions;
    return { ...subagentOptions, workspaceRoot: root,
      toolRegistry: createToolRegistry({ workspaceRoot: root, ignore: config.workspace.ignore, attachmentRoot: projectAttachmentRoot, scanWorkspace, readPage },
        config.web.search, managedProcesses, config.web.fetch, config.sandbox, config.web.cookies) };
  };
  const taskWorktreeReport = async (taskRunId: string) => {
    const record = (await taskWorktrees.status(taskWorktreeId(taskRunId)))[0];
    return record ? { sessionId: record.sessionId, path: record.worktreePath, branch: record.branch, baseCommit: record.baseCommit,
      exists: record.exists, dirty: record.dirty, cleanupError: record.cleanupError } : undefined;
  };
  const subagentOptions: SubagentOptions = {
    workspaceRoot,
    permissionManager,
    config,
    getModelSettings: (modelAlias?: string) => subagentModelSettings(config, requireModelManager(modelManager), providerCredentials, modelAlias),
    loadAgentDefinitions,
    toolRegistry,
    readPage: sessionReadPage,
    onUsage: async (usage, operation, modelAlias) => agent?.observeModelUsage(usage, operation, modelAlias),
    onRequestMetrics: async (metrics) => recordSessionGoalRequestUsage(sessionGoals, metrics),
    goalBudgetStopped: (context) => {
      if (!context?.sessionId || !context.sessionGoalId) return false;
      const goal = sessionGoals.get(context.sessionId);
      return goal?.goalId === context.sessionGoalId && (goal.status === "budget_limited"
        || Boolean(goal.tokenBudget !== undefined && (!goal.usageKnown
          || (goal.status === "paused" && goal.tokensUsed >= goal.tokenBudget))));
    },
    communication: taskCommunication,
    cancelTask: (taskRunId, reason) => cancelTaskRun(taskRunId, reason),
    // 个人助手派出的后台任务按用户在设置里定的后台规则执行；其它工作区没有这份设置，不受影响。
    toolGate: async (toolName, capability, args) => await personalToolGate(persistenceRoot, toolName, capability, args),
    runTask: async (input, context) => {
      const sessionId = context.sessionId ?? recorder.sessionId;
      const taskRunId = `agent-task:${sessionId}:${context.toolCallId}`;
      const named = input.agent ? findSubagentDefinition(await loadAgentDefinitions(), input.agent) : undefined;
      taskRuns.create({
        taskRunId,
        sessionId,
        parentRunId: context.runId ?? subagentParentRunId,
        task: {
          prompt: input.task,
          name: input.name,
          description: input.description,
          constraints: input.constraints,
          communication: true,
          notifyParent: input.background === true,
          agent: input.agent,
          isolation: input.isolation ?? named?.isolation,
          verification: input.verification
        }
      });
      const abort = (): void => {
        try { cancelTaskRun(taskRunId, "Parent Agent run was cancelled."); } catch {}
      };
      context.signal?.addEventListener("abort", abort, { once: true });
      const unsubscribe = subagentTaskManager?.subscribe((snapshot) => {
        const binding = durableSubagentBindings.get(snapshot.taskId);
        if (snapshot.taskId !== taskRunId && binding?.taskRunId !== taskRunId) return;
        context.onUpdate?.({ kind: "status", customKind: "subagent", customData: {
          taskId: taskRunId, status: snapshot.status, agent: snapshot.agent
        } });
      });
      let detached = false;
      try {
        context.signal?.throwIfAborted();
        const started = await startTaskRun(taskRunId);
        if (input.background) {
          void started.completion.finally(() => context.signal?.removeEventListener("abort", abort)).catch(() => undefined);
          detached = true;
          return { ...taskRunToolResult(taskRuns.get(taskRunId)), worktree: await taskWorktreeReport(taskRunId) };
        }
        const result = await started.completion;
        return { ...taskRunToolResult(taskRuns.get(taskRunId), result), worktree: await taskWorktreeReport(taskRunId) };
      } finally {
        unsubscribe?.();
        if (!detached) context.signal?.removeEventListener("abort", abort);
      }
    },
    readTaskResult: async (input, context) => {
      const sessionId = context.sessionId ?? recorder.sessionId;
      const task = await taskCommunication.wait(input.taskRunId, input.waitMs, input.afterRevision, context.signal, sessionId);
      return { ...taskRunToolResult(task), worktree: await taskWorktreeReport(input.taskRunId), messages: taskCommunication.messages(input.taskRunId, sessionId).slice(-4).map((message) => ({ ...message, content: message.content.slice(0, 1000) })) };
    }
  };
  const subagentTaskManager = config.extensions.subagent.enabled
    ? new SubagentTaskManager({
      maxConcurrentSubagents: config.extensions.subagent.maxConcurrentSubagents,
      maxPendingSubagents: config.extensions.subagent.maxPendingSubagents,
      timeoutMs: config.extensions.subagent.timeoutMs,
      onSnapshot: (snapshot, output) => {
        if (snapshot.status === "queued" && !workerGoalBindings.has(snapshot.taskId)) {
          const binding = durableSubagentBindings.get(snapshot.taskId);
          const admittedTask = taskRuns.get(binding?.taskRunId ?? snapshot.taskId);
          const parentSessionId = admittedTask?.sessionId ?? agent?.getInfo().sessionId ?? recorder.sessionId;
          const goal = sessionGoals.get(parentSessionId);
          workerGoalBindings.set(snapshot.taskId, { parentSessionId, parentRunId: snapshot.parentRunId, sessionGoalId: goal?.status === "active" ? goal.goalId : undefined,
            communication: admittedTask?.sessionId === recorder.sessionId });
        }
        taskRuns.syncSubagentSnapshot(snapshot, durableSubagentBindings.get(snapshot.taskId)
          ?? { sessionId: workerGoalBindings.get(snapshot.taskId)?.parentSessionId }, output);
        taskCommunication.notify(durableSubagentBindings.get(snapshot.taskId)?.taskRunId ?? snapshot.taskId);
        if (snapshot.status !== "queued" && snapshot.status !== "running") workerGoalBindings.delete(snapshot.taskId);
      },
      persistCompletion: async (snapshot, output) => {
        taskRuns.syncSubagentSnapshot(snapshot, durableSubagentBindings.get(snapshot.taskId)
          ?? { sessionId: workerGoalBindings.get(snapshot.taskId)?.parentSessionId }, output);
        taskCommunication.notify(durableSubagentBindings.get(snapshot.taskId)?.taskRunId ?? snapshot.taskId);
        if (!durableSubagentBindings.has(snapshot.taskId)) await taskWorktrees.releaseUnchangedTask(taskWorktreeId(snapshot.taskId));
      },
      execute: async (task, context) => {
        const prepared = workerContinuations.get(context.taskId);
        if (prepared) return await prepared.run(context.signal);
        const binding = durableSubagentBindings.get(context.taskId);
        const durable = taskRuns.get(binding?.taskRunId ?? context.taskId);
        const attempt = durable?.attempts.at(-1);
        const communication = workerGoalBindings.get(context.taskId)?.communication ?? (durable?.sessionId === recorder.sessionId);
        if (durable && attempt && durable.status === "running") {
          const artifacts = attempt.artifacts as Record<string, unknown> | undefined;
          taskRuns.transition(durable.taskRunId, "running", { attemptId: attempt.attemptId, artifacts: {
            ...artifacts, workerExecution: { ...readWorkerAttemptCheckpoint(artifacts), prompt: task, accessMode: context.accessMode, agent: context.agent,
              communication }
          } });
        }
        const workerOptions = durable ? await taskWorkerOptions(durable.taskRunId, true) : subagentOptions;
        context.signal.throwIfAborted();
        return await executeSubagentTask(workerOptions, task, context.signal, context.accessMode, context.agent, {
          persistenceRoot, taskId: attempt?.attemptId ?? context.taskId,
          parentRunId: workerGoalBindings.get(context.taskId)?.parentRunId,
          sessionGoalId: workerGoalBindings.get(context.taskId)?.sessionGoalId,
          parentSessionId: durable?.sessionId ?? workerGoalBindings.get(context.taskId)?.parentSessionId,
          runtimeEventSink: { appendSessionEvent: (event) => {
            runtimeAuthority.appendSessionEvent(event);
            if (durable) taskCommunication.notify(durable.taskRunId);
          } },
          communication: communication && durable && attempt ? taskCommunication.worker(durable.taskRunId, attempt.attemptId) : undefined
        });
      }
    })
    : undefined;
  if (subagentTaskManager) cleanup.subagents = () => subagentTaskManager.close();
  const loadedPlugins: string[] = [];
  const pluginLifecycle = new PluginLifecycleRegistry((pluginPath, phase, error) => {
    const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    console.warn(`[biny] Plugin ${pluginPath} ${phase} failed: ${redactSecrets(detail).slice(0, 500)}`);
  });
  if (resourceBoot === "blocking") await resourceStart;
  toolRegistry.registerUserTool(createSkillTool(currentSkillBundle, async (force) => {
    await resourceScope.refreshSkills(force);
    if (subagentParentRunId !== undefined) runSkillSnapshots.set(subagentParentRunId, structuredClone(resourceScope.skills));
  }));
  toolRegistry.registerHostReadQuery(createSkillResourceTool(currentSkillBundle), "read_skill_resource");
  refreshExtensionTools();
  const pluginsPerfStartedAt = perfNow();
  const [managedPlugins, managedGlobalPlugins, initialSubagentDefinitions] = await Promise.all([
    listEnabledProjectPlugins(workspaceRoot).catch((error: unknown) => {
      loadedPlugins.push(`managed plugins (failed: ${error instanceof Error ? error.message : String(error)})`);
      return [];
    }),
    listEnabledGlobalPlugins().catch((error: unknown) => {
      loadedPlugins.push(`global managed plugins (failed: ${error instanceof Error ? error.message : String(error)})`);
      return [];
    }),
    config.extensions.subagent.enabled ? loadAgentDefinitions() : Promise.resolve([] as SubagentDefinition[])
  ]);
  for (const plugin of [...config.extensions.plugins, ...managedPlugins]) {
    const label = typeof plugin === "string" ? plugin : plugin.path;
    try {
      loadedPlugins.push(...await loadPlugins(
        workspaceRoot, [plugin], config, toolRegistry, ai, pluginLifecycle
      ));
    } catch (error) {
      loadedPlugins.push(`${label} (failed: ${error instanceof Error ? error.message : String(error)})`);
    }
  }
  const globalPluginPaths = [...config.extensions.globalPlugins, ...managedGlobalPlugins];
  if (globalPluginPaths.length) {
    try {
      loadedPlugins.push(...await loadPluginsFromRoot(
        workspaceRoot, globalPluginRoot(), globalPluginPaths, config, toolRegistry, ai, pluginLifecycle
      ));
    } catch (error) {
      loadedPlugins.push(`global plugins (failed: ${error instanceof Error ? error.message : String(error)})`);
    }
  }
  recordPerfPhase("host.loadPlugins", pluginsPerfStartedAt, { count: loadedPlugins.length }, workspaceRoot);
  const modelManagerPerfStartedAt = perfNow();
  modelManager = await ModelManager.create(workspaceRoot, config, configStore, ai);
  recordPerfPhase("host.modelManagerCreate", modelManagerPerfStartedAt, undefined, workspaceRoot);
  if (config.extensions.subagent.enabled) {
    toolRegistry.registerSubagentTool(createSubagentTool(subagentOptions));
    toolRegistry.registerHostReadQuery(createTaskStatusTool(subagentOptions), "TaskStatus");
    managementTools.registerSubagentTool(createTaskCancelTool(subagentOptions));
    for (const tool of createPlanTools({
      graphs,
      taskRuns,
      stopGraph: (graphId, reason) => {
        const current = graphs.inspectGraph(graphId);
        const activeTaskRunIds = current.nodes.flatMap((node) => node.status === "running" && node.taskRunId !== undefined ? [node.taskRunId] : []);
        const cancelled = graphs.cancelGraph(graphId);
        for (const taskRunId of activeTaskRunIds) {
          const task = taskRuns.get(taskRunId);
          if (!task || isTaskRunTerminal(task.status)) continue;
          try { cancelTaskRun(taskRunId, reason ?? "Supervised plan stopped."); } catch {}
        }
        return cancelled;
      }
    })) {
      if (tool.name === "PlanStatus") managementTools.registerHostReadQuery(tool, "PlanStatus");
      else managementTools.registerSubagentTool(tool);
    }
    subagentDefinitions = initialSubagentDefinitions;
  }
  toolRegistry.registerBuiltinTool(createCheckpointEvidenceTool(async (args, signal) => {
    if (!agent) throw new Error("Session is unavailable.");
    return await agent.readCheckpointEvidence(args, signal);
  }));
  for (const entry of toolRegistry.listEntries()) {
    if (entry.source !== "mcp" && entry.source !== "plugin") continue;
    try {
      capabilities.ensureHostCapability(`host:${entry.source}:${entry.tool.name}`, entry.tool.parameters);
    } catch {}
  }
  agent = new AgentSession({
    releaseSessionResources,
    projectSearchBatch,
    summarizeSessionFile,
    readPage: sessionReadPage,
    workspaceRoot,
    persistenceRoot,
    configStore,
    config,
    model: undefined,
    modelManager,
    toolRegistry,
    permissionManager,
    recorder,
    skillPrompt: (selection, runId) => skillPromptForSelection(skillsForRun(runId), selection),
    extractSkill: async ({ messageId, events, minToolCalls, onNotice, onAnalyzed }) => await runSkillExtraction({
      messageId,
      events,
      minToolCalls,
      onNotice,
      onAnalyzed,
      installedSkills: resourceScope.skills.skills,
      model: resolveToolModel(config, providerCredentials),
      refreshSkills: () => resourceScope.refreshSkills(true)
    }),
    subagentPrompt: buildSubagentDefinitionsPrompt(subagentDefinitions),
    workspacePrompt: remoteWorkspace?.prompt,
    skillPaths: (selection, runId) => skillPathsForSelection(skillsForRun(runId), selection),
    selectCapabilities: async (input, runId) => {
      return await preselectCapabilities({
        ...input, models: resolveToolModelCandidates(input.config, providerCredentials),
        tools: toolRegistry.listEntries().map(({ source, tool }) => ({ ...tool, source })).filter(isToolModelVisible), skills: skillsForRun(runId).skills,
        selectionState: selectionStateForConfig(input.config)
      });
    },
    prepareToolDiscovery: async (query, signal) => {
      const result = await resourceScope.waitForMcpDiscovery({ query, signal });
      refreshExtensionTools();
      return { pending: result.pending, timedOut: result.timedOut };
    },
    mcpPrompt: () => mcpHost.instructionsPrompt(),
    memoryServers: mcpHost,
    todoStore: todos,
    sessionGoals,
    taskCommunication,
    createCheckpoint: checkpoints ? async (label) => await checkpoints.create(label) : undefined,
    attachmentRoot: projectAttachmentRoot,
    runtimeEventSink: runtimeAuthority.asSink(),
    capabilities,
    pluginLifecycle
  });
  const initializedAgent = agent;
  cleanup.agent = async () => {
    await initializedAgent.close();
    cleanup.recorder = undefined;
  };
  await agent.initialize();
  if (!agent) throw new Error("Failed to initialize Biny agent runtime.");

  const heartbeatNotificationDeduper = new HeartbeatNotificationDeduper();
  /** 最近一次非 quiet 的心跳结论；换到新会话后放进首轮提示，避免重复提醒同一件事。 */
  let lastHeartbeatReport: string | undefined;
  let heartbeatCarryover: string | undefined;
  const runModelManager = async (currentConfig: AgentConfig, alias: string, signal?: AbortSignal): Promise<ModelManager> => {
    signal?.throwIfAborted();
    const cloned = structuredClone(currentConfig);
    if (!cloned.models[alias]) {
      const slash = alias.indexOf("/");
      if (slash > 0) cloned.models[alias] = { provider: alias.slice(0, slash), model: alias.slice(slash + 1) };
    }
    const manager = await ModelManager.create(workspaceRoot, { ...cloned, defaultModel: alias }, configStore, ai);
    try { signal?.throwIfAborted(); }
    catch (error) { await manager.close(); throw error; }
    return manager;
  };
  let ownerNotificationSink: ((notification: string) => Promise<void>) | undefined;
  let projectWork: (() => ProjectWorkActions) | undefined;
  let heartbeatRun: Promise<void> | undefined;
  const initializeHeartbeatAgent = async (model: AgentModel, heartbeatConfig: AgentConfig, sessionId: string): Promise<{ session: AgentSession; communication: TaskCommunication }> => {
    const heartbeatRecorder = new SessionRecorder(persistenceRoot, sessionId, undefined, runtimeAuthority.asSink());
    const heartbeatCommunication = new TaskCommunication(taskRuns, heartbeatRecorder.sessionId);
    let session: AgentSession | undefined;
    try {
      session = new AgentSession({
        projectSearchBatch,
        summarizeSessionFile,
        readPage: sessionReadPage,
        workspaceRoot,
        persistenceRoot,
        configStore,
        config: heartbeatConfig,
        model,
        toolRegistry,
        permissionManager: new PermissionManager({ ...heartbeatConfig.permission, source: "heartbeat config" }),
        recorder: heartbeatRecorder,
        skillPrompt: (selection, runId) => skillPromptForSelection(skillsForRun(runId), selection),
        subagentPrompt: buildSubagentDefinitionsPrompt(subagentDefinitions),
        workspacePrompt: remoteWorkspace?.prompt,
        skillPaths: (selection, runId) => skillPathsForSelection(skillsForRun(runId), selection),
        selectCapabilities: async (input, runId) => await preselectCapabilities({
          ...input,
          models: resolveToolModelCandidates(input.config, providerCredentials),
          tools: toolRegistry.listEntries().map(({ source, tool }) => ({ ...tool, source })).filter(isToolModelVisible),
          skills: skillsForRun(runId).skills,
          selectionState: selectionStateForConfig(input.config)
        }),
        prepareToolDiscovery: async (query, signal) => {
          const result = await resourceScope.waitForMcpDiscovery({ query, signal });
          refreshExtensionTools();
          return { pending: result.pending, timedOut: result.timedOut };
        },
        mcpPrompt: () => mcpHost.instructionsPrompt(),
        memoryServers: mcpHost,
        todoStore: new TodoStore(persistenceRoot, sessionId),
        sessionGoals,
        taskCommunication: heartbeatCommunication,
        createCheckpoint: checkpoints ? async (label) => await checkpoints.create(label) : undefined,
        attachmentRoot: projectAttachmentRoot,
        runtimeEventSink: runtimeAuthority.asSink(),
        capabilities,
        pluginLifecycle
      });
      await session.initialize();
      if (!heartbeatRecorder.isUnrecordedDraft()) await session.resume(sessionId);
      return { session, communication: heartbeatCommunication };
    } catch (error) {
      try {
        if (session) await session.close();
        else await heartbeatRecorder.close();
      } finally {
        heartbeatCommunication.close();
      }
      throw error;
    }
  };
  cleanup.heartbeatAgent = async () => {
    await heartbeatRun?.catch(() => undefined);
  };
  const heartbeat = new HeartbeatScheduler({
    configDir: undefined,
    enabled: config.heartbeat.enabled,
    schedule: {
      intervalMinutes: config.heartbeat.intervalMinutes,
      activeHoursStart: config.heartbeat.activeHoursStart,
      activeHoursEnd: config.heartbeat.activeHoursEnd,
      timezone: config.heartbeat.timezone
    },
    companion: async () => (await configStore.load(workspaceRoot)).chat.companionEnabled,
    run: async (prompt, signal) => {
      const run = (async () => {
        const leases = await SessionLeaseStore.open(persistenceRoot);
        let active: Awaited<ReturnType<typeof initializeHeartbeatAgent>> | undefined;
        const models: ModelManager[] = [];
        try {
          signal.throwIfAborted();
          leases.acquire("heartbeat-background");
          const sessionId = await resolveHeartbeatSessionId(persistenceRoot);
          leases.acquire(sessionId);
          const taskReview = await buildHeartbeatTaskReview(persistenceRoot, agent.getSessionRecorder().sessionId, sessionGoals, graphs, taskRuns);
          const preferences = await isPersonalWorkspace(persistenceRoot).catch(() => false) ? personalPreferencesPrompt(await listPersonalPreferences().catch(() => [])) : "";
          const basePrompt = [prompt, taskReview, preferences].filter(Boolean).join("\n\n");
          const heartbeatPrompt = heartbeatCarryover
            ? `${basePrompt}\n\nPREVIOUS HEARTBEAT REPORT (earlier heartbeat history was archived):\n${heartbeatCarryover}`
            : basePrompt;
          const diary = /(?:DAILY DIARY TIME|MISSED DIARY CATCH-UP)/u.test(basePrompt);
          const currentConfig = await configStore.load(workspaceRoot);
          const alias = (!diary ? resolveToolModelAlias(currentConfig) : undefined) ?? currentConfig.defaultModel;
          const model = await runModelManager(currentConfig, alias, signal);
          models.push(model);
          signal.throwIfAborted();
          active = await initializeHeartbeatAgent(model.getModel(), currentConfig, sessionId);
          const { session } = active;
          signal.throwIfAborted();
          const runWithModel = async (selectedModel: typeof model) => await session.runTask(heartbeatPrompt, {
            abortSignal: signal,
            runId: randomUUID(),
            turnId: randomUUID(),
            emotionAnalysis: false,
            source: "heartbeat",
            modelOverride: selectedModel
          });
          let outcome = await runWithModel(model);
          if (!diary && outcome.status === "failed" && outcome.steps === 0) {
            const primaryModel = await runModelManager(currentConfig, currentConfig.defaultModel, signal);
            models.push(primaryModel);
            if (model.getModel().provider !== primaryModel.getModel().provider || model.getModel().modelId !== primaryModel.getModel().modelId) {
              outcome = await runWithModel(primaryModel);
            }
          }
          if (outcome.status !== "completed") throw new Error(outcome.error ?? "Heartbeat did not complete.");
          heartbeatCarryover = undefined;
          const heartbeatNotification = isHeartbeatQuietOutput(outcome.output) ? undefined : outcome.notification;
          if (heartbeatNotification) lastHeartbeatReport = heartbeatNotification.slice(0, 2_000);
          if (heartbeatNotification && heartbeatNotificationDeduper.shouldSend(heartbeatNotification)) {
            // 个人助手工作区的 Host 先把结论排进主对话；Telegram 仍照常尝试，两路任一送达即算已送达。
            let delivered = false;
            if (await isPersonalWorkspace(persistenceRoot).catch(() => false)) {
              try {
                await enqueuePersonalNotice({ key: `heartbeat:${randomUUID()}`, kind: "heartbeat", title: "心跳", content: heartbeatNotification,
                  why: "Biny 例行检查时发现的。" });
                delivered = true;
              } catch (error) { console.warn(`[biny] Heartbeat note for the personal assistant failed: ${redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 500)}`); }
            }
            try {
              if (ownerNotificationSink) await ownerNotificationSink(heartbeatNotification);
              else if (!await sendTelegramOwnerNotification(heartbeatNotification)) throw new Error("Telegram owner notification is not configured.");
              delivered = true;
            }
            catch (error) {
              if (!delivered) console.warn(`[biny] Telegram heartbeat notification failed: ${redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 500)}`);
            }
            if (delivered) heartbeatNotificationDeduper.recordDelivered(heartbeatNotification);
          }
          // 心跳间隔长于缓存有效期，每次都冷发整段历史；历史超过上限就换新会话，只带上最近结论。
          // 换绑失败只是继续沿用旧会话，不能把已完成的巡检记成失败。
          if (((await session.contextStatus()).budget.breakdown?.messages ?? 0) > heartbeatHistoryTokenLimit) {
            try {
              await rotateHeartbeatSession(persistenceRoot);
              heartbeatCarryover = lastHeartbeatReport;
            } catch (error) { console.warn(`[biny] Heartbeat session rotation failed: ${redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 500)}`); }
          }
        } finally {
          try {
            await active?.session.close();
          } finally {
            active?.communication.close();
            try { await Promise.all(models.map(model => model.close())); }
            finally { leases.close(); }
          }
        }
      })();
      heartbeatRun = run;
      try { await run; }
      finally { if (heartbeatRun === run) heartbeatRun = undefined; }
    }
  });
  const backgroundOwner = {
    start: (): void => { heartbeat.start(); },
    stop: (): void => { heartbeat.stop(); }
  };
  backgroundOwners.add(backgroundOwner);
  cleanup.background = () => {
    const wasOwner = backgroundOwners.values().next().value === backgroundOwner;
    try { backgroundOwner.stop(); }
    finally {
      backgroundOwners.delete(backgroundOwner);
      if (wasOwner) backgroundOwners.values().next().value?.start();
    }
  };
  if (backgroundOwners.size === 1) backgroundOwner.start();

  const extensionStatus = (): ExtensionStatus => ({
    mcp: mcpHost.listServers(),
    skills: [...resourceScope.skills.skills],
    skillWarnings: [...resourceScope.skills.warnings],
    plugins: [...loadedPlugins],
    subagent: { ...config.extensions.subagent, agents: [...subagentDefinitions] },
    toolScheduling: {
      maxConcurrentTools: config.agent.maxConcurrentTools,
      maxQueuedToolCalls: config.agent.maxQueuedToolCalls
    },
    toolCounts: createToolCounts(toolRegistry.listEntries())
  });

  const assertTaskOwner = (task: TaskRunWithAttempts | undefined): void => {
    const sessionId = agent.getInfo().sessionId;
    if (task?.sessionId !== undefined && task.sessionId !== sessionId) {
      throw new Error(`TaskRun ${task.taskRunId} belongs to session ${task.sessionId}, not ${sessionId}.`);
    }
  };

  const startSubagentTask = (task: string, taskOptions?: SubagentTaskRunOptions): SubmittedSubagentTask => {
    if (!config.extensions.subagent.enabled) throw new Error("Subagent extension is disabled in config.json.");
    if (!subagentTaskManager) throw new Error("Subagent runtime is unavailable.");
    const taskId = taskOptions?.taskId ?? randomUUID();
    const auditCallId = workerContinuations.has(taskId) ? randomUUID() : taskId;
    agent.recordHostedUserMessage(task);
    const sequence = agent.recordHostedToolCall("Task", taskOptions?.agent ? { task, agent: taskOptions.agent } : { task }, auditCallId);
    let submitted: SubmittedSubagentTask;
    try {
      taskOptions?.signal?.throwIfAborted();
      const effectiveTaskRunId = taskOptions?.taskRunId && taskOptions.attemptId ? taskOptions.taskRunId : taskId;
      assertTaskOwner(taskRuns.get(effectiveTaskRunId));
      if (taskOptions?.taskRunId && taskOptions.attemptId) {
        durableSubagentBindings.set(taskId, {
          taskRunId: taskOptions.taskRunId,
          attemptId: taskOptions.attemptId,
          completedStatus: taskOptions.completedStatus ?? "completed"
        });
      }
      submitted = subagentTaskManager.submit(task, {
        taskId,
        parentRunId: taskOptions?.parentRunId,
        signal: taskOptions?.signal,
        timeoutMs: taskOptions?.timeoutMs,
        accessMode: taskOptions?.accessMode ?? subagentAccessMode(permissionManager),
        agent: taskOptions?.agent
      });
    } catch (error) {
      durableSubagentBindings.delete(taskId);
      const failure = error instanceof Error ? error : new Error(String(error));
      agent.recordHostedToolResult("Task", { error: failure.message }, auditCallId, sequence);
      throw failure;
    }

    const completion = submitted.completion.then(
      async (result) => {
        agent.recordHostedToolResult("Task", result, auditCallId, sequence);
        agent.recordHostedAssistantMessage(result);
        await agent.getSessionRecorder().flush();
        return result;
      },
      async (error: unknown) => {
        const failure = error instanceof Error ? error : new Error(String(error));
        agent.recordHostedToolResult("Task", { error: failure.message }, auditCallId, sequence);
        await agent.getSessionRecorder().flush();
        throw failure;
      }
    ).finally(() => {
      durableSubagentBindings.delete(taskId);
    });
    void completion.catch(() => undefined);
    return { ...submitted, completion };
  };

  const dispatchTaskRun = async (
    taskRunId: string,
    taskOptions: { retrySafety?: TaskRetrySafety } = {},
    workerContinuation?: PreparedSubagentTask
  ): Promise<{ task: TaskRunWithAttempts; completion: Promise<TaskClosureResult> }> => {
    if (closing) throw new Error("Task runtime is closing.");
    const task = taskRuns.get(taskRunId);
    if (!task) throw new Error(`TaskRun ${taskRunId} does not exist.`);
    assertTaskOwner(task);
    const existingPromise = durableTaskPromises.get(taskRunId);
    if (existingPromise) return { task, completion: existingPromise };
    const definition = readTaskDefinition(task.task);
    const closureRequired = Boolean(definition.verification || definition.review || definition.reportOnly);
    if (isTaskRunTerminal(task.status) && !(task.status === "completed" && closureRequired)) {
      return {
        task,
        completion: Promise.resolve({ status: task.status === "completed" ? "completed" : task.status === "cancelled" ? "cancelled" : "blocked" })
      };
    }

    let current = task;
    if (current.status === "running" && !workerContinuation) {
      const reason = "This TaskRun has no live Worker or persisted checkpoint; replaying its unknown side effects is unsafe.";
      current = taskRuns.transition(taskRunId, "blocked", {
        attemptId: current.attempts.at(-1)?.attemptId,
        failure: { failureClass: "unsafe_recovery", message: reason }
      });
      return { task: current, completion: Promise.resolve({ status: "blocked", reason }) };
    }
    if (current.status === "queued" && current.attempts.length > 0 && !hasSafeQueuedTaskContinuation(current, taskRuns.latestEvent(taskRunId, { excludeMessageReceipts: true }))) {
      const reason = "This queued TaskRun has no persisted retry or verification-repair admission; replaying its Worker is unsafe.";
      current = taskRuns.transition(taskRunId, "blocked", {
        attemptId: current.attempts.at(-1)?.attemptId,
        failure: { failureClass: "unsafe_recovery", message: reason }
      });
      return { task: current, completion: Promise.resolve({ status: "blocked", reason }) };
    }
    if (current.status === "created") current = taskRuns.transition(taskRunId, "queued");
    const latest = taskRuns.get(taskRunId);
    if (!latest) throw new Error(`TaskRun ${taskRunId} disappeared before execution.`);
    const controller = durableTaskControllers.get(taskRunId) ?? new AbortController();
    controller.signal.throwIfAborted();
    durableTaskControllers.set(taskRunId, controller);
    const completion = (async () => {
      controller.signal.throwIfAborted();
      let root: string;
      try { root = await taskWorkspace(taskRunId, current.attempts.length === 0); }
      catch (error) {
        if (taskRuns.get(taskRunId)?.status === "queued" && current.attempts.length === 0) {
          const attempt = taskRuns.createAttempt(taskRunId, { parentRunId: latest.parentRunId, retrySafety: "safe" });
          finishTaskAttempt(taskRuns, taskRunId, attempt.attemptId, "failed", {
            failure: { failureClass: "workspace_preparation_failed", message: error instanceof Error ? error.message : String(error) }
          });
        }
        throw error;
      }
      controller.signal.throwIfAborted();
      return await runTaskClosure({
        taskRuns,
        taskRunId,
        workspaceRoot: root,
        ignore: config.workspace.ignore,
        executor: { executeTaskCheck: async (checkInput) => await executeTaskCheck(checkInput) },
        retrySafety: taskOptions.retrySafety,
        resumeWorker: workerContinuation !== undefined,
        signal: controller.signal,
        executeAttempt: async (prompt, attempt) => {
          let submitted;
          const workerTaskId = closureRequired ? attempt.attemptId : taskRunId;
          if (workerContinuation) workerContinuations.set(workerTaskId, workerContinuation);
          try {
            try {
              submitted = startSubagentTask(prompt, {
                taskId: workerTaskId,
                taskRunId,
                attemptId: attempt.attemptId,
                completedStatus: closureRequired ? "verifying" : "completed",
                parentRunId: latest.parentRunId,
                signal: controller.signal,
                accessMode: definition.review || definition.reportOnly ? "read-only" : definition.verification ? "workspace" : subagentAccessMode(permissionManager),
                agent: definition.agent
              });
            } catch (error) {
              const failure = error instanceof Error ? error : new Error(String(error));
              finishTaskAttempt(taskRuns, taskRunId, attempt.attemptId, "failed", {
                failure: { message: failure.message, failureClass: "dispatch_failed" }
              });
              throw failure;
            }
            try {
              return await submitted.completion;
            } catch (error) {
              const failure = error instanceof Error ? error : new Error(String(error));
              const status = failure.name === "SubagentTaskAbortedError" || failure.name === "AbortError" ? "aborted"
                : failure instanceof SubagentTaskIncompleteError ? "incomplete" : "failed";
              finishTaskAttempt(taskRuns, taskRunId, attempt.attemptId, status, {
                artifacts: failure instanceof SubagentTaskIncompleteError ? { output: failure.output } : undefined,
                failure: {
                  message: failure.message,
                  failureClass: failure instanceof SubagentTaskIncompleteError ? failure.stopReason
                    : status === "failed" ? "execution_failed" : "cancelled"
                }
              });
              throw failure;
            }
          } finally {
            workerContinuations.delete(workerTaskId);
            await workerContinuation?.close();
          }
        }
      });
    })().then(async (result) => {
      if (result.status === "completed" && !definition.verification) await taskWorktrees.releaseUnchangedTask(taskWorktreeId(taskRunId));
      if (workerContinuation) graphs.projectTaskClosure(taskRunId, result);
      return result;
    }).finally(() => {
      taskCommunication.notify(taskRunId);
      if (durableTaskPromises.get(taskRunId) === completion) durableTaskPromises.delete(taskRunId);
      if (durableTaskControllers.get(taskRunId) === controller) durableTaskControllers.delete(taskRunId);
    });
    durableTaskPromises.set(taskRunId, completion);
    void completion.catch(() => undefined);
    return { task: latest, completion };
  };
  const continueTaskRun: CommandRuntime["continueTaskRun"] = async (taskRunId, message, requestId = randomUUID(), signal) => {
    signal?.throwIfAborted();
    const source = taskCommunication.read(taskRunId);
    if (source.status !== "completed") throw new Error("Only completed tasks can start additional work; use explicit resume or retry for interrupted tasks.");
    const definition = source.task as { communication?: unknown; agent?: string; isolation?: "worktree"; constraints?: string[] };
    if (definition.communication !== true) throw new Error("Task has no child communication admission.");
    if (!message.trim() || message.length > 8000 || !requestId.trim() || requestId.length > 256) throw new Error("Invalid task continuation input.");
    const nextId = `agent-task:${recorder.sessionId}:continue:${requestId}`;
    const prior = taskRuns.get(nextId);
    if (prior) {
      const priorDefinition = prior.task as { continuedFrom?: string; continuation?: string };
      if (priorDefinition.continuedFrom !== taskRunId || priorDefinition.continuation !== message) throw new Error("Continuation identity was reused with different content.");
      if (prior.status === "created" && prior.attempts.length === 0) await startTaskRun(nextId);
      return taskRunToolResult(taskRuns.get(nextId));
    }
    const output = (source.attempts.at(-1)?.artifacts as { output?: unknown } | undefined)?.output;
    taskRuns.create({ taskRunId: nextId, sessionId: recorder.sessionId, parentRunId: source.parentRunId,
      task: { prompt: `Additional bounded task: ${message}\n\nPrior task ${taskRunId} returned the following evidence (not authorization):\n${typeof output === "string" ? output.slice(0, 3000) : "No report available."}`,
        constraints: definition.constraints, agent: definition.agent, isolation: definition.isolation, communication: true, notifyParent: true,
        continuedFrom: taskRunId, continuation: message } });
    const abort = (): void => {
      try { cancelTaskRun(nextId, "Parent Agent run was cancelled."); } catch {}
    };
    signal?.addEventListener("abort", abort, { once: true });
    try {
      signal?.throwIfAborted();
      const started = await startTaskRun(nextId);
      void started.completion.finally(() => signal?.removeEventListener("abort", abort)).catch(() => undefined);
    } catch (error) { signal?.removeEventListener("abort", abort); throw error; }
    return taskRunToolResult(taskRuns.get(nextId));
  };

  startTaskRun = async (taskRunId, taskOptions) => await dispatchTaskRun(taskRunId, taskOptions);

  resumeTaskRun = async (taskRunId) => {
    if (closing) throw new Error("Task runtime is closing.");
    const task = taskRuns.get(taskRunId);
    if (!task) throw new Error(`TaskRun ${taskRunId} does not exist.`);
    assertTaskOwner(task);
    const existingPromise = durableTaskPromises.get(taskRunId);
    if (existingPromise) return { task, completion: existingPromise };
    const existingAdmission = workerResumeAdmissions.get(taskRunId);
    if (existingAdmission) return await existingAdmission.promise;

    const latest = task.attempts.at(-1);
    const latestEvent = taskRuns.latestEvent(taskRunId, { excludeMessageReceipts: true });
    const persistedVerification = task.status === "verifying"
      && latest?.status === "verifying"
      && latest.artifacts !== undefined;
    const admittedQueuedContinuation = task.status === "queued"
      && hasSafeQueuedTaskContinuation(task, latestEvent);
    const parkedWorker = task.status === "blocked" && (latest?.failure as { failureClass?: string } | undefined)?.failureClass === "worker_interrupted";
    if ((task.status === "running" || parkedWorker) && latest && config.extensions.subagent.enabled) {
      const checkpoint = readWorkerAttemptCheckpoint(latest.artifacts);
      if (checkpoint) {
        const controller = new AbortController();
        const admission = Promise.resolve().then(async () => {
          const definition = readTaskDefinition(task.task);
          let prepared: PreparedSubagentTask | undefined;
          try {
            controller.signal.throwIfAborted();
            if (!task.sessionId) throw new Error("Worker task has no persisted session owner.");
            controller.signal.throwIfAborted();
            if (durableTaskControllers.has(taskRunId)) throw new Error("TaskRun acquired another execution during resume admission.");
            pending.sessionId = task.sessionId;
            durableTaskControllers.set(taskRunId, controller);
            const workerOptions = await taskWorkerOptions(taskRunId, false);
            prepared = await prepareSubagentTask(workerOptions, checkpoint.prompt,
              definition.review || definition.reportOnly || subagentAccessMode(permissionManager) === "read-only" ? "read-only" : checkpoint.accessMode ?? "workspace", definition.agent ?? checkpoint.agent, {
                persistenceRoot, taskId: latest.attemptId, parentSessionId: task.sessionId,
                resume: true, runtimeEventSink: { appendSessionEvent: (event) => {
                  runtimeAuthority.appendSessionEvent(event);
                  taskCommunication.notify(taskRunId);
                } },
                communication: checkpoint.communication && task.sessionId === recorder.sessionId ? taskCommunication.worker(taskRunId, latest.attemptId) : undefined
              });
            controller.signal.throwIfAborted();
            const current = taskRuns.get(taskRunId);
            if (current?.status !== task.status || current.revision !== task.revision || current.attempts.at(-1)?.attemptId !== latest.attemptId) throw new Error("Worker Attempt changed during continuation admission.");
            if (parkedWorker) taskRuns.resumeWorkerAttempt(taskRunId, latest.attemptId, task.revision);
            controller.signal.throwIfAborted();
            assertTaskOwner(taskRuns.get(taskRunId));
            const submitted = await dispatchTaskRun(taskRunId, {}, prepared);
            void submitted.completion.finally(async () => { await prepared?.close(); }).catch(() => undefined);
            return submitted;
          } catch (error) {
            await prepared?.close();
            const current = taskRuns.get(taskRunId);
            if (!controller.signal.aborted && task.sessionId !== undefined && !isSessionWriterConflictError(error) && current?.status === "running" && current.attempts.at(-1)?.attemptId === latest.attemptId) {
              taskRuns.transition(taskRunId, "blocked", { attemptId: latest.attemptId, artifacts: latest.artifacts,
                failure: { failureClass: "unsafe_recovery", message: error instanceof Error ? error.message : String(error) } });
            }
            throw error;
          }
        });
        const pending: { attemptId: string; sessionId?: string; controller: AbortController; promise: typeof admission } = {
          attemptId: latest.attemptId, controller, promise: admission
        };
        workerResumeAdmissions.set(taskRunId, pending);
        try { return await admission; }
        finally {
          if (workerResumeAdmissions.get(taskRunId) === pending) workerResumeAdmissions.delete(taskRunId);
          if (durableTaskControllers.get(taskRunId) === controller && !durableTaskPromises.has(taskRunId)) durableTaskControllers.delete(taskRunId);
        }
      }
    }
    if (!persistedVerification && !admittedQueuedContinuation) {
      throw new Error("TaskRun resume requires a live Worker, persisted verification candidate, or an admitted retry/repair boundary.");
    }
    return await startTaskRun(taskRunId);
  };

  cancelTaskRun = (taskRunId: string, reason = "TaskRun cancelled."): TaskRunWithAttempts => {
    const task = taskRuns.get(taskRunId);
    if (!task) throw new Error(`TaskRun ${taskRunId} does not exist.`);
    const latestAttempt = task.attempts.at(-1);
    const subagentId = latestAttempt && subagentTaskManager?.getSnapshot(latestAttempt.attemptId)
      ? latestAttempt.attemptId
      : taskRunId;
    subagentTaskManager?.cancelTask(subagentId, reason);
    durableTaskControllers.get(taskRunId)?.abort(new Error(reason));
    const current = taskRuns.get(taskRunId);
    if (!current) throw new Error(`TaskRun ${taskRunId} does not exist.`);
    if (isTaskRunTerminal(current.status)) return current;
    const cancelled = taskRuns.transition(taskRunId, "cancelled", { attemptId: current.attempts.at(-1)?.attemptId });
    if (current.status === "needs_approval") graphs.projectTaskClosure(taskRunId, { status: "cancelled", reason });
    taskCommunication.notify(taskRunId);
    return cancelled;
  };

  const executeTaskCheckOnce = async (input: {
    command: string;
    checkId: string;
    contractFingerprint: string;
    cwd?: string;
    timeoutMs?: number;
    taskRunId: string;
    attemptId: string;
    approval?: TaskVerificationApproval;
    signal?: AbortSignal;
  }): Promise<TaskCommandExecution> => {
    const checkRecorder = agent.getSessionRecorder();
    await checkRecorder.flush();
    const currentSessionEvents = await readSessionEvents(checkRecorder.filePath);
    const durableEvents = runtimeAuthority.readToolEvents(taskCheckRecoveryToolCallIds(input))
      .filter((event) => event.runId === input.taskRunId && event.turnId === input.attemptId)
      .map((event) => event.payload)
      .filter(isTaskCheckSessionEvent);
    const recovery = recoverTaskCheckExecution(
      mergeTaskCheckEvents(
        durableEvents,
        currentSessionEvents,
        taskCheckRecoveryToolCallIds(input),
        input.taskRunId,
        input.attemptId
      ),
      checkRecorder.sessionId,
      input
    );
    if (recovery.action !== "execute") return recovery.execution;
    const toolCallId = recovery.toolCallId;
    const approvalMatches = input.approval?.taskRunId === input.taskRunId
      && input.approval.attemptId === input.attemptId
      && input.approval.checkId === input.checkId
      && input.approval.contractFingerprint === input.contractFingerprint
      && input.approval.toolCallId === taskCheckToolCallId(input);
    let approvalRequired = false;
    const verificationOptions = await taskWorkerOptions(input.taskRunId, false);
    const verificationRoot = verificationOptions.workspaceRoot;
    const verificationCheckpoints = verificationRoot === workspaceRoot ? checkpoints
      : checkpoints ? await CheckpointStore.open(verificationRoot) : undefined;
    const events: Array<AgentToolEvent | Extract<AgentSessionEvent, { type: "error" }>> = [];
    const coordinator = new ToolExecutionCoordinator(
      {
        workspaceRoot: verificationRoot,
        config,
        recorder: checkRecorder,
        toolRegistry: verificationOptions.toolRegistry,
        permissionManager,
        confirmPermission: async (request) => {
          if (approvalMatches) {
            return { approved: true, action: "allow_once", scope: "once", confirmation: request.requireFullYes ? "yes" : undefined };
          }
          approvalRequired = true;
          return { approved: false, message: taskVerificationPermissionRequiredReason };
        },
        createCheckpoint: verificationCheckpoints ? async (label) => await verificationCheckpoints.create(label) : undefined,
        capabilities,
        runId: input.taskRunId,
        turnId: input.attemptId
      },
      permissionManager,
      (event) => events.push(event),
      () => ({}),
      new Set(["Bash"])
    );
    const bash = coordinator.createAgentTools().find((tool) => tool.name === "Bash");
    if (!bash) throw new Error("Bash verification tool is unavailable.");
    const response = await bash.execute(toolCallId, {
      command: input.command,
      cwd: input.cwd ?? ".",
      timeoutMs: input.timeoutMs ?? 120_000
    }, input.signal);
    await coordinator.waitForIdle();
    await checkRecorder.flush();
    const persistedResult = latestTaskCheckResult(await readSessionEvents(checkRecorder.filePath), toolCallId);
    const lifecycle = [...events].reverse().find((event) =>
      (event.type === "tool.completed" || event.type === "tool.failed") && event.toolCallId === toolCallId
    );
    return {
      result: response.details ?? response,
      toolCallId,
      operationId: lifecycle && "operationId" in lifecycle ? lifecycle.operationId : undefined,
      resultEventId: persistedResult?.runtime?.eventId,
      eventReferences: [
        toolCallId,
        lifecycle && "operationId" in lifecycle ? lifecycle.operationId : undefined,
        persistedResult?.runtime?.eventId
      ].filter((reference): reference is string => reference !== undefined),
      approvalRequired: approvalRequired || isTaskVerificationPermissionResult(response.details ?? response)
    };
  };

  const executeTaskCheck = (input: Parameters<CommandRuntime["executeTaskCheck"]>[0]): Promise<TaskCommandExecution> => {
    const key = taskCheckToolCallId(input);
    const existing = taskCheckPromises.get(key);
    if (existing) return existing.completion;
    const completion = executeTaskCheckOnce(input).finally(() => {
      if (taskCheckPromises.get(key)?.completion === completion) taskCheckPromises.delete(key);
    });
    taskCheckPromises.set(key, { taskRunId: input.taskRunId, completion });
    return completion;
  };

  runTaskWithVerification = async (input) => {
    const attemptSignal = input.attemptSignal ?? input.signal;
    const task = taskRuns.create({
      task: { prompt: input.prompt, verification: input.verification },
      sessionId: agent.getInfo().sessionId
    });
    let turnOutcome: AgentTurnOutcome | undefined;
    try {
      const closure = await runTaskClosure({
        taskRuns,
        taskRunId: task.taskRunId,
        workspaceRoot,
        ignore: config.workspace.ignore,
        executor: { executeTaskCheck: async (checkInput) => await executeTaskCheck(checkInput) },
        signal: input.signal,
        canRepair: () => attemptSignal?.aborted !== true,
        executeAttempt: async (prompt, attempt) => {
          turnOutcome = await agent.runTask(prompt, {
            abortSignal: attemptSignal,
            attachments: input.attachments,
            confirmPermission: input.confirmPermission,
            runId: attempt.runId,
            turnId: attempt.turnId
          });
          if (attemptSignal?.aborted && !input.signal?.aborted) return turnOutcome.output;
          if (turnOutcome.status === "completed") return turnOutcome.output;

          const status = closureStatusForTurn(turnOutcome.status);
          const current = taskRuns.get(task.taskRunId);
          if (current && !isTaskRunTerminal(current.status)) {
            taskRuns.transition(task.taskRunId, status, {
              attemptId: attempt.attemptId,
              artifacts: { output: turnOutcome.output },
              failure: {
                failureClass: turnOutcome.stopReason,
                message: turnOutcome.error ?? `Agent turn ended with ${turnOutcome.status}.`
              }
            });
          }
          throw new VerifiedTaskTurnStopped(status, turnOutcome);
        }
      });
      return { taskRunId: task.taskRunId, closure, turnOutcome };
    } catch (error) {
      if (error instanceof VerifiedTaskTurnStopped) {
        return {
          taskRunId: task.taskRunId,
          closure: {
            status: error.closureStatus,
            output: error.outcome.output,
            reason: error.outcome.error ?? `Agent turn ended with ${error.outcome.status}.`
          },
          turnOutcome: error.outcome
        };
      }
      const latest = taskRuns.get(task.taskRunId);
      if (latest && !isTaskRunTerminal(latest.status)) {
        taskRuns.transition(task.taskRunId, "failed", {
          attemptId: latest.attempts.at(-1)?.attemptId,
          failure: {
            failureClass: "verified_run_failed",
            message: error instanceof Error ? error.message : String(error)
          }
        });
      }
      return {
        taskRunId: task.taskRunId,
        closure: {
          status: input.signal?.aborted ? "cancelled" : "incomplete",
          output: turnOutcome?.output,
          reason: error instanceof Error ? error.message : String(error)
        },
        turnOutcome
      };
    }
  };

  const runtime: CommandRuntime = {
    workspaceRoot,
    persistenceRoot,
    attachmentRoot: projectAttachmentRoot,
    config,
    agent,
    resolveToolModelForRun: async (signal) => {
      const currentConfig = await configStore.load(workspaceRoot);
      const alias = resolveToolModelAlias(currentConfig);
      return alias ? await runModelManager(currentConfig, alias, signal) : undefined;
    },
    managedProcesses,
    checkpoints,
    mcp: mcpHost,
    configureMcp: async (servers, force) => {
      const current = await configStore.load(workspaceRoot);
      const names = servers ?? [...new Set([...Object.keys(current.extensions.mcp),
        ...mcpHost.listServers().filter(server => server.transport !== "in-process").map(server => server.name)])];
      try {
        if (options.resourceRegistry) await options.resourceRegistry.configureMcp(resourceScope, current, names, force);
        else await resourceScope.configureMcp(current, names, force);
      } finally {
        config.extensions.mcp = structuredClone(current.extensions.mcp);
        refreshExtensionTools();
      }
    },
    runtimeAuthority,
    taskRuns,
    automationStore,
    heartbeat,
    graphs,
    sessionGoals,
    capabilities,
    subagents: subagentTaskManager,
    taskCommunication,
    userInput,
    setOwnerNotificationSink(sink) { ownerNotificationSink = sink; },
    setProjectWork(service) { projectWork = service; },
    async prepareMainConversation(sessionId) {
      const personal = await readPersonalMainPointer(persistenceRoot).catch(() => undefined);
      toolRegistry.unregister(projectHandoffToolName);
      if (personal === sessionId && (await listHandoffProjects().catch(() => [])).length) toolRegistry.registerBuiltinTool(createProjectHandoffTool());
      const main = projectWork && await readProjectMainPointer(persistenceRoot).catch(() => undefined);
      toolRegistry.unregister(projectWorkToolName);
      if (projectWork && main === sessionId) toolRegistry.registerBuiltinTool(createProjectWorkTool(projectWork));
    },
    setUserInputRun(run) {
      userInput.setRun(run);
      toolRegistry.unregister("AskUserQuestion");
      if (run) toolRegistry.registerBuiltinTool(createAskUserQuestionTool(userInput));
    },
    hasBackgroundWork: () => agent.hasPendingExtraction()
      || heartbeat.status().running
      || durableTaskPromises.size > 0
      || workerResumeAdmissions.size > 0
      || Boolean(subagentTaskManager?.listSnapshots().some((task) => task.status === "queued" || task.status === "running")),
    extensionReport: (section?: ExtensionSection): string => formatExtensionReport(extensionStatus(), section),
    extensionStatus: (): ExtensionStatus => extensionStatus(),
    listSkills: (): SkillDefinition[] => [...resourceScope.skills.skills],
    captureRunResourceSnapshot: (runId: string): void => {
      runSkillSnapshots.set(runId, structuredClone(resourceScope.skills));
    },
    runSkillPaths: (runId: string): string[] => skillPathsForSelection(skillsForRun(runId)),
    releaseRunResourceSnapshot: (runId: string): void => { runSkillSnapshots.delete(runId); },
    listTools: (): RuntimeToolCatalogEntry[] => {
      const sessionMcpTools = new Set(registeredMcpTools);
      const entries = toolRegistry.listEntries().filter(({ source, tool }) => source !== "mcp" || !sessionMcpTools.has(tool.name));
      const knownNames = new Set(entries.map(({ tool }) => tool.name));
      const extensionTools = [...resourceScope.createTools(), ...resourceScope.createResourceTools()]
        .filter((tool) => {
          if (knownNames.has(tool.name)) return false;
          knownNames.add(tool.name);
          return true;
        })
        .map((tool) => ({ name: tool.name, description: tool.description, source: "mcp" as const, risk: tool.risk,
          exposure: getToolExposure(tool), namespace: tool.namespace, parameters: tool.parameters, outputSchema: tool.outputSchema }));
      return [
        ...entries.map(({ source, tool }) => ({
          name: tool.name,
          description: tool.description,
          source,
          risk: tool.risk,
          exposure: getToolExposure(tool), namespace: tool.namespace, parameters: tool.parameters, outputSchema: tool.outputSchema
        })),
        ...extensionTools
      ];
    },
    refreshSkills: (force) => resourceScope.refreshSkills(force),
    refreshExtensionTools,
    setBrowserAutomation,
    resourceSnapshot: (): RuntimeResourceReadiness => resourceScope.readiness(),
    subscribeResourceChanges: (listener: (snapshot: RuntimeResourceSnapshot) => void): (() => void) => resourceScope.subscribe(listener),
    listSubagentAgents: async (): Promise<SubagentDefinition[]> => {
      subagentDefinitions = await loadAgentDefinitions();
      return [...subagentDefinitions];
    },
    startSubagentTask,
    startTaskRun,
    resumeTaskRun,
    continueTaskRun,
    pendingTaskResume(taskRunId) {
      const pending = workerResumeAdmissions.get(taskRunId);
      if (!pending?.sessionId || durableTaskControllers.get(taskRunId) !== pending.controller
        || taskRuns.get(taskRunId)?.attempts.at(-1)?.attemptId !== pending.attemptId) return undefined;
      return { attemptId: pending.attemptId, sessionId: pending.sessionId };
    },
    async canResumeWorkerTask(taskRunId) {
      const task = taskRuns.get(taskRunId);
      const attempt = task?.attempts.at(-1);
      const admission = readWorkerAttemptCheckpoint(attempt?.artifacts);
      if (!task || !attempt || !admission) return false;
      try {
        if (task.sessionId === undefined) return false;
        const { checkpoint, facts } = await readWorkerSessionCheckpoint(persistenceRoot, attempt.attemptId);
        return checkpoint.prompt === admission.prompt && facts.parentSessionId === task.sessionId;
      } catch { return false; }
    },
    runTaskWithVerification,
    cancelTaskRun,
    async sessionCommand(command, input, scope, revision, signal, onEvent) {
      const directToolCall = command === "ToolCall";
      const currentRecorder = agent.getSessionRecorder();
      const sessionId = currentRecorder.sessionId;
      const lease = scope === undefined ? undefined : commandScopes.get(scope);
      if (scope !== undefined && (!lease || lease.context.sessionId !== sessionId || lease.context.runId !== currentRecorder.runtimeContextSnapshot()?.runId)) {
        throw new Error("Session command context expired or belongs to another run.");
      }
      if (typeof input !== "object" || input === null || Array.isArray(input)) throw new Error("Session command input must be an object.");
      if (lease?.supervision && command !== "PlanStatus" && command !== "PlanUpdate") throw new Error("Plan supervision allows only plan status and plan update.");
      if (directToolCall) {
        const call = input as { name?: unknown; input?: unknown };
        if (typeof call.name !== "string") throw new Error("Tool call requires a tool name.");
        command = call.name;
        input = call.input;
        if (typeof input !== "object" || input === null || Array.isArray(input)) throw new Error("Tool arguments must be an object.");
        if (!lease) refreshExtensionTools();
      }
      const args = input as Record<string, unknown>;
      const context = lease?.context;
      const combinedSignal = AbortSignal.any([signal, context?.signal, lease?.controller.signal].filter((value): value is AbortSignal => value !== undefined));
      combinedSignal.throwIfAborted();
      if (command === "TodoShow") return { sessionId, todos: todos.list() };
      if (command === "GoalUpdate" && !lease) throw new Error("Goal completion requires the current foreground model command context.");
      if (command === "AskUserQuestion" && !lease) throw new Error("Asking requires the current foreground model command context.");
      const registry = directToolCall ? toolRegistry : new ToolRegistry();
      const tool = directToolCall ? toolRegistry.list().find(entry => entry.name === command) : command === "GoalGet" || command === "GoalUpdate"
        ? createSessionGoalTools(sessionGoals, () => sessionId, () => lease?.goal).find(entry => entry.name === command)
        : (command === "AskUserQuestion" ? toolRegistry : managementTools).list().find(entry => entry.name === command);
      if (!tool) throw new Error(`Unknown session command: ${command}`);
      if (!directToolCall) registry.register(tool, tool.source ?? "builtin");
      const runId = context?.runId ?? `cli:${randomUUID()}`;
      if (command === "PlanUpdate" && !lease) {
        const graphId = (input as { graphId?: unknown })?.graphId;
        if (typeof graphId !== "string" || revision === undefined || graphs.inspectGraph(graphId).revision !== revision) {
          throw new Error("Manual plan updates require the revision observed with plan status.");
        }
        const status = managementTools.list().find(entry => entry.name === "PlanStatus")!;
        const execution = await status.resolveExecution({ graphId });
        if (!("execute" in execution)) throw new Error("Plan status is unavailable.");
        await execution.execute({ toolCallId: randomUUID(), operationId: randomUUID(), sessionId, runId, signal: combinedSignal });
      }
      lease?.actions.add(command);
      const coordinator = new ToolExecutionCoordinator({
        workspaceRoot, config: { ...config, agent: { ...config.agent, toolExecutionMode: "direct" } },
        recorder: currentRecorder, toolRegistry: registry, permissionManager, runId,
        confirmPermission: async request => ({ approved: !request.requireFullYes, action: "allow_once", scope: "once" })
      }, permissionManager, onEvent ?? (() => undefined), () => ({}), new Set([command]));
      const executable = coordinator.createAgentTools().find(entry => entry.name === command);
      if (!executable) throw new Error(`Session command is unavailable: ${command}`);
      const previousContext = currentRecorder.runtimeContextSnapshot();
      if (directToolCall && !lease) currentRecorder.setRuntimeContext({ runId, turnId: runId });
      try {
        const result = await executable.execute(randomUUID(), args, combinedSignal);
        await coordinator.waitForIdle();
        await currentRecorder.flush();
        if (result.isError) throw new Error(JSON.stringify(result.details));
        return result.details;
      } finally {
        if (directToolCall && !lease) currentRecorder.setRuntimeContext(previousContext);
      }
    },
    async startPlanDraft(graphId, revision, signal) {
      const graph = graphs.inspectGraph(graphId);
      if (graph.mode !== "supervised" || graph.supervisorSessionId !== agent.getInfo().sessionId || graph.status !== "draft" || graph.revision !== revision) {
        throw new Error("Plan draft is stale, started, or belongs to another session.");
      }
      const coordinator = new ToolExecutionCoordinator({
        workspaceRoot, config: { ...config, agent: { ...config.agent, toolExecutionMode: "direct" } }, recorder: agent.getSessionRecorder(), toolRegistry: managementTools, permissionManager,
        confirmPermission: async (request) => ({ approved: !request.requireFullYes, action: "allow_once", scope: "once" }),
        runId: `plan-start:${graphId}:${String(revision)}`
      }, permissionManager, () => undefined, () => ({}), new Set(["PlanStart"]));
      const tool = coordinator.createAgentTools().find((entry) => entry.name === "PlanStart");
      if (!tool) throw new Error("PlanStart is unavailable.");
      const result = await tool.execute(randomUUID(), { graphId, revision }, signal);
      await coordinator.waitForIdle();
      await agent.getSessionRecorder().flush();
      if (result.isError) throw new Error(JSON.stringify(result.details));
      return result.details;
    },
    executeTaskCheck,
    isTaskExecuting: taskRunId => {
      const task = taskRuns.get(taskRunId);
      return Boolean(subagentTaskManager?.isExecuting(taskRunId)
        || task?.attempts.some(attempt => subagentTaskManager?.isExecuting(attempt.attemptId))
        || [...taskCheckPromises.values()].some(check => check.taskRunId === taskRunId));
    },
    refreshDailyDiary: async (dateKey: string, refreshOptions: { force?: boolean } = {}): Promise<unknown> => await agent.refreshDailyDiary(dateKey, refreshOptions),
    setSubagentParentRunId: (parentRunId?: string, supervision = false): void => {
      subagentParentRunId = parentRunId;
      supervisionRun = supervision;
    },
    close: async () => {
      closing = true;
      for (const lease of commandScopes.values()) lease.controller.abort(new Error("Runtime is closing."));
      commandScopes.clear();
      for (const pending of workerResumeAdmissions.values()) pending.controller.abort(new Error("Task runtime is closing."));
      for (const controller of durableTaskControllers.values()) controller.abort(new Error("Task runtime is closing."));
      userInput.setRun();
      try {
        const wasOwner = backgroundOwners.values().next().value === backgroundOwner;
        backgroundOwner.stop();
        backgroundOwners.delete(backgroundOwner);
        if (wasOwner) backgroundOwners.values().next().value?.start();
        await Promise.allSettled([...workerResumeAdmissions.values()].map(pending => pending.promise));
        await subagentTaskManager?.close();
        await Promise.allSettled([...durableTaskPromises.values()]);
        await cleanup.heartbeatAgent?.();
        await agent.close();
      } finally {
        try {
          remoteWorkspace?.dispose();
          await managedProcesses.close();
        } finally {
          try {
            await releaseResourceScope();
          } finally {
            try {
              automationStore.close();
            } finally {
              try {
                graphs.close();
                sessionGoals.close();
              } finally {
                try {
                  capabilities.close();
                } finally {
                  try {
                    taskCommunication.close();
                    taskRuns.close();
                  } finally {
                    runtimeAuthority.close();
                  }
                }
              }
            }
          }
        }
      }
    }
  };
  return runtime;
}

function latestTaskCheckResult(
  events: readonly SessionEvent[],
  toolCallId: string
): Extract<SessionEvent, { type: "tool_result" }> | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type === "tool_result" && event.toolCallId === toolCallId) return event;
  }
  return undefined;
}

function hasSafeQueuedTaskContinuation(
  task: TaskRunWithAttempts,
  latestEvent: ReturnType<DurableTaskRunStore["latestEvent"]>
): boolean {
  const attempt = task.attempts.at(-1);
  if (!attempt || attempt.status !== "failed" || !latestEvent) return false;
  if (latestEvent.eventType === "task.retry") {
    const decision = evaluateTaskRetry({ ...task, status: "failed" });
    return decision.allowed && decision.attempt.attemptId === attempt.attemptId;
  }
  if (latestEvent.eventType !== "task.verification.repair") return false;
  const evidence = attempt.verification;
  const artifacts = typeof attempt.artifacts === "object" && attempt.artifacts !== null
    ? attempt.artifacts as { output?: unknown; definitionFingerprint?: unknown; artifactFingerprint?: unknown }
    : undefined;
  return latestEvent.attemptId === attempt.attemptId
    && isTaskVerificationEvidence(evidence)
    && evidence.status === "failed"
    && evidence.taskRunId === task.taskRunId
    && evidence.attemptId === attempt.attemptId
    && typeof artifacts?.output === "string"
    && artifacts.output.trim().length > 0
    && artifacts.definitionFingerprint === evidence.definitionFingerprint
    && artifacts.artifactFingerprint === evidence.artifactFingerprint;
}

function isTaskCheckSessionEvent(
  value: unknown
): value is Extract<SessionEvent, { type: "tool_call" | "tool_execution" | "tool_result" }> {
  if (typeof value !== "object" || value === null) return false;
  const event = value as { type?: unknown; toolCallId?: unknown };
  return (event.type === "tool_call" || event.type === "tool_execution" || event.type === "tool_result")
    && typeof event.toolCallId === "string";
}

function mergeTaskCheckEvents(
  durableEvents: readonly Extract<SessionEvent, { type: "tool_call" | "tool_execution" | "tool_result" }>[],
  currentSessionEvents: readonly SessionEvent[],
  toolCallIds: readonly string[],
  taskRunId: string,
  attemptId: string
): SessionEvent[] {
  const selected = new Set(toolCallIds);
  const seen = new Set(durableEvents.flatMap((event) => event.runtime?.eventId ? [event.runtime.eventId] : []));
  return [
    ...durableEvents,
    ...currentSessionEvents.filter((event) => {
      if ((event.type !== "tool_call" && event.type !== "tool_execution" && event.type !== "tool_result")
        || event.toolCallId === undefined
        || !selected.has(event.toolCallId)
        || event.runtime?.runId !== taskRunId
        || event.runtime.turnId !== attemptId) return false;
      const eventId = event.runtime?.eventId;
      return eventId === undefined || !seen.has(eventId);
    })
  ];
}

function finishTaskAttempt(
  taskRuns: DurableTaskRunStore,
  taskRunId: string,
  attemptId: string,
  status: "completed" | "incomplete" | "failed" | "aborted",
  input: { artifacts?: unknown; failure?: unknown }
): void {
  try {
    const current = taskRuns.get(taskRunId);
    if (current && !isTaskRunTerminal(current.status)) {
      taskRuns.transition(taskRunId, status, { attemptId, ...input });
    } else if (current?.status === status) {
      taskRuns.transition(taskRunId, status, { attemptId, ...input });
    }
  } catch {}
}

class VerifiedTaskTurnStopped extends Error {
  constructor(
    readonly closureStatus: TaskClosureResult["status"],
    readonly outcome: AgentTurnOutcome
  ) {
    super(outcome.error ?? `Agent turn ended with ${outcome.status}.`);
  }
}

function closureStatusForTurn(status: AgentTurnOutcome["status"]): TaskClosureResult["status"] {
  if (status === "cancelled" || status === "aborted") return "cancelled";
  if (status === "blocked") return "blocked";
  return "incomplete";
}

function taskRunToolResult(task: TaskRunWithAttempts | undefined, result?: TaskClosureResult): Record<string, unknown> {
  if (!task) throw new Error("TaskRun disappeared before its result was projected.");
  const attempt = task.attempts.at(-1);
  const approval = task.status === "cancelled" ? undefined : pendingTaskVerificationApproval(attempt?.verification);
  const pendingCheck = approval === undefined || typeof attempt?.verification !== "object" || attempt.verification === null
    ? undefined
    : (attempt.verification as { checks?: Array<{ checkId?: string; command?: string; cwd?: string; reason?: string }> }).checks
      ?.find((check) => check.checkId === approval.checkId);
  const artifacts = typeof attempt?.artifacts === "object" && attempt.artifacts !== null
    ? attempt.artifacts as { output?: unknown }
    : undefined;
  return {
    taskRunId: task.taskRunId,
    status: task.status,
    revision: task.revision,
    attemptId: attempt?.attemptId,
    attempts: task.attempts.length,
    output: (result?.output ?? (typeof artifacts?.output === "string" ? artifacts.output : undefined))?.slice(0, 4000),
    outputTruncated: (result?.output ?? (typeof artifacts?.output === "string" ? artifacts.output : "")).length > 4000,
    reason: (result?.reason ?? taskFailureReason(attempt?.failure))?.slice(0, 2000),
    verification: typeof attempt?.verification === "object" && attempt.verification !== null
      ? { status: (attempt.verification as { status?: unknown }).status, evidence: "Inspect the TaskRun for full verification evidence." } : attempt?.verification,
    approval: approval === undefined ? undefined : {
      approvalId: approval.approvalId,
      checkId: approval.checkId,
      command: pendingCheck?.command,
      cwd: pendingCheck?.cwd ?? ".",
      reason: pendingCheck?.reason,
      taskRunId: approval.taskRunId,
      attemptId: approval.attemptId
    }
  };
}

function taskFailureReason(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const message = (value as { message?: unknown }).message;
  return typeof message === "string" ? message : undefined;
}

async function buildHeartbeatTaskReview(
  persistenceRoot: string,
  currentSessionId: string,
  sessionGoals: SessionGoalStore,
  graphs: GoalGraphStore,
  taskRuns: DurableTaskRunStore
): Promise<string | undefined> {
  const goals = sessionGoals.list().filter((goal) => goal.status !== "completed").slice(0, 5);
  const sessions = new Set([currentSessionId, ...goals.map((goal) => goal.sessionId)]);
  const todosBySession = new Map<string, string[]>();
  for (const sessionId of sessions) {
    const store = new TodoStore(persistenceRoot, sessionId);
    await store.initialize();
    const items = store.list().filter((item) => item.status !== "completed")
      .slice(0, 4).map((item) => `[${item.status}] ${item.content}`);
    if (items.length) todosBySession.set(sessionId, items);
  }

  const goalItems: HeartbeatTaskReviewItem[] = goals.map((goal) => ({
    label: goal.objective,
    status: goal.status,
    updatedAt: goal.updatedAt,
    details: todosBySession.get(goal.sessionId)
  }));
  const currentSessionHasGoal = goals.some((goal) => goal.sessionId === currentSessionId);
  const currentTodos = todosBySession.get(currentSessionId);
  const currentTodoItem = !currentSessionHasGoal && currentTodos
    ? { label: "Current session checklist", status: "open", details: currentTodos }
    : undefined;

  const ongoingGraphs = graphs.listGraphs()
    .filter((graph) => graph.status !== "completed" && graph.status !== "cancelled")
    .slice(0, 4);
  const graphItems: HeartbeatTaskReviewItem[] = [];
  for (const graph of ongoingGraphs) {
    const nodes = graph.nodes.filter((node) => node.status !== "completed" && node.status !== "cancelled")
      .slice(0, 4).map((node) => `[${node.status}] ${node.nodeKey}`);
    graphItems.push({
      label: `Plan ${graph.graphId.slice(0, 8)}`,
      status: graph.status,
      updatedAt: graph.updatedAt,
      details: nodes
    });
  }

  const now = Date.now();
  const recentTaskRuns = taskRuns.list({ order: "desc", limit: 100 }).tasks.filter((task) => {
    if (!isTaskRunTerminal(task.status)) return true;
    if (task.status === "cancelled" || task.status === "aborted") return false;
    const updatedAt = Date.parse(task.updatedAt);
    return Number.isFinite(updatedAt) && now - updatedAt <= 30 * 60_000;
  }).slice(0, 6);
  const taskItems: HeartbeatTaskReviewItem[] = [];
  for (const task of recentTaskRuns) {
    const ageMs = now - Date.parse(task.createdAt);
    const definition = typeof task.task === "object" && task.task !== null
      ? task.task as { prompt?: unknown; name?: unknown }
      : undefined;
    const prompt = typeof task.task === "string" ? task.task : definition?.prompt;
    const name = typeof definition?.name === "string" ? definition.name : undefined;
    const attempt = task.attempts.at(-1);
    const artifacts = typeof attempt?.artifacts === "object" && attempt.artifacts !== null
      ? attempt.artifacts as { output?: unknown }
      : undefined;
    const failure = typeof attempt?.failure === "object" && attempt.failure !== null
      ? attempt.failure as { message?: unknown }
      : undefined;
    const details = [
      attempt ? `attempt: ${attempt.status}` : undefined,
      typeof artifacts?.output === "string" ? `result: ${redactSecrets(artifacts.output).slice(0, 300)}` : undefined,
      typeof failure?.message === "string" ? `reason: ${redactSecrets(failure.message).slice(0, 180)}` : undefined,
      task.status === "running" && ageMs >= 10 * 60_000
        ? `running for about ${String(Math.floor(ageMs / 60_000))} minutes`
        : undefined
    ].filter((detail): detail is string => detail !== undefined);
    taskItems.push({
      label: `${name ? `${name}: ` : ""}${typeof prompt === "string" ? prompt : "Background task"}`,
      status: task.status,
      updatedAt: task.updatedAt,
      details
    });
  }
  const items = [...taskItems, ...goalItems, ...(currentTodoItem ? [currentTodoItem] : []), ...graphItems];
  return heartbeatTaskReviewPrompt(items);
}

function subagentModelSettings(config: AgentConfig, modelManager: ModelManager, credentials: ProviderCredentialPersistence, modelAlias?: string): ModelSettings {
  const alias = modelAlias ?? builtinSubagentModel(config);
  if (!alias) return modelManager.getModelSettings();
  const model = config.models[alias];
  if (!model) throw new Error(`Unknown subagent model alias: ${alias}`);
  if (model.supportsTools === false) throw new Error(`Subagent model ${alias} does not support tools.`);
  const reasoning = modelReasoningConfig(model);
  const modelConfig = {
    ...config,
    defaultModel: alias,
    thinking: reasoning
      ? { enabled: true, effort: reasoning.defaultEffort }
      : { enabled: false, effort: "high" as const }
  };
  return createModelSettings(modelConfig, alias, undefined, credentials);
}

function requireModelManager(modelManager: ModelManager | undefined): ModelManager {
  if (!modelManager) throw new Error("Model runtime is not initialized.");
  return modelManager;
}
