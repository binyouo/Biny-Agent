import { builtinSubagentModel, resolveCoderRuntime } from "./coderRuntime.js";
import { prepareExternalSubagent } from "./externalSubagent.js";
import { PermissionManager } from "../permission/PermissionManager.js";
import { analyzePermissionRequest, permissionApprovalFingerprint } from "../permission/policy.js";
import { toWorkspaceRelative } from "../workspace/resolvePath.js";
import { promises as fs } from "node:fs";
import { z } from "zod";
import type { AgentConfig } from "../config/schema.js";
import { vercelAgentLoopContinue } from "../agent/core/vercelAgentLoop.js";
import type { AgentAssistantMessage, AgentMessage, AgentTool, AgentToolResult, AgentUsage, ModelRequestContext, ModelRequestObserver } from "../agent/core/types.js";
import type { ModelSettings } from "../llm/modelFactory.js";
import type { AgentRuntimeContext } from "../agent/types.js";
import { calculateUsageCost, type ModelUsageObserver } from "../observability/usage.js";
import { SubagentTaskIncompleteError } from "../runtime/SubagentTaskManager.js";
import type { SubagentAccessMode } from "../runtime/SubagentTaskManager.js";
import type { TaskCommunication, WorkerCommunication } from "../runtime/TaskCommunication.js";
import type { TaskVerificationContract } from "../runtime/taskVerification.js";
import { usageSnapshot } from "../session/metadata.js";
import { ToolAccesses } from "../tools/access.js";
import { ToolRegistry } from "../tools/registry.js";
import { ToolScheduler } from "../tools/scheduler.js";
import { resolveEditingMode, routeEditingTools, type EditingMode } from "../tools/file/editingMode.js";
import type { ToolContext, ToolExecutionContext } from "../tools/types.js";
import { createToolOperationId, type RunnableToolExecution, type Tool } from "../tools/types.js";
import { isToolModelVisible } from "../tools/exposure.js";
import { isProtectedCredentialPath, redactSecrets } from "../utils/secrets.js";
import { findSubagentDefinition, type SubagentDefinition } from "./agents.js";
import { isProjectAgentTrusted, projectAgentNeedsTrust } from "../config/projectTrust.js";
import { WorkerSession, type WorkerExecution } from "../runtime/WorkerSession.js";

const subagentParameters = {
  type: "object" as const,
  properties: {
    task: { type: "string" as const, description: "A focused repository task for the subagent, including implementation and finite validation when needed." },
    description: { type: "string" as const, description: "A short, action-oriented description of what this task will do, in the user's language. For example: 查设置页加载慢问题 or Review cache invalidation. Keep it to a short phrase (about 3–5 words); omit paths, implementation instructions, and status claims." },
    name: { type: "string" as const, description: "A short display name for this worker, such as Review data CLI. Choose freely; this does not select a role or change permissions." },
    agent: { type: "string" as const, description: "Optional named subagent definition to run this task with (see the named subagents list). Omit for the default bounded subagent." },
    background: { type: "boolean" as const, description: "Return the durable taskRunId immediately and continue your own work. Bounded progress and completion notices arrive at parent step boundaries; TaskStatus inspects or waits for a result." },
    isolation: { type: "string" as const, enum: ["worktree"], description: "Run this task in a separate Git worktree based on the parent's committed HEAD. File tools, shell commands and verification use that checkout. Uncommitted parent changes are not copied. Omit to share the parent workspace unless the named agent requires isolation. Retained worktree details are returned with the task result." },
    constraints: {
      type: "array" as const,
      items: { type: "string" as const },
      description: "User constraints that the worker must preserve. Keep explicit user requirements separate from inferred checks."
    },
    verification: {
      type: "object" as const,
      description: "Use only when this delegated task must not be reported complete until deterministic checks pass.",
      properties: {
        objective: { type: "string" as const },
        context: { type: "string" as const },
        checks: {
          type: "array" as const,
          items: {
            type: "object" as const,
            properties: {
              id: { type: "string" as const },
              command: { type: "string" as const },
              cwd: { type: "string" as const },
              timeoutMs: { type: "number" as const },
              definitionPaths: { type: "array" as const, items: { type: "string" as const } }
            },
            required: ["command"],
            additionalProperties: false
          }
        },
        artifactPaths: { type: "array" as const, items: { type: "string" as const } },
        allowedRepairPaths: { type: "array" as const, items: { type: "string" as const } },
        maxAttempts: { type: "number" as const }
      },
      required: ["objective", "checks", "artifactPaths"],
      additionalProperties: false
    }
  },
  required: ["task"],
  additionalProperties: false
};

export const taskVerificationSchema = z.object({
  objective: z.string().trim().min(1),
  context: z.string().trim().min(1).optional(),
  checks: z.array(z.object({
    id: z.string().trim().min(1).optional(),
    command: z.string().trim().min(1),
    cwd: z.string().trim().min(1).optional(),
    timeoutMs: z.number().int().min(1).max(600_000).optional(),
    definitionPaths: z.array(z.string().trim().min(1)).optional()
  }).strict()).min(1),
  artifactPaths: z.array(z.string().trim().min(1)).min(1),
  allowedRepairPaths: z.array(z.string().trim().min(1)).min(1).optional(),
  maxAttempts: z.number().int().min(1).max(10).optional()
}).strict().transform((value): TaskVerificationContract => ({
  version: 1,
  objective: value.objective,
  context: value.context,
  checks: value.checks.map((check, index) => ({
    id: check.id ?? `check-${String(index + 1)}`,
    command: check.command,
    cwd: check.cwd,
    timeoutMs: check.timeoutMs,
    definitionPaths: check.definitionPaths ?? []
  })),
  artifactPaths: value.artifactPaths,
  allowedRepairPaths: value.allowedRepairPaths ?? value.artifactPaths,
  maxAttempts: value.maxAttempts ?? 2
}));

const subagentSchema = z.object({
  task: z.string().min(1).max(20_000),
  description: z.string().trim().min(1).max(120).optional(),
  name: z.string().trim().min(1).max(80).optional(),
  agent: z.string().trim().min(1).max(64).optional(),
  background: z.boolean().optional(),
  isolation: z.literal("worktree").optional(),
  constraints: z.array(z.string().trim().min(1)).max(100).optional(),
  verification: taskVerificationSchema.optional()
}).strict();

export type SubagentToolInput = z.infer<typeof subagentSchema>;

const safeBuiltinCapabilities = new Set([
  "filesystem.read",
  "filesystem.list",
  "filesystem.search"
]);
const workspaceBuiltinCapabilities = new Set([
  ...safeBuiltinCapabilities,
  "filesystem.write",
  "filesystem.edit",
  "filesystem.delete",
  "filesystem.move",
  "shell.execute"
]);
const maxSubagentReadBytes = 256 * 1024;
const maxSubagentTextChars = 64_000;

export interface SubagentOptions {
  workspaceRoot: string;
  config: AgentConfig;
  permissionManager?: PermissionManager;
  getModelSettings: (modelAlias?: string) => ModelSettings;
  loadAgentDefinitions?: () => Promise<SubagentDefinition[]>;
  toolRegistry: ToolRegistry;
  /** 按编辑模式重建 Read 时交给它，见 ToolContext.readPage；没有时 Read 在本进程内读。 */
  readPage?: ToolContext["readPage"];
  onUsage?: ModelUsageObserver;
  onRequestMetrics?: ModelRequestObserver;
  goalBudgetStopped?: (context: ModelRequestContext | undefined) => boolean;
  runTask?: (input: SubagentToolInput, context: ToolExecutionContext) => Promise<unknown>;
  readTaskResult?: (input: { taskRunId: string; waitMs?: number; afterRevision?: number }, context: ToolExecutionContext) => Promise<unknown>;
  communication?: TaskCommunication;
  cancelTask?: (taskRunId: string, reason?: string) => unknown;
  /** 后台任务没有人在场确认：返回 ask 或 deny 的调用直接停下，把原因交回父会话。 */
  toolGate?: AgentRuntimeContext["toolGate"];
}

export function createSubagentTool(options: SubagentOptions): Tool<SubagentToolInput, unknown> {
  return {
    name: "Task",
    description: "Launch a focused, bounded worker. Add verification only when the delegated work has explicit deterministic acceptance checks; a normal Worker return then remains a candidate until those checks pass.",
    promptSnippet: "Delegate complex or isolated work to a focused, bounded worker",
    promptGuidelines: [
      "Keep simple one-step requests in the current run; delegate when isolation, specialist focus, or independent execution will help.",
      "Give the worker a concrete goal, relevant constraints, and a finite deliverable; summarize its result to the user when it returns.",
      "Use isolation: worktree for independent file changes that must not alter the parent checkout. Review and merge the returned branch explicitly; successful completion does not merge it.",
      "Include a short description of the task in the user's language for the card title. Keep the full instructions in task; name is an optional worker nickname, not the task description.",
      "Use background for independent tasks. Retain each taskRunId; progress and completion notices arrive at safe parent boundaries without starting idle parent turns. Use `biny task message <taskRunId> <message> --session <current-session-id> --json` for corrections, TaskStatus for a necessary bounded wait, and `biny task cancel <taskRunId> --json` for work no longer needed. Use `biny task continue <taskRunId> <message> --session <current-session-id> --json` only for explicitly authorized additional work from a completed report.",
      "Preserve user-specified acceptance conditions exactly. Put them in verification.checks; do not replace them with easier inferred checks.",
      "If a verified task returns needs_approval, report the exact approvalId, command, cwd, and reason. Do not claim completion or approve it yourself."
    ],
    parameters: subagentParameters,
    schema: subagentSchema,
    source: "subagent",
    capability: "subagent.workspace",
    risk: "execute",
    resolveExecution(args) {
      return {
        accesses: ToolAccesses.all(),
        display: {
          kind: "generic",
          summary: args.agent ? `Delegate to subagent ${args.agent}` : "Delegate repository task",
          detail: args.task
        },
        description: "Runs a focused workspace subagent within its allowed tool scope and the parent session's permissions.",
        approvalRule: "Task",
        async execute(context): Promise<unknown> {
          if (!options.runTask) throw new Error("Task execution is unavailable in this runtime.");
          return await options.runTask(args, context);
        }
      };
    }
  };
}

export function createTaskStatusTool(options: SubagentOptions): Tool<{ taskRunId: string; waitMs?: number; afterRevision?: number }, unknown> {
  return {
    name: "TaskStatus",
    description: "Read a task created by this session, including bounded output, revision, recent messages, verification status and retained worktree details. Detailed execution and full evidence stay in the child record. waitMs waits up to 60000ms for a revision change or terminal/blocked status; afterRevision is the last revision you saw. A wait timeout leaves the child running. This never resumes, retries, approves, or creates work.",
    promptSnippet: "Read or wait for a delegated task result",
    promptGuidelines: [
      "Use TaskStatus when a previous verified Task call returned needs_approval or another non-terminal status.",
      "For verified tasks, report completion only when the status is completed and verification evidence is passed. Ordinary completion means the worker returned; check its claims against the available evidence."
    ],
    parameters: {
      type: "object",
      properties: {
        taskRunId: { type: "string", minLength: 1, description: "The TaskRun id returned by Task." },
        waitMs: { type: "integer", minimum: 0, maximum: 60_000, description: "Wait for an update for at most 60000ms; defaults to zero." },
        afterRevision: { type: "integer", minimum: 0, description: "The last task revision observed." }
      },
      required: ["taskRunId"],
      additionalProperties: false
    },
    schema: z.object({ taskRunId: z.string().trim().min(1), waitMs: z.number().int().min(0).max(60_000).optional(), afterRevision: z.number().nonnegative().refine(Number.isInteger).optional() }).strict(),
    source: "subagent",
    capability: "subagent.workspace",
    risk: "read",
    resolveExecution(args) {
      return {
        accesses: ToolAccesses.none(),
        display: { kind: "generic", summary: "Read task status", detail: args.taskRunId },
        description: "Reads persisted TaskRun status and evidence without changing execution state.",
        approvalRule: "TaskStatus",
        async execute(context): Promise<unknown> {
          if (!options.readTaskResult) throw new Error("TaskRun status is unavailable in this runtime.");
          return await options.readTaskResult(args, context);
        }
      };
    }
  };
}

export function createTaskCancelTool(options: SubagentOptions): Tool {
  return {
    name: "TaskCancel",
    description: "Cancel a child task created by this session. Dispatched tool side effects are not undone.",
    parameters: { type: "object", properties: { taskRunId: { type: "string" }, message: { type: "string", description: "Optional cancellation reason." } }, required: ["taskRunId"], additionalProperties: false },
    schema: z.object({ taskRunId: z.string().trim().min(1), message: z.string().trim().min(1).max(8_000).optional() }).strict(),
    source: "subagent", capability: "subagent.workspace", risk: "execute",
    resolveExecution(args: { taskRunId: string; message?: string }) {
      return { accesses: ToolAccesses.none(), display: { kind: "generic", summary: "TaskCancel", detail: args.taskRunId },
        description: "TaskCancel", approvalRule: "TaskCancel",
        async execute(context): Promise<unknown> {
          if (!options.communication) throw new Error("Task communication is unavailable.");
          options.communication.assertOwnership(args.taskRunId, context?.sessionId);
          if (!options.cancelTask) throw new Error("Task cancellation is unavailable.");
          return options.cancelTask(args.taskRunId, args.message);
        }
      };
    }
  };
}

export async function runSubagentTask(
  options: SubagentOptions,
  task: string,
  signal?: AbortSignal,
  accessMode: SubagentAccessMode = "read-only",
  agentName?: string,
  execution?: WorkerExecution
): Promise<string> {
  const prepared = await prepareSubagentTask(options, task, accessMode, agentName, execution);
  try { return await prepared.run(signal); }
  finally { await prepared.close(); }
}

export interface PreparedSubagentTask {
  run(signal?: AbortSignal): Promise<string>;
  close(): Promise<void>;
}

export async function prepareSubagentTask(
  input: SubagentOptions, task: string, accessMode: SubagentAccessMode,
  agentName?: string, execution?: WorkerExecution
): Promise<PreparedSubagentTask> {
  const toolRegistry = new ToolRegistry();
  for (const entry of input.toolRegistry.listEntries()) toolRegistry.register(entry.tool, entry.source);
  const options = { ...input, config: structuredClone(input.config), toolRegistry,
    permissionManager: input.permissionManager ?? new PermissionManager(input.config.permission) };
  const settings = options.config.extensions.subagent;
  const definition = await resolveSubagentDefinition(options, agentName);
  const { runtime, explicit, command, fallback } = await resolveCoderRuntime({
    config: options.config, workspaceRoot: options.workspaceRoot, definition, accessMode, permissionMode: options.permissionManager.getStatus().mode,
    sessionGoal: execution?.sessionGoalId !== undefined, resume: execution?.resume === true
  });
  if (runtime !== "builtin") {
    // 信任记录只覆盖声明了 runtime 的项目 Agent，靠模型指向 ACP 的定义不能绕过它。
    if (explicit && definition?.scope === "project" && definition.runtime === undefined) {
      throw new Error(`Project agent "${definition.name}" (${definition.path}) uses a model from an ACP provider. Add \`runtime: acp\` to it, review it, then run \`biny config trust\` in this workspace.`);
    }
    if (definition && projectAgentNeedsTrust(definition) && !await isProjectAgentTrusted(options.workspaceRoot, definition)) {
      throw new Error(`Project agent "${definition.name}" (${definition.path}) selects the external ${runtime} runtime, which runs outside Biny permission checks and denyPaths. `
        + "Review it, then run `biny config trust` in this workspace to allow it.");
    }
    return await prepareExternalSubagent(options, task, accessMode, runtime, definition, execution, command);
  }
  const modelSettings = options.getModelSettings(definition?.model);
  const modelAlias = definition?.model ?? subagentModelAlias(options.config);
  const allowedTools = definition?.tools
    ? settings.allowedTools.filter((toolName) => definition.tools?.includes(toolName))
    : settings.allowedTools;
  const instructions = buildSubagentSystemPrompt(accessMode, definition);
  const permissionStatus = options.permissionManager.getStatus();
  const entries = createSubagentTools(options.toolRegistry, allowedTools, {
    accessMode, editing: { mode: resolveEditingMode(options.config.chat.hashlineEdit, modelSettings.applyPatchProtocol), context: { workspaceRoot: options.workspaceRoot, ignore: options.config.workspace.ignore, readPage: options.readPage } }
  });
  if (execution?.communication) entries.push(createWorkerReportTool(execution.communication));
  const session = execution ? await WorkerSession.open(execution, task, options.workspaceRoot, {
    modelAlias, provider: modelSettings.model.provider, providerAlias: modelSettings.model.providerAlias,
    modelId: modelSettings.model.modelId, reasoning: modelSettings.reasoning, providerOptions: modelSettings.providerOptions,
    providerType: options.config.providers[modelSettings.model.providerAlias ?? ""]?.type,
    providerBaseUrl: options.config.providers[modelSettings.model.providerAlias ?? ""]?.baseUrl,
    maxOutputTokens: subagentMaxOutputTokens(options.config, modelSettings.maxOutputTokens, modelAlias),
    maxSteps: settings.maxSteps, inactivityTimeoutMs: settings.inactivityTimeoutMs, maxCostUsd: settings.maxCostUsd, pricing: options.config.models[modelAlias]?.pricing,
    permission: options.config.permission, permissionStatus: { mode: permissionStatus.mode, allowTools: permissionStatus.allowTools, allowPaths: permissionStatus.allowPaths,
      allowedCommands: permissionStatus.allowedCommands, allowedActions: permissionStatus.allowedActions }, sandbox: options.config.sandbox,
    accessMode, allowedTools, tools: entries.map((tool) => ({ name: tool.name, parameters: tool.parameters, description: tool.description })),
    ignore: options.config.workspace.ignore
  }, instructions, { provider: modelSettings.model.provider, id: modelSettings.model.modelId }) : undefined;
  try { await session?.replayModelRequestUsage(options.onRequestMetrics); }
  catch (error) { await session?.close(); throw error; }
  let started = false;
  let closed = false;
  let running: Promise<string> | undefined;
  return {
    async run(signal) {
      if (started || closed) throw new Error("Prepared Worker execution has already started or closed.");
      started = true;
      running = (async () => {
        if (session?.output !== undefined) return session.output;
        if (session?.usages.length) enforceSubagentCostBudget(options.config, sumNativeUsage(session.usages), modelAlias);
        if (session && execution?.communication) {
          const pending = execution.communication.pending();
          await session.receiveMessages(pending);
          execution.communication.delivered(pending.map((message) => message.id));
        }
        const finalMessage = session?.messages.at(-1);
        if (session && finalMessage?.role === "assistant" && !finalMessage.content.some((part) => part.type === "toolCall")
          && (execution?.communication?.seal() ?? true)) {
          const output = completedSubagentOutput(finalMessage);
          await session.complete(output);
          return output;
        }
        if (session && subagentCostBudgetReached(options.config, session.usages, modelAlias)) throw new SubagentTaskIncompleteError("cost_budget", "");
        return await runNativeSubagentTask(options, task, modelSettings, modelAlias, definition, signal, accessMode, allowedTools, session, execution?.communication);
      })().then((output) => fallback === undefined ? output : `${output}\n\n[Coding Agent] ${fallback}`);
      return await running;
    },
    async close() {
      closed = true;
      await running?.catch(() => undefined);
      await session?.close();
    }
  };
}

async function runNativeSubagentTask(
  options: SubagentOptions & { permissionManager: PermissionManager },
  task: string,
  modelSettings: ModelSettings,
  modelAlias: string,
  definition: SubagentDefinition | undefined,
  signal: AbortSignal | undefined,
  accessMode: SubagentAccessMode,
  allowedTools: readonly string[],
  session?: WorkerSession,
  communication?: WorkerCommunication
): Promise<string> {
  if (modelSettings.model.supportsTools === false) {
    throw new Error(`Subagent model ${modelAlias} does not support tools.`);
  }
  const scheduler = new ToolScheduler<unknown>({
    maxConcurrency: options.config.agent.maxConcurrentTools,
    maxQueuedTasks: options.config.agent.maxQueuedToolCalls
  });
  const inactivity = new AbortController();
  signal = signal ? AbortSignal.any([signal, inactivity.signal]) : inactivity.signal;
  let activityTimer: ReturnType<typeof setTimeout> | undefined;
  let watching = false;
  const reportActivity = (): void => {
    if (!watching || signal.aborted) return;
    clearTimeout(activityTimer);
    activityTimer = setTimeout(() => {
      inactivity.abort(new SubagentTaskIncompleteError("inactivity_timeout", "Worker stopped after no model output or tool progress."));
    }, options.config.extensions.subagent.inactivityTimeoutMs);
  };
  let blocked: SubagentTaskIncompleteError | undefined;
  const tools = createSubagentTools(options.toolRegistry, allowedTools, {
    accessMode, scheduler, session,
    permission: { manager: options.permissionManager, workspaceRoot: options.workspaceRoot },
    toolGate: options.toolGate,
    onBlocked: (error) => { blocked ??= error; },
    onActivity: reportActivity,
    editing: { mode: resolveEditingMode(options.config.chat.hashlineEdit, modelSettings.applyPatchProtocol), context: { workspaceRoot: options.workspaceRoot, ignore: options.config.workspace.ignore, readPage: options.readPage } }
  });
  if (communication) tools.push(createWorkerReportTool(communication, session));
  // 账号登录的访问令牌会在长任务中途过期，每一步请求前都先准备好。
  const prepareModel = modelSettings.model.prepareTextRequest && (async () => await modelSettings.model.prepareTextRequest!(signal));
  const prepared = await prepareModel?.();
  const instructions = buildSubagentSystemPrompt(accessMode, definition);
  const previousUsages = session?.usages ?? [];
  const usages: AgentUsage[] = [];
  const assistantTexts: string[] = [];
  let lastAssistant: AgentAssistantMessage | undefined;
  let fatalError: string | undefined;
  let stopReason: string | undefined;
  let usageFailure: Error | undefined;
  const requestContext = session?.requestContext();
  const loop = vercelAgentLoopContinue({
    systemPrompt: instructions,
    messages: session?.messages ?? [{ role: "user", content: task }],
    tools
  }, {
    model: prepared ?? modelSettings.model,
    vercelModel: prepared?.vercelModel ?? modelSettings.vercelModel,
    maxRetries: modelSettings.maxRetries,
    tools,
    prepareNextTurn: prepareModel && (async () => ({ model: await prepareModel() })),
    modelOptions: {
      maxOutputTokens: subagentMaxOutputTokens(options.config, modelSettings.maxOutputTokens, modelAlias),
      reasoning: modelSettings.reasoning,
      providerOptions: modelSettings.providerOptions,
      timeoutMs: modelSettings.timeoutMs,
      requestContext,
      onRequestMetrics: async (metrics) => {
        if (metrics.usage) usages.push(metrics.usage);
        try {
          await session?.recordModelRequest(metrics);
        } finally {
          try { await options.onRequestMetrics?.(metrics); }
          catch (error) { usageFailure = error instanceof Error ? error : new Error(String(error)); }
        }
      }
    },
    maxSteps: options.config.extensions.subagent.maxSteps === undefined
      ? undefined : Math.max(1, options.config.extensions.subagent.maxSteps - (session?.startedSteps ?? 0)),
    onRequestContext: async () => {
      if (usageFailure) throw usageFailure;
      if (options.goalBudgetStopped?.(requestContext)) throw new SubagentTaskIncompleteError("goal_budget", "");
      await session?.beforeRequest(options.config.extensions.subagent.maxSteps);
    },
    beforeToolExecution: (message) => { session?.setAssistant(message); },
    persistStep: async (turn) => { await session?.persistStep(turn); },
    getSteeringMessages: async (): Promise<AgentMessage[]> => {
      const pending = communication?.pending() ?? [];
      if (!pending.length) return [];
      if (!session) throw new Error("Task messages require a durable Worker session.");
      const messages = await session.receiveMessages(pending);
      communication?.delivered(pending.map((message) => message.id));
      return messages;
    },
    shouldStopAfterTurn: async (turn) => {
      session?.assertCanContinue();
      if (blocked) return true;
      if (usageFailure) throw usageFailure;
      lastAssistant = turn.message;
      if (options.goalBudgetStopped?.(requestContext)) { stopReason = "goal_budget"; return true; }
      if (subagentCostBudgetReached(options.config, [...previousUsages, ...usages], modelAlias)) return true;
      return !turn.message.content.some((part) => part.type === "toolCall") && (communication?.seal() ?? true);
    }
  }, signal);
  watching = true;
  reportActivity();
  try {
    for await (const event of loop) {
      reportActivity();
      if (event.type === "error" && event.fatal) fatalError = event.error;
      if (event.type === "error" && event.reason === "step_limit") stopReason = "step_limit";
      if (event.type === "turn_end") {
        lastAssistant = event.message;
        const text = agentMessageText(event.message);
        if (text) assistantTexts.push(text);
      }
    }
  } finally {
    watching = false;
    clearTimeout(activityTimer);
    const usage = usages.length ? sumNativeUsage(usages) : undefined;
    if (usage) await options.onUsage?.(usage, "subagent", modelAlias);
  }
  session?.assertCanContinue();
  if (usageFailure) throw usageFailure;
  if (signal?.aborted) throw abortReason(signal);
  if (blocked) throw blocked;
  if (fatalError) throw new Error(fatalError);
  const usage = usages.length ? sumNativeUsage(usages) : undefined;
  if (usage) {
    enforceSubagentCostBudget(options.config, sumNativeUsage([...previousUsages, ...usages]), modelAlias);
  }
  if (!lastAssistant) throw new Error("Subagent produced no assistant message.");
  if (stopReason === "step_limit") throw new SubagentTaskIncompleteError("step_limit", redactSecrets(assistantTexts.join("\n\n")));
  if (communication?.pending().length) throw new SubagentTaskIncompleteError("messages_pending", "Worker budget ended before pending messages were processed.");
  if (lastAssistant.content.some((part) => part.type === "toolCall")) {
    throw new SubagentTaskIncompleteError(stopReason ?? "tool-calls", redactSecrets(assistantTexts.join("\n\n")));
  }
  const safeOutput = completedSubagentOutput(lastAssistant);
  await session?.complete(safeOutput);
  return safeOutput;
}

function completedSubagentOutput(message: AgentAssistantMessage): string {
  const output = redactSecrets(agentMessageText(message));
  if (message.stopReason !== "stop") {
    throw new SubagentTaskIncompleteError(message.stopReason ?? "missing_terminal_event", output);
  }
  return output;
}

function createWorkerReportTool(communication: WorkerCommunication, session?: WorkerSession): AgentTool {
  return {
    name: "TaskReport", description: "Send a material finding, progress update or blocker to the parent in at most 2000 characters. This does not finish the task or trigger a parent model request.",
    parameters: { type: "object", properties: { message: { type: "string", maxLength: 2000 } }, required: ["message"], additionalProperties: false },
    executionMode: "sequential",
    async execute(toolCallId, args) {
      const input = z.object({ message: z.string().trim().min(1).max(2000) }).strict().parse(args);
      const report = async (beforeDispatch?: () => Promise<void>): Promise<AgentToolResult> => {
        await beforeDispatch?.();
        const message = communication.report(input.message, toolCallId);
        return { content: [{ type: "text", text: JSON.stringify(message) }], details: message };
      };
      return session ? await session.executeTool("TaskReport", toolCallId, args, "idempotent", report) : await report();
    }
  };
}

export function buildSubagentSystemPrompt(
  accessMode: SubagentAccessMode,
  definition?: SubagentDefinition
): string {
  const accessInstructions = accessMode === "workspace"
    ? [
      "You may inspect, implement, repair, and validate the assigned task with the workspace tools exposed to you.",
      "Keep edits limited to the assigned task. Preserve unrelated worktree changes and do not perform cleanup for its own sake."
    ]
    : [
      "You may inspect the repository with the read, search, and git-inspection tools exposed to you.",
      "This is a read-only assignment. Do not modify, delete, move, or execute anything outside the tools actually exposed to you."
    ];
  return [
    "You are a focused, bounded worker inside Biny. You are not the primary conversational agent; complete the task in the user message and return a useful handoff.",
    "",
    "WORK STYLE:",
    "- Understand the concrete goal and finish line before acting.",
    "- Inspect the relevant repository state before making conclusions or changes.",
    "- Use tools for evidence. Never invent file contents, command output, edits, research, or completion.",
    "- Work autonomously within the assigned scope. Do not ask the parent to repeat a clear task.",
    ...accessInstructions.map((instruction) => `- ${instruction}`),
    "",
    "BOUNDARIES:",
    "- The available tools, runtime permissions, project instructions, and verified facts are binding.",
    "- Never request or expose secrets, credentials, tokens, passwords, environment files, config.json, or unrelated private data.",
    "- Do not use network access, long-running processes, coding-agent CLIs, or another subagent.",
    "- Use shell commands only when exposed and for finite work required by the assigned task, including running the program you changed.",
    "",
    "HANDOFF:",
    "- When TaskReport is available, use it for material progress, findings or blockers. Parent messages arrive between model steps; preserve the original task scope and permissions.",
    "- Return concise, grounded findings with the exact paths inspected or changed.",
    "- Include validation commands and their actual results; distinguish verified facts, blockers, and follow-up suggestions.",
    "- Permission denial or required approval stops execution. Do not try alternate commands to bypass it; return the blocker to the parent.",
    "- If the task cannot be completed, explain the precise blocker and leave the workspace in a recoverable state.",
    ...(definition ? ["", `NAMED SPECIALIST ROLE — ${definition.name}:`, definition.prompt] : [])
  ].join("\n");
}

export function createSubagentTools(
  registry: ToolRegistry,
  allowedTools: readonly string[],
  options: CreateSubagentToolsOptions = {}
): AgentTool[] {
  let blocked: SubagentTaskIncompleteError | undefined;
  const allowed = new Set(allowedTools);
  const accessMode = options.accessMode ?? "read-only";
  const capabilities = accessMode === "workspace" ? workspaceBuiltinCapabilities : safeBuiltinCapabilities;
  let entries = registry.listEntries().filter(({ tool: entry, source }) => source === "builtin"
    && isToolModelVisible(entry)
    && entry.capability && capabilities.has(entry.capability)
    && (accessMode !== "read-only" || entry.risk === "read") && allowed.has(entry.name));
  if (options.editing) entries = routeEditingTools(entries, options.editing.context, options.editing.mode);
  return entries.flatMap(({ tool: entry }) => {
    const nativeTool: AgentTool = {
      name: entry.name,
      providerTool: entry.providerTool,
      description: entry.description,
      parameters: entry.parameters,
      executionMode: entry.risk === "read" ? "parallel" : "sequential",
      execute: async (toolCallId, args, signal) => {
        const execute = async (beforeDispatch?: () => Promise<void>): Promise<AgentToolResult> => {
          const parsed = entry.schema.parse(args);
          if (blocked) throw blocked;
          try { assertSafeToolInput(entry.name, parsed, accessMode); }
          catch (error) {
            blocked = new SubagentTaskIncompleteError("permission_denied", error instanceof Error ? error.message : String(error));
            options.onBlocked?.(blocked);
            throw blocked;
          }
          const resolved = await entry.resolveExecution(parsed);
          if ("isError" in resolved) {
            return { content: [{ type: "text", text: stringifySubagentValue(resolved.result) }], details: resolved.result, isError: true };
          }
          const gate = await options.toolGate?.(entry.name, entry.capability, parsed);
          if (gate) {
            blocked = new SubagentTaskIncompleteError(gate.decision === "ask" ? "approval_required" : "permission_denied", gate.reason);
            options.onBlocked?.(blocked);
            throw blocked;
          }
          const authorize = (): void => {
            if (blocked) throw blocked;
            if (!options.permission) {
              if (entry.risk !== "read") throw new Error("Workspace worker tools require a permission authority.");
              return;
            }
            const { manager, workspaceRoot } = options.permission;
            const declaredPath = resolved.accesses?.find((access) => access.kind === "file")?.path;
            const permissionArgs = isRecord(parsed) && typeof parsed.path === "string" && declaredPath
              ? { ...parsed, path: toWorkspaceRelative(workspaceRoot, declaredPath) } : parsed;
            const request = {
              ...analyzePermissionRequest({ toolName: entry.name, args: permissionArgs,
                projectRoot: workspaceRoot, sessionId: options.session?.sessionId ?? "subagent",
                toolRisk: entry.risk, fileChange: resolved.fileChange }),
              approvalRule: permissionApprovalFingerprint(resolved.approvalRule, permissionArgs)
            };
            const evaluation = manager.evaluate(request);
            if (evaluation.decision !== "allow") {
              blocked = new SubagentTaskIncompleteError(evaluation.decision === "ask" ? "approval_required" : "permission_denied",
                redactSecrets(`${entry.name}: ${evaluation.reason}\n${JSON.stringify({ path: request.targetPath, destinationPath: request.secondaryTargetPath, command: request.command })}`).slice(0, 2000));
              options.onBlocked?.(blocked);
              throw blocked;
            }
          };
          const result = await executeNativeSubagentTool(entry.name, resolved, toolCallId, signal, options.scheduler,
            async () => { authorize(); await beforeDispatch?.(); },
            createToolOperationId(options.session?.sessionId ?? "subagent", toolCallId), options.permission?.manager.getDeniedPaths(), options.onActivity);
          const sanitized = sanitizeToolResult(entry.name, result);
          return { content: [{ type: "text", text: stringifySubagentValue(sanitized) }], details: sanitized };
        };
        if (options.session) return await options.session.executeTool(entry.name, toolCallId, args, entry.risk === "read" ? "safe" : "unsafe", execute);
        try { return await execute(); }
        catch (error) {
          return { content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }], isError: true };
        }
      }
    };
    return [nativeTool];
  });
}

async function executeNativeSubagentTool(
  toolName: string,
  execution: RunnableToolExecution,
  toolCallId: string,
  signal: AbortSignal | undefined,
  scheduler?: ToolScheduler<unknown>,
  beforeDispatch?: () => Promise<void>,
  operationId = createToolOperationId("subagent", toolCallId),
  deniedPaths?: readonly string[],
  onActivity?: () => void
): Promise<unknown> {
  const execute = async (): Promise<unknown> => {
    if (toolName === "Read") {
      const filePath = execution.accesses?.find((access) => access.kind === "file")?.path;
      if (filePath) {
        const stat = await fs.stat(filePath);
        if (stat.size > maxSubagentReadBytes) {
          throw new Error(`Subagent Read limit exceeded (${String(stat.size)} bytes; max ${String(maxSubagentReadBytes)}). Use search instead.`);
        }
      }
    }
    signal?.throwIfAborted();
    await beforeDispatch?.();
    return await execution.execute({ toolCallId, operationId, signal, deniedPaths, onUpdate: onActivity });
  };
  return scheduler
    ? await scheduler.schedule({ accesses: execution.accesses ?? ToolAccesses.all(), signal, start: execute })
    : await execute();
}

function sumNativeUsage(usages: readonly AgentUsage[]): AgentUsage {
  return {
    inputTokens: sumUsageField(usages, "inputTokens"),
    outputTokens: sumUsageField(usages, "outputTokens"),
    totalTokens: sumUsageField(usages, "totalTokens"),
    reasoningTokens: sumUsageField(usages, "reasoningTokens"),
    cacheReadTokens: sumUsageField(usages, "cacheReadTokens"),
    cacheWriteTokens: sumUsageField(usages, "cacheWriteTokens")
  };
}

function sumUsageField(usages: readonly AgentUsage[], field: keyof AgentUsage): number | undefined {
  const values = usages.map((usage) => usage[field]).filter((value): value is number => typeof value === "number");
  return values.length ? values.reduce((total, value) => total + value, 0) : undefined;
}

function agentMessageText(message: AgentAssistantMessage): string {
  return message.content.filter((part) => part.type === "text").map((part) => part.text).join("");
}

function stringifySubagentValue(value: unknown): string {
  if (typeof value === "string") return value;
  try { return JSON.stringify(value) ?? ""; } catch { return String(value); }
}

async function resolveSubagentDefinition(options: SubagentOptions, agentName?: string): Promise<SubagentDefinition | undefined> {
  if (!agentName) return undefined;
  const definitions = await options.loadAgentDefinitions?.() ?? [];
  const definition = findSubagentDefinition(definitions, agentName);
  if (!definition) {
    const known = definitions.map((entry) => entry.name).join(", ") || "none";
    throw new Error(`Unknown named subagent: ${agentName}. Available definitions: ${known}.`);
  }
  return definition;
}

export interface CreateSubagentToolsOptions {
  permission?: { manager: PermissionManager; workspaceRoot: string };
  toolGate?: AgentRuntimeContext["toolGate"];
  onBlocked?: (error: SubagentTaskIncompleteError) => void;
  onActivity?: () => void;
  editing?: { mode: EditingMode; context: ToolContext };
  accessMode?: SubagentAccessMode;
  scheduler?: ToolScheduler<unknown>;
  session?: WorkerSession;
}

export function createReadOnlyTools(registry: ToolRegistry, allowedTools: readonly string[]): AgentTool[] {
  return createSubagentTools(registry, allowedTools, { accessMode: "read-only" });
}

export function enforceSubagentCostBudget(config: AgentConfig, usage: AgentUsage, modelAlias?: string): void {
  const budget = config.extensions.subagent.maxCostUsd;
  if (budget === undefined) return;
  const alias = modelAlias ?? subagentModelAlias(config);
  const cost = calculateUsageCost(usageSnapshot(usage), config.models[alias]?.pricing);
  if (!cost.known || cost.costUsd === undefined) {
    throw new Error(`Cannot enforce the subagent cost stop threshold for ${alias}: model pricing is incomplete.`);
  }
  if (cost.costUsd > budget) {
    throw new Error(`Subagent cost $${cost.costUsd.toFixed(6)} exceeded the configured $${budget.toFixed(6)} stop threshold.`);
  }
}

export function subagentCostBudgetReached(config: AgentConfig, usages: readonly AgentUsage[], modelAlias?: string): boolean {
  const budget = config.extensions.subagent.maxCostUsd;
  if (budget === undefined) return false;
  const alias = modelAlias ?? subagentModelAlias(config);
  const pricing = config.models[alias]?.pricing;
  let totalCostUsd = 0;
  for (const usage of usages) {
    const cost = calculateUsageCost(usageSnapshot(usage), pricing);
    if (!cost.known || cost.costUsd === undefined) {
      throw new Error(`Cannot enforce the subagent cost stop threshold for ${alias}: model pricing is incomplete.`);
    }
    totalCostUsd += cost.costUsd;
  }
  return totalCostUsd >= budget;
}

export function subagentMaxOutputTokens(config: AgentConfig, modelMaxOutputTokens?: number, modelAlias?: string): number {
  const settings = config.extensions.subagent;
  const configuredLimit = Math.min(settings.maxOutputTokens, modelMaxOutputTokens ?? settings.maxOutputTokens);
  if (settings.maxCostUsd === undefined) return configuredLimit;
  const outputPrice = config.models[modelAlias ?? subagentModelAlias(config)]?.pricing?.outputPerMillionTokens;
  if (outputPrice === undefined) throw new Error("Cannot derive the subagent output limit from the cost stop threshold: model output pricing is incomplete.");
  if (outputPrice === 0) return configuredLimit;
  const budgetTokenLimit = Math.max(1, Math.floor((settings.maxCostUsd * 1_000_000) / outputPrice));
  return Math.min(configuredLimit, budgetTokenLimit);
}

export function isSensitiveSubagentPath(value: string): boolean {
  const normalized = value.trim().replaceAll("\\", "/").replace(/^\.\//, "");
  if (isProtectedCredentialPath(normalized)) return true;
  return normalized.split("/").some((segment) => {
    const lower = segment.toLowerCase().replace(/^"|"$/g, "");
    return lower === ".biny" || lower === ".agent" || lower === ".ssh" || lower === ".npmrc" || lower === ".netrc" || lower.startsWith(".env");
  });
}

function assertSafeToolInput(toolName: string, input: unknown, accessMode: SubagentAccessMode): void {
  if (!isRecord(input)) return;
  if (toolName === "apply_patch" && isRecord(input.operation)) {
    assertSafeToolInput("Edit", input.operation, accessMode);
  }
  if (typeof input.path === "string" && isSensitiveSubagentPath(input.path)) {
    throw new Error(`Subagent access denied for protected path: ${input.path}`);
  }
  if (toolName === "Bash") {
    if (accessMode !== "workspace") throw new Error("Subagent command execution is not available in read-only mode.");
    if (input.background === true) throw new Error("Subagent Bash only permits finite foreground validation commands.");
  }
}

function sanitizeToolResult(toolName: string, result: unknown): unknown {
  if (toolName === "Glob" && isRecord(result) && Array.isArray(result.files)) {
    return { ...result, files: result.files.filter((file): file is string => typeof file === "string" && !isSensitiveSubagentPath(file)) };
  }
  if (toolName === "Grep" && isRecord(result) && Array.isArray(result.matches)) {
    return {
      ...result,
      matches: result.matches
        .filter((match) => !isRecord(match) || typeof match.path !== "string" || !isSensitiveSubagentPath(match.path))
        .map(redactUnknown)
    };
  }
  return redactUnknown(result);
}

function redactUnknown(value: unknown): unknown {
  if (typeof value === "string") {
    const redacted = redactSecrets(value);
    return redacted.length <= maxSubagentTextChars
      ? redacted
      : `${redacted.slice(0, maxSubagentTextChars)}\n[truncated by subagent tool limit]`;
  }
  if (Array.isArray(value)) return value.map(redactUnknown);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, redactUnknown(entry)]));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function subagentModelAlias(config: AgentConfig): string {
  return builtinSubagentModel(config) ?? config.defaultModel;
}

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error("Subagent task was cancelled.");
}
