import type { MessageReaction } from "../session/reactions.js";
import { hasNativeMediaContent } from "../attachments/input.js";
import { createRunDeadlineSignal } from "./runDeadline.js";
import { validateRunOptions, parseRunVerification, withRunTaskGuidance, resolveRunDeadlineBudget, runVerificationApproval, closureStopReason, type RunCommandOptions, type RunCommandResult } from "./oneShot.js";
import type { ToolOptimization } from "../session/toolOptimization.js";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { AgentAttachment, AgentSessionInfo, ResumedAgentSession } from "../agent/AgentSession.js";
import type { ModelManager } from "../llm/ModelManager.js";
import type { AttachmentReference } from "../attachments/store.js";
import type { AgentCapabilitySelection } from "../agent/capabilitySelection.js";
import {
  AgentTurnCancellationError,
  type AgentPermissionResult,
  type AgentSessionEvent,
  type AgentTurnCancellationReason,
  type AgentTurnOutcome,
  type AgentTurnStatus,
  type AgentTurnStopReason,
  type AssistantNotice,
  type BlockedReason
} from "../agent/types.js";
import { isFullYesConfirmation } from "../permission/confirmation.js";
import type { PermissionAction, PermissionResult } from "../permission/PermissionManager.js";
import type { ToolInputDisplay } from "../tools/types.js";
import { redactSecrets, redactSensitiveValue } from "../utils/secrets.js";
import { AgentEventBus } from "./AgentEventBus.js";
import { createCommandRuntime, type CommandRuntime, type CommandRuntimeOptions } from "./CommandRuntime.js";
import { resolveSessionFile, sessionIdFromFile } from "../session/store.js";
import type { SessionTurnStatusEvent } from "../session/recorder.js";
import { SessionLeaseStore, type SessionLease } from "./SessionLease.js";
import type { RuntimeEventAuthority, RuntimeRunRecord } from "./RuntimeAuthority.js";
import type {
  ActiveRunSnapshot,
  AgentHostEvent,
  AgentPermissionEventRequest,
  AgentRuntimeUpdate,
  InteractiveRunState,
  InteractiveRuntimeSnapshot,
  PendingPermissionSnapshot,
  QueuedRunMessageSnapshot,
  RuntimeOperation
} from "./agentEvents.js";
import { reduceInteractiveRunState } from "./agentEvents.js";
import { toBackgroundProcessSnapshot } from "./ManagedProcessService.js";
import { perfNow, recordPerfPhase } from "../observability/perfTiming.js";

export interface SubmittedAgentRun {
  runId: string;
  messageId: string;
  completion: Promise<AgentRunOutcome>;
}

export interface RuntimeRequestIds {
  allowUserInput?: boolean;
  runId?: string;
  messageId?: string;
  turnId?: string;
  parentRunId?: string;
  continuationSource?: string;
  retryOfMessageId?: string;
  replaceUserMessageId?: string;
  /** 合并进这一轮的排队消息。 */
  queuedMessageIds?: string[];
}

/** 排队消息自己的发送选项，没有指定的沿用上一轮。 */
export interface QueuedRunOptions {
  promptContext?: string;
  capabilitySelection?: AgentCapabilitySelection;
  fastMode?: boolean;
}

export interface QueuedAgentMessage {
  runId: string;
  messageId: string;
  delivery: "steer" | "queue";
}

export interface AgentRunOutcome extends AgentTurnOutcome {
  runId: string;
  durationMs: number;
}

export interface InteractiveAgentRuntimeOptions {
  shutdownDrainMs?: number;
  sessionLeases?: SessionLeaseStore;
  runtimeAuthority?: RuntimeEventAuthority;
}

export interface InteractiveAgentHost {
  runtime: InteractiveAgentRuntime;
  commands: CommandRuntime;
}

/** Desktop、TUI 和 Unix socket 客户端共享的最小交互运行时形状。 */
/**
 * 这些来源的回合按「用户不在场」执行（个人助手的五类档位和后台规则生效）：定时任务、目标与计划推进、后台任务回报、
 * 个人助手的后台运行，以及这类回合里排队接着跑的消息（auto:）。
 */
export function isUnattendedContinuation(continuationSource: string | undefined): boolean {
  return /^(?:automation:|graph:|plan-wake:|goal:|task-report:|personal-run:|personal-followup:|auto:)/u.test(continuationSource ?? "");
}

/** 会话目标和排队的消息按用户不在场执行，但文字是用户自己写的，记录和界面仍当作用户消息。 */
function isUserWritten(continuationSource: string | undefined): boolean {
  return /^(?:goal:|auto:message_queue$)/u.test(continuationSource ?? "");
}

/** 不是用户写的输入：不在场的回合，以及项目里的事交给你看之前的那遍检查、做完后项目对话接着安排的那一轮和自己修 PR 检查的那一轮（用户在场，工具规则不变）。 */
function isAutomaticMessage(continuationSource: string | undefined): boolean {
  return isUnattendedContinuation(continuationSource) && !isUserWritten(continuationSource) || /^project-work-(?:check|relay|fix):/u.test(continuationSource ?? "");
}

export interface InteractiveRuntimeHandle {
  submitPrompt(input: string, attachments?: AgentAttachment[], requestIds?: RuntimeRequestIds, promptContext?: string, capabilitySelection?: AgentCapabilitySelection, modelRoute?: "tool", fastMode?: boolean): SubmittedAgentRun;
  submitUserPrompt?(input: string, attachments?: AgentAttachment[], requestIds?: RuntimeRequestIds, promptContext?: string, capabilitySelection?: AgentCapabilitySelection, modelRoute?: "tool", fastMode?: boolean): SubmittedAgentRun;
  submitFollowupTurn?(requestIds: RuntimeRequestIds): SubmittedAgentRun;
  /** 不带用户消息的回合：后台任务结论由任务通知在回合开始时注入。 */
  submitTaskReportTurn?(requestIds: RuntimeRequestIds): SubmittedAgentRun;
  /** 不带用户消息、也不调用模型的回合：把后台写好的结论直接贴进会话。 */
  submitNoticeTurn?(notice: AssistantNotice, requestIds: RuntimeRequestIds): SubmittedAgentRun;
  /** Host 内部监督回合：输入只进入本轮上下文，不写成新的 user_message。 */
  submitSupervisionTurn?(input: string, requestIds: RuntimeRequestIds, promptContext?: string): SubmittedAgentRun;
  /** 给这条会话里的一条消息加或删一个表情；返回这条消息现在的表情。 */
  react?(messageId: string, change: { emoji: string; by: "user" | "assistant"; remove?: boolean; ifNone?: boolean }): Promise<MessageReaction[]>;
  steer(input: string, attachments?: AgentAttachment[], requestIds?: RuntimeRequestIds): Promise<QueuedAgentMessage>;
  enqueue(input: string, attachments?: AgentAttachment[], requestIds?: RuntimeRequestIds, options?: QueuedRunOptions): Promise<QueuedAgentMessage>;
  updateQueuedRunMessage?(messageId: string, input: string): Promise<void>;
  removeQueuedRunMessage?(messageId: string): Promise<void>;
  moveQueuedRunMessage?(messageId: string, targetMessageId: string, placeAfter: boolean): Promise<void>;
  takeHeldQueue?(): HeldQueue | undefined;
  restoreHeldQueue?(held: HeldQueue): void;
  steerQueuedRunMessage?(messageId: string): Promise<void>;
  /** 对排队中的一条消息先回一句。answered 表示这句就是答案，一问一答在本轮结束后写进会话。 */
  sayAside?(messageId: string, reply: string, answered: boolean): void;
  sendQueuedRunMessagesNow?(): Promise<void>;
  continueInterruptedTurn(): Promise<AgentRunOutcome | undefined>;
  startInterruptedTurn(requestIds?: RuntimeRequestIds, mode?: "exact" | "newTurn"): Promise<SubmittedAgentRun | undefined>;
  waitForIdle(): Promise<void>;
  cancelCurrentRun(reason: AgentTurnCancellationReason): void;
  cancelRun(runId: string, reason: AgentTurnCancellationReason): boolean;
  answerPermission(requestId: string, result: PermissionResult): void;
  requestUserInput?(input: unknown, scope?: string): Promise<unknown>;
  claimSession(session: string): Promise<void>;
  releaseSessionClaim(session?: string): Promise<void>;
  resumeSession(session: string): Promise<ResumedAgentSession>;
  startDraft(): Promise<AgentSessionInfo>;
  switchMessageVersion(messageId: string, direction: "prev" | "next"): Promise<void>;
  runExclusiveOperation<T>(operation: RuntimeOperation, execute: (signal: AbortSignal) => Promise<T>): Promise<T>;
  startBackgroundOperation<T extends { completion: Promise<unknown> }>(
    operation: RuntimeOperation,
    start: (signal: AbortSignal) => T
  ): T;
  executeOneShot(input: string, attachments: AgentAttachment[], options: RunCommandOptions, runId: string): Promise<RunCommandResult & { output: string }>;
  compactConversation(hint?: string): Promise<string>;
  getSnapshot(): InteractiveRuntimeSnapshot;
  subscribe(listener: (update: AgentRuntimeUpdate) => void): () => void;
  close(): Promise<void>;
}

interface BackgroundOperation {
  completion: Promise<unknown>;
}

interface AgentRun extends ActiveRunSnapshot {
  allowUserInput: boolean;
  turnId: string;
  startedAtMs: number;
  continuation: boolean;
  emptyTurn: boolean;
  emotionAnalysis: boolean;
  attachments: AgentAttachment[];
  promptContext?: string;
  capabilitySelection?: AgentCapabilitySelection;
  fastMode?: boolean;
  modelRoute?: "tool";
  modelOverride?: ModelManager;
  retryOfMessageId?: string;
  replaceUserMessageId?: string;
  replacementUserMessageId?: string;
  supervision: boolean;
  planSupervision: boolean;
  source?: "auto";
  /** 随用户消息保存的来源；只有不是用户自己写的提示词才标 auto。 */
  messageSource?: "auto";
  /** 贴结论的回合：不调用模型，直接把这条消息写进会话。 */
  notice?: AssistantNotice;
  queuedMessageIds?: string[];
}

interface PendingPermission extends PendingPermissionSnapshot {
  resolve(result: AgentPermissionResult): void;
}

interface ActiveTool {
  startedAtMs: number;
}

interface RuntimeQueuedMessage {
  messageId: string;
  input: string;
  attachments: AgentAttachment[];
  options: QueuedRunOptions;
  /** 忙时先回的那句。 */
  aside?: { reply: string; answered: boolean };
}

/** 暂停后留着的队列，以及它接着的那一轮。 */
export interface HeldQueue {
  messages: RuntimeQueuedMessage[];
  run: AgentRun;
}

interface SessionLeaseState {
  lease: SessionLease | undefined;
}

export class InteractiveAgentRuntime {
  private static readonly defaultShutdownDrainMs = 2_000;
  private readonly updates = new AgentEventBus<AgentRuntimeUpdate>();
  private readonly sessionLeases: SessionLeaseStore | undefined;
  private readonly runtimeAuthority: RuntimeEventAuthority | undefined;
  private sessionLease: SessionLease | undefined;
  private sessionWriterClaim: SessionLease | undefined;
  private lastInfo: AgentSessionInfo | undefined;
  private state: InteractiveRunState = { kind: "idle" };
  private revision = 0;
  private readonly tools = new Map<string, ActiveTool>();
  private pendingPermission: PendingPermission | undefined;
  private activeExecution: { run: AgentRun; controller: AbortController; completion: Promise<AgentRunOutcome> } | undefined;
  private queuedMessages: RuntimeQueuedMessage[] = [];
  private heldQueueRun: AgentRun | undefined;
  private queuedMessageStartCompletion: Promise<void> | undefined;
  private sendQueuedMessagesWithoutDelay = false;
  private activeOperation: { controller?: AbortController; completion: Promise<void> } | undefined;
  private closePromise: Promise<void> | undefined;
  private commandRuntimeClosePromise: Promise<void> | undefined;
  private oneShot: { runId: string; controller: AbortController } | undefined;
  private closed = false;
  private readonly shutdownDrainMs: number;
  private resourceChangeUnsubscribe: (() => void) | undefined;
  private goalChangeUnsubscribe: (() => void) | undefined;
  private processChangeUnsubscribe: (() => void) | undefined;
  private goalSessionId: string | undefined;
  private goalSnapshot: InteractiveRuntimeSnapshot["sessionGoal"];

  constructor(
    private readonly commandRuntime: CommandRuntime,
    options: InteractiveAgentRuntimeOptions = {}
  ) {
    this.shutdownDrainMs = options.shutdownDrainMs ?? InteractiveAgentRuntime.defaultShutdownDrainMs;
    if (!Number.isSafeInteger(this.shutdownDrainMs) || this.shutdownDrainMs < 0) {
      throw new Error("shutdownDrainMs must be a non-negative safe integer.");
    }
    this.sessionLeases = options.sessionLeases;
    this.runtimeAuthority = options.runtimeAuthority ?? commandRuntime.runtimeAuthority;
    this.resourceChangeUnsubscribe = commandRuntime.subscribeResourceChanges?.(() => this.publishSnapshot());
    this.goalChangeUnsubscribe = commandRuntime.sessionGoals?.subscribe?.((sessionId) => {
      if (this.closed || this.snapshotInfo().sessionId !== sessionId) return;
      this.goalSessionId = undefined;
      this.publishSnapshot();
    });
    this.processChangeUnsubscribe = commandRuntime.managedProcesses?.subscribe?.(() => {
      if (!this.closed) this.publishSnapshot();
    });
    commandRuntime.agent.setOnRecipeReady?.((notice) => {
      this.emit({
        type: "recipe.ready",
        sessionId: this.commandRuntime.agent.getInfo().sessionId,
        runId: notice.runId ?? "",
        timestamp: new Date().toISOString(),
        recipe: notice.recipe
      });
    });
    commandRuntime.agent.setOnSkillExtractionUpdate?.((notice) => {
      this.emit({
        type: "skill_extraction.updated",
        sessionId: notice.sessionId,
        runId: notice.runId,
        timestamp: new Date().toISOString(),
        stage: notice.stage,
        skillName: notice.skillName,
        skillDescription: notice.skillDescription,
        updated: notice.updated
      });
    });
    commandRuntime.agent.setOnTitleGenerated?.((sessionId, title) => {
      this.emit({ type: "session.title", sessionId, title, runId: "", timestamp: new Date().toISOString() });
    });
    commandRuntime.agent.setOnReactionsChanged?.((sessionId, messageId, reactions) => {
      this.emit({ type: "message.reactions", sessionId, messageId, reactions, runId: "", timestamp: new Date().toISOString() });
    });
    commandRuntime.agent.setOnMemoryExtractionFailing?.((sessionId, failure) => {
      this.emit({ type: "memory.extraction_failing", sessionId, failure, runId: "", timestamp: new Date().toISOString() });
    });
    commandRuntime.agent.setOnMemoriesChanged?.((sessionId, messageId, memories) => {
      this.emit({ type: "message.memories", sessionId, messageId, memories, runId: "", timestamp: new Date().toISOString() });
    });
  }

  private getInfo(): AgentSessionInfo {
    const info = this.commandRuntime.agent.getInfo();
    this.lastInfo = info;
    return info;
  }

  submitPrompt(
    input: string,
    attachments: AgentAttachment[] = [],
    requestIds?: RuntimeRequestIds,
    promptContext?: string,
    capabilitySelection?: AgentCapabilitySelection,
    modelRoute?: "tool",
    fastMode?: boolean
  ): SubmittedAgentRun {
    return this.startRun(input, attachments, false, requestIds, undefined, promptContext, capabilitySelection, false, false, false, modelRoute, fastMode);
  }

  submitUserPrompt(
    input: string,
    attachments: AgentAttachment[] = [],
    requestIds?: RuntimeRequestIds,
    promptContext?: string,
    capabilitySelection?: AgentCapabilitySelection,
    modelRoute?: "tool",
    fastMode?: boolean
  ): SubmittedAgentRun {
    // 重试按原消息重放、编辑替换原消息正文，二者都不是新输入；队列留到它们结束后作为独立一轮投递。
    const held = this.activeExecution || requestIds?.retryOfMessageId !== undefined ? [] : this.queuedMessages.filter((item) => !item.aside?.answered);
    if (!held.length) return this.submitPrompt(input, attachments, requestIds, promptContext, capabilitySelection, modelRoute, fastMode);
    this.queuedMessages = this.queuedMessages.filter((item) => item.aside?.answered);
    const merged = [...held.map((item) => item.input), input].filter((content) => content.trim()).join("\n\n");
    const queuedMessageIds = held.map((item) => item.messageId);
    try {
      const submitted = this.startRun(merged, [...held.flatMap((item) => item.attachments), ...attachments], false, { ...requestIds, queuedMessageIds }, undefined,
        promptContext, capabilitySelection, false, false, false, modelRoute, fastMode);
      this.heldQueueRun = undefined;
      return submitted;
    } catch (error) {
      this.queuedMessages = [...held, ...this.queuedMessages];
      throw error;
    } finally {
      this.publishSnapshot();
    }
  }

  submitFollowupTurn(requestIds: RuntimeRequestIds): SubmittedAgentRun {
    return this.startRun("继续推进当前会话目标，按完整目标逐项核对当前事实与完成证据。", [], false, requestIds, undefined, undefined, undefined, true);
  }

  submitTaskReportTurn(requestIds: RuntimeRequestIds): SubmittedAgentRun {
    return this.startRun("", [], false, requestIds, undefined, undefined, undefined, false, true);
  }

  async react(messageId: string, change: { emoji: string; by: "user" | "assistant"; remove?: boolean; ifNone?: boolean }): Promise<MessageReaction[]> {
    if (this.closed) throw new Error("Agent runtime is closed.");
    return await this.commandRuntime.agent.react(messageId, change);
  }

  submitNoticeTurn(notice: AssistantNotice, requestIds: RuntimeRequestIds): SubmittedAgentRun {
    if (!notice.content.trim()) throw new Error("Notice content cannot be empty.");
    return this.startRun("", [], false, requestIds, undefined, undefined, undefined, false, true, false, undefined, undefined, notice);
  }

  submitSupervisionTurn(input: string, requestIds: RuntimeRequestIds, promptContext?: string): SubmittedAgentRun {
    return this.startRun(
      input,
      [],
      false,
      requestIds,
      undefined,
      promptContext,
      { tools: ["Bash", "TaskStatus"], skills: "none" },
      true,
      false,
      true
    );
  }

  async steer(input: string, attachments: AgentAttachment[] = [], requestIds?: RuntimeRequestIds): Promise<QueuedAgentMessage> {
    return await this.queueMessage(input, attachments, "steer", requestIds);
  }

  async enqueue(input: string, attachments: AgentAttachment[] = [], requestIds?: RuntimeRequestIds, options: QueuedRunOptions = {}): Promise<QueuedAgentMessage> {
    return await this.queueMessage(input, attachments, "queue", requestIds, options);
  }

  private async queueMessage(
    input: string,
    attachments: AgentAttachment[],
    delivery: "steer" | "queue",
    requestIds?: RuntimeRequestIds,
    options: QueuedRunOptions = {}
  ): Promise<QueuedAgentMessage> {
    if (this.closed) throw new Error("Agent runtime is closed.");
    const run = this.activeExecution?.run;
    if (!run || this.state.kind !== "runs") throw new Error("There is no active run to receive a queued message.");
    if (!input.trim() && !attachments.length) throw new Error("Queued message cannot be empty.");
    const messageId = requestIds?.messageId ?? randomUUID();
    if (delivery === "steer") {
      await this.commandRuntime.agent.queueSteering(messageId, input, attachments);
      if (this.activeExecution?.run === run) this.emit({ ...this.eventBase(run), type: "steering.accepted", messageId, content: redactSecrets(input) });
    } else {
      const item: RuntimeQueuedMessage = { messageId, input, attachments: attachments.map((attachment) => ({ ...attachment })), options };
      this.queuedMessages.push(item);
      this.publishSnapshot();
      try {
        await this.commandRuntime.agent.saveQueuedMessage(messageId, input, item.attachments, { runId: run.runId, turnId: run.turnId });
      } catch (error) {
        const index = this.queuedMessages.indexOf(item);
        // 已经随下一轮发出的消息会由那一轮保存。
        if (index >= 0) {
          this.queuedMessages.splice(index, 1);
          this.publishSnapshot();
          throw error;
        }
      }
    }
    return { runId: run.runId, messageId, delivery };
  }

  async updateQueuedRunMessage(messageId: string, input: string): Promise<void> {
    const item = this.requireQueuedMessage(messageId);
    const content = input.trim();
    if (!content && !item.attachments.length) throw new Error("Queued message cannot be empty.");
    item.input = content;
    this.publishSnapshot();
    await this.commandRuntime.agent.updateSavedQueuedMessage(messageId, { queuedContent: content });
  }

  async removeQueuedRunMessage(messageId: string): Promise<void> {
    const index = this.queuedMessages.findIndex((item) => item.messageId === messageId);
    if (index < 0) throw new Error("Queued message is no longer pending.");
    this.queuedMessages.splice(index, 1);
    this.publishSnapshot();
    await this.commandRuntime.agent.updateSavedQueuedMessage(messageId, { queuedState: "removed" });
  }

  async moveQueuedRunMessage(messageId: string, targetMessageId: string, placeAfter: boolean): Promise<void> {
    const from = this.queuedMessages.findIndex((item) => item.messageId === messageId);
    const over = this.queuedMessages.findIndex((item) => item.messageId === targetMessageId);
    if (from < 0 || over < 0) throw new Error("Queued message is no longer pending.");
    let target = placeAfter ? over + 1 : over;
    if (from < target) target -= 1;
    if (target === from) return;
    const [item] = this.queuedMessages.splice(from, 1);
    if (!item) return;
    this.queuedMessages.splice(target, 0, item);
    this.publishSnapshot();
  }

  async steerQueuedRunMessage(messageId: string): Promise<void> {
    const run = this.activeExecution?.run;
    const index = this.queuedMessages.findIndex((item) => item.messageId === messageId);
    const item = this.queuedMessages[index];
    if (!item || index < 0) throw new Error("Queued message is no longer pending.");
    this.queuedMessages.splice(index, 1);
    try {
      await this.commandRuntime.agent.queueSteering(item.messageId, item.input, item.attachments, true, item.aside?.reply);
      if (run && this.activeExecution?.run === run) this.emit({ ...this.eventBase(run), type: "steering.accepted", messageId, content: redactSecrets(item.input) });
    } catch (error) {
      this.queuedMessages.splice(Math.min(index, this.queuedMessages.length), 0, item);
      throw error;
    } finally {
      this.publishSnapshot();
    }
  }

  sayAside(messageId: string, reply: string, answered: boolean): void {
    const run = this.activeExecution?.run;
    if (!run) throw new Error("There is no active run to answer beside.");
    const item = this.requireQueuedMessage(messageId);
    item.aside = { reply, answered };
    this.emit({ ...this.eventBase(run), type: "message.aside", messageId, content: redactSecrets(item.input), reply: redactSecrets(reply) });
  }

  async sendQueuedRunMessagesNow(): Promise<void> {
    if (!this.queuedMessages.length) return;
    const run = this.activeExecution?.run;
    const completion = this.activeExecution?.completion;
    const held = this.heldQueueRun;
    if (!run && held && this.state.kind === "idle") {
      if (this.getInfo().sessionId !== held.sessionId) throw new Error("Queued messages belong to another session.");
      this.startQueuedMessageRun(held, true);
      return;
    }
    this.sendQueuedMessagesWithoutDelay = true;
    if (!run || !completion || !this.cancelRun(run.runId, "replaced")) {
      this.sendQueuedMessagesWithoutDelay = false;
      throw new Error("There is no active run to stop before sending queued messages.");
    }
    await completion.then(() => undefined, () => undefined);
  }

  private requireQueuedMessage(messageId: string): RuntimeQueuedMessage {
    const item = this.queuedMessages.find((candidate) => candidate.messageId === messageId);
    if (!item) throw new Error("Queued message is no longer pending.");
    return item;
  }

  private queuedMessageSnapshots(): QueuedRunMessageSnapshot[] {
    return this.queuedMessages.map((item) => ({
      messageId: item.messageId,
      content: item.input,
      attachmentCount: item.attachments.length,
      ...(item.aside?.answered ? { answered: true as const } : {})
    }));
  }

  private scheduleQueuedMessageRun(previousRun: AgentRun): void {
    if (this.closed || !this.queuedMessages.length) return;
    if (this.sendQueuedMessagesWithoutDelay) {
      this.sendQueuedMessagesWithoutDelay = false;
      this.startQueuedMessageRun(previousRun);
      return;
    }
    const completion: Promise<void> = new Promise<void>((resolve) => setTimeout(resolve, 100)).then(async () => {
      try {
        while (this.queuedMessageStartCompletion === completion && !this.closed && this.queuedMessages.length) {
          const operation = this.activeOperation?.completion;
          if (!operation) break;
          await operation;
        }
        if (this.queuedMessageStartCompletion !== completion || this.closed || !this.queuedMessages.length) return;
        let sessionId: string;
        try {
          sessionId = this.getInfo().sessionId;
        } catch (error) {
          try { this.commandRuntime.agent.recordError(error); } catch {}
          return;
        }
        if (sessionId !== previousRun.sessionId) return;
        this.startQueuedMessageRun(previousRun);
      } finally {
        if (this.queuedMessageStartCompletion === completion) this.queuedMessageStartCompletion = undefined;
      }
    });
    this.queuedMessageStartCompletion = completion;
  }

  /** 重建运行时会换掉这个对象，暂停后留着的队列交给新的。 */
  takeHeldQueue(): HeldQueue | undefined {
    const run = this.heldQueueRun;
    if (!run || !this.queuedMessages.length) return undefined;
    const messages = this.queuedMessages;
    this.queuedMessages = [];
    this.heldQueueRun = undefined;
    return { messages, run };
  }

  restoreHeldQueue(held: HeldQueue): void {
    this.queuedMessages = held.messages;
    this.heldQueueRun = held.run;
    this.publishSnapshot();
  }

  private startQueuedMessageRun(previousRun: AgentRun, throwOnFailure = false): void {
    if (this.closed) return;
    if (this.queuedMessages.some((item) => item.aside?.answered)) { this.recordAnsweredMessage(previousRun); return; }
    const options = this.queuedMessages[0]?.options;
    if (!options) return;
    // 选项不同的消息不能合成一轮，留到这一轮之后。
    const other = this.queuedMessages.findIndex((item) => !isDeepStrictEqual(item.options, options));
    const queued = this.queuedMessages.splice(0, other < 0 ? this.queuedMessages.length : other);
    const input = queued.map((item) => item.input).filter((content) => content.trim()).join("\n\n");
    const attachments = queued.flatMap((item) => item.attachments);
    try {
      this.startRun(
        input || "请分析这些附件。",
        attachments,
        false,
        // 用户不在场的回合里排队的消息接着按用户不在场执行：后台会话里追加的指令不能绕过个人助手的档位。
        {
          messageId: queued[0]!.messageId, queuedMessageIds: queued.map((item) => item.messageId),
          parentRunId: previousRun.runId, continuationSource: previousRun.source === "auto" ? "auto:message_queue" : "message_queue", allowUserInput: previousRun.allowUserInput
        },
        undefined,
        options.promptContext,
        options.capabilitySelection ?? previousRun.capabilitySelection,
        false,
        false,
        false,
        undefined,
        options.fastMode ?? previousRun.fastMode
      );
      this.heldQueueRun = undefined;
    } catch (error) {
      this.queuedMessages = [...queued, ...this.queuedMessages];
      if (throwOnFailure) throw error;
      this.commandRuntime.agent.recordError(error);
    } finally {
      this.publishSnapshot();
    }
  }

  /** 把忙时已经回过的一问一答写成普通的一轮，不调用模型。 */
  private recordAnsweredMessage(previousRun: AgentRun): void {
    const index = this.queuedMessages.findIndex((item) => item.aside?.answered);
    const [item] = this.queuedMessages.splice(index, 1);
    if (!item?.aside) return;
    try {
      this.startRun(item.input, item.attachments, false, {
        messageId: item.messageId, queuedMessageIds: [item.messageId], parentRunId: previousRun.runId,
        continuationSource: previousRun.source === "auto" ? "auto:message_queue" : "message_queue"
      }, undefined, undefined, undefined, false, false, false, undefined, undefined, { content: item.aside.reply, metadata: {} });
    } catch (error) {
      this.queuedMessages.splice(index, 0, item);
      this.commandRuntime.agent.recordError(error);
    } finally {
      this.publishSnapshot();
    }
  }

  async continueInterruptedTurn(): Promise<AgentRunOutcome | undefined> {
    const submitted = await this.startInterruptedTurn();
    return submitted?.completion;
  }

  async startInterruptedTurn(requestIds?: RuntimeRequestIds, mode: "exact" | "newTurn" = "exact"): Promise<SubmittedAgentRun | undefined> {
    if (this.state.kind !== "idle" || this.activeExecution) {
      throw new Error("Cannot continue an interrupted turn while the runtime is busy.");
    }
    const interrupted = await this.commandRuntime.agent.interruptedTurn();
    if (!interrupted) return undefined;
    if (mode === "newTurn" && await this.commandRuntime.agent.isPausedInterruptedTurn(interrupted)) {
      return this.startRun("", [], false, requestIds, undefined, undefined, undefined, false, true);
    }
    return this.startRun(interrupted.prompt, [], true, requestIds, interrupted.turnId);
  }

  private startRun(
    input: string,
    attachments: AgentAttachment[],
    continuation: boolean,
    requestIds?: RuntimeRequestIds,
    continuationTurnId?: string,
    promptContext?: string,
    capabilitySelection?: AgentCapabilitySelection,
    supervision = false,
    emptyTurn = false,
    planSupervision = false,
    modelRoute?: "tool",
    fastMode?: boolean,
    notice?: AssistantNotice
  ): SubmittedAgentRun {
    if (this.closed) throw new Error("Agent runtime is closed.");
    if (this.state.kind === "maintenance") {
      throw new Error(`Cannot submit a prompt while ${publicOperationName(this.state.operation)} is running.`);
    }
    if (this.state.kind === "runs" || this.activeExecution) {
      throw new Error("Cannot submit a prompt while the runtime is busy.");
    }
    if (!input.trim() && !hasNativeMediaContent(attachments) && !emptyTurn && !continuation) throw new Error("Agent prompt cannot be empty.");
    this.commandRuntime.refreshExtensionTools?.();
    const sessionId = this.getInfo().sessionId;
    this.acquireSessionLease(sessionId);
    const runId = requestIds?.runId ?? randomUUID();
    const existingAuthorityRun = this.runtimeAuthority?.getRun(runId);
    const turnId = continuationTurnId ?? requestIds?.turnId ?? existingAuthorityRun?.turnId ?? randomUUID();
    const messageId = requestIds?.messageId ?? randomUUID();
    const startedAtMs = Date.now();
    const run: AgentRun = {
      allowUserInput: requestIds?.allowUserInput === true,
      sessionId,
      runId,
      turnId,
      messageId,
      input,
      attachments: attachments.map((attachment) => ({ ...attachment })),
      status: "thinking",
      startedAt: new Date(startedAtMs).toISOString(),
      startedAtMs,
      continuation,
      emptyTurn,
      emotionAnalysis: !emptyTurn && !supervision
        && !continuation
        && requestIds?.retryOfMessageId === undefined
        && requestIds?.continuationSource === undefined,
      promptContext,
      capabilitySelection,
      fastMode,
      modelRoute,
      retryOfMessageId: requestIds?.retryOfMessageId,
      replaceUserMessageId: requestIds?.replaceUserMessageId,
      replacementUserMessageId: requestIds?.replaceUserMessageId === undefined ? undefined : randomUUID(),
      queuedMessageIds: requestIds?.queuedMessageIds,
      supervision,
      planSupervision,
      notice,
      // 后台任务回报的回合没有用户消息，标成 auto 只用于按「用户不在场」执行。
      source: isUnattendedContinuation(requestIds?.continuationSource) ? "auto" : undefined,
      messageSource: isAutomaticMessage(requestIds?.continuationSource) ? "auto" : undefined
    };
    const controller = new AbortController();
    try {
      const admission = this.runtimeAuthority?.startRun({
        runId,
        sessionId,
        turnId,
        createdAt: run.startedAt,
        parentRunId: requestIds?.parentRunId,
        continuationSource: requestIds?.continuationSource,
        payload: {
          input,
          continuation,
          emptyTurn,
          messageId,
          retryOfMessageId: requestIds?.retryOfMessageId,
          replaceUserMessageId: requestIds?.replaceUserMessageId,
          supervision
        }
      });
      if (admission && !admission.created) {
        this.releaseSessionLeaseIfIdle();
        if (admission.terminalStatus !== undefined) return submittedExistingRun(admission, messageId);
        throw new Error(`Runtime run ${runId} was already admitted; refusing to execute it again.`);
      }
    } catch (error) {
      this.releaseSessionLeaseIfIdle();
      throw error;
    }
    this.queuedMessageStartCompletion = undefined;
    let resolveCompletion!: (outcome: AgentRunOutcome) => void;
    let rejectCompletion!: (error: unknown) => void;
    const completion = new Promise<AgentRunOutcome>((resolve, reject) => {
      resolveCompletion = resolve;
      rejectCompletion = reject;
    });
    const active = { run, controller, completion };
    this.activeExecution = active;
    this.state = { kind: "runs", activeRun: {
      sessionId, runId, messageId, input, status: run.status,
      startedAt: run.startedAt, retryOfMessageId: run.retryOfMessageId, queuedMessageIds: run.queuedMessageIds
    } };
    let execution: Promise<AgentRunOutcome>;
    try {
      this.commandRuntime.captureRunResourceSnapshot?.(runId);
      void this.commandRuntime.refreshSkills().catch(() => undefined);
      execution = this.executeRun(run, controller.signal);
    } catch (error) {
      execution = Promise.reject(error);
    }
    void execution
      .catch(async (error: unknown) => {
        try {
          return await this.failUncaughtRun(run, error);
        } catch (terminalError) {
          return await this.recoverTerminalProjection(run, terminalError);
        }
      })
      .finally(() => {
        this.commandRuntime.releaseRunResourceSnapshot?.(runId);
        if (this.activeExecution === active) this.activeExecution = undefined;
        // 暂停后其余排队消息留着，已经回过的那几句仍要写进会话。
        const held = cancellationReason(controller.signal) === "paused" ? run : run.notice ? this.heldQueueRun : undefined;
        this.heldQueueRun = held && this.queuedMessages.length ? held : undefined;
        if (!held || this.queuedMessages.some((item) => item.aside?.answered)) this.scheduleQueuedMessageRun(run);
        this.releaseSessionLeaseIfIdle();
      }).then(resolveCompletion, rejectCompletion);
    return { runId, messageId, completion };
  }

  cancelCurrentRun(reason: AgentTurnCancellationReason): void {
    if (this.activeExecution) this.cancelRun(this.activeExecution.run.runId, reason);
    else if (this.state.kind === "maintenance") this.activeOperation?.controller?.abort();
  }

  async waitForIdle(): Promise<void> {
    try {
      while (this.activeExecution || this.state.kind === "maintenance" || this.queuedMessageStartCompletion) {
        if (this.activeExecution) {
          await this.activeExecution.completion;
        } else if (this.activeOperation) {
          await this.activeOperation.completion;
        } else if (this.queuedMessageStartCompletion) {
          await this.queuedMessageStartCompletion;
        } else {
          await new Promise<void>((resolve) => queueMicrotask(resolve));
        }
      }
    } finally {
      this.releaseSessionLeaseIfIdle();
    }
  }

  cancelRun(runId: string, reason: AgentTurnCancellationReason): boolean {
    if (this.oneShot?.runId === runId && this.state.kind === "maintenance") {
      this.oneShot.controller.abort(new AgentTurnCancellationError(reason));
      return true;
    }
    if (this.activeExecution?.run?.runId === runId) {
      const cancellation = new AgentTurnCancellationError(reason);
      this.commandRuntime.subagents?.cancelParent(this.activeExecution.run.runId, cancellation.message);
      this.pendingPermission?.resolve({ approved: false, action: "deny", scope: "once", message: cancellation.message, confirmation: undefined });
      this.pendingPermission = undefined;
      this.activeExecution?.controller?.abort(cancellation);
      return true;
    }
    return false;
  }

  answerPermission(requestId: string, result: PermissionResult): void {
    const pending = this.pendingPermission;
    if (!pending || pending.requestId !== requestId) throw new Error("Permission request is no longer pending.");
    const action = result.action ?? permissionActionForResult(result);
    if ((action === "allow_once" || action === "allow_always") !== result.approved) {
      throw new Error("Permission action does not match approved.");
    }
    if (action === "deny_with_reason" && !result.message?.trim()) {
      throw new Error("A denial reason is required.");
    }
    if (result.approved && pending.request.requireFullYes && !isFullYesConfirmation(result.confirmation ?? "")) {
      throw new Error("This operation requires the full word yes before it can be approved.");
    }
    pending.resolve({
      approved: result.approved,
      action,
      scope: result.scope,
      nextMode: result.nextMode,
      message: result.message,
      confirmation: result.confirmation
    });
    this.pendingPermission = undefined;
  }

  /** 还有排队消息时只能留在它们所属的会话里。 */
  private assertQueueSession(sessionId: string): void {
    if (this.queuedMessages.length > 0 && sessionId !== (this.heldQueueRun?.sessionId ?? this.getInfo().sessionId)) {
      throw new Error("Cannot switch sessions while queued messages are pending.");
    }
  }

  async claimSession(session: string): Promise<void> {
    if (this.closed) throw new Error("Agent runtime is closed.");
    const filePath = await resolveSessionFile(this.commandRuntime.persistenceRoot, session);
    const sessionId = sessionIdFromFile(filePath);
    this.assertQueueSession(sessionId);
    if (this.sessionWriterClaim?.sessionId === sessionId) return;
    if (this.state.kind !== "idle" || this.activeExecution) {
      if (this.sessionLease?.sessionId === sessionId) {
        this.sessionWriterClaim = this.sessionLease;
        return;
      }
      throw new Error("Cannot open another session while the runtime is busy.");
    }
    const previous = this.sessionWriterClaim;
    if (previous) {
      this.sessionWriterClaim = undefined;
      if (this.sessionLease === previous) this.sessionLease = undefined;
      previous.close();
    }
    if (!this.sessionLeases) return;
    const lease = this.sessionLeases.acquire(sessionId);
    this.sessionWriterClaim = lease;
  }

  async releaseSessionClaim(session?: string): Promise<void> {
    const claim = this.sessionWriterClaim;
    if (!claim || (session !== undefined && claim.sessionId !== session)) return;
    this.sessionWriterClaim = undefined;
    if (this.sessionLease === claim && (this.state.kind !== "idle" || this.activeExecution)) return;
    if (this.sessionLease === claim) this.sessionLease = undefined;
    claim.close();
  }

  async resumeSession(session: string): Promise<ResumedAgentSession> {
    const filePath = await resolveSessionFile(this.commandRuntime.persistenceRoot, session);
    const sessionId = sessionIdFromFile(filePath);
    if (this.state.kind !== "idle" || this.activeExecution) {
      throw new Error("Cannot start resume while the runtime is busy.");
    }
    this.assertQueueSession(sessionId);
    const alreadyClaimed = this.sessionWriterClaim?.sessionId === sessionId;
    await this.claimSession(sessionId);
    try {
      return await this.runMaintenanceOperation("resume", async () =>
        await this.commandRuntime.agent.resume(sessionId, this.queuedMessages.map((item) => item.messageId)), undefined, sessionId);
    } catch (error) {
      if (!alreadyClaimed) await this.releaseSessionClaim(sessionId);
      throw error;
    }
  }

  async startDraft(): Promise<AgentSessionInfo> {
    if (this.closed) throw new Error("Agent runtime is closed.");
    if (this.state.kind !== "idle" || this.activeExecution) {
      throw new Error("Cannot start a new session while the runtime is busy.");
    }
    await this.runMaintenanceOperation("draft", async () => await this.commandRuntime.agent.startNewSession());
    this.queuedMessages = [];
    await this.releaseSessionClaim();
    return this.getSnapshot().info;
  }

  async switchMessageVersion(messageId: string, direction: "prev" | "next"): Promise<void> {
    await this.runExclusiveOperation("message_version", async () => {
      await this.commandRuntime.agent.switchMessageVersion(messageId, direction);
    });
  }

  async runExclusiveOperation<T>(
    operation: RuntimeOperation,
    execute: (signal: AbortSignal) => Promise<T>
  ): Promise<T> {
    const controller = new AbortController();
    return await this.runMaintenanceOperation(
      operation,
      async () => await execute(controller.signal),
      controller
    );
  }

  startBackgroundOperation<T extends BackgroundOperation>(
    operation: RuntimeOperation,
    start: (signal: AbortSignal) => T
  ): T {
    const controller = new AbortController();
    const release = this.beginMaintenanceOperation(operation, controller);
    try {
      const submitted = start(controller.signal);
      void submitted.completion.then(release, release);
      return submitted;
    } catch (error) {
      release();
      throw error;
    }
  }

  async executeOneShot(input: string, attachments: AgentAttachment[], options: RunCommandOptions, runId: string): Promise<RunCommandResult & { output: string }> {
    validateRunOptions(options);
    if (this.oneShot || this.state.kind !== "idle") throw new Error("Runtime is busy.");
    const controller = new AbortController();
    this.oneShot = { runId, controller };
    const budget = options.deadlineAtMs === undefined ? undefined : resolveRunDeadlineBudget(options.deadlineAtMs, options.finalizationReserveMs);
    const deadline = budget ? createRunDeadlineSignal(budget.deadlineAtMs) : undefined;
    const workDeadline = budget && budget.finalizationReserveMs > 0 ? createRunDeadlineSignal(budget.workDeadlineAtMs, 0) : undefined;
    const signal = AbortSignal.any([controller.signal, ...(deadline ? [deadline.signal] : [])]);
    const attemptSignal = workDeadline ? AbortSignal.any([signal, workDeadline.signal]) : signal;
    const verification = parseRunVerification(options.verification);
    const prompt = withRunTaskGuidance(input, options.deadlineAtMs, options.finalizationReserveMs, verification ?? false);
    try {
      let turn: AgentTurnOutcome;
      let verified: Awaited<ReturnType<CommandRuntime["runTaskWithVerification"]>> | undefined;
      if (verification) {
        verified = await this.runExclusiveOperation("verification", async operationSignal => {
          const combined = AbortSignal.any([signal, operationSignal]);
          const permissionRun = this.standaloneRun(this.getInfo().sessionId, runId, input);
          const cancelPermission = () => {
            this.pendingPermission?.resolve({ approved: false, action: "deny", scope: "once" });
            this.pendingPermission = undefined;
          };
          combined.addEventListener("abort", cancelPermission, { once: true });
          try {
            combined.throwIfAborted();
            return await this.commandRuntime.runTaskWithVerification({ prompt, attachments, verification,
              signal: combined, attemptSignal: AbortSignal.any([attemptSignal, operationSignal]),
              confirmPermission: options.headless ? (async () => ({ approved: true, scope: "session" as const }))
                : request => this.waitForPermission(permissionRun, request)
            });
          } finally { combined.removeEventListener("abort", cancelPermission); cancelPermission(); }
        });
        turn = verified.turnOutcome ?? { status: verified.closure.status === "cancelled" ? "cancelled" : "incomplete", stopReason: closureStopReason(verified.closure.status), steps: 0, output: verified.closure.output ?? "" };
      } else {
        attemptSignal.throwIfAborted();
        const submitted = this.submitPrompt(prompt, attachments, { runId });
        const cancel = () => this.cancelRun(submitted.runId, "cancelled");
        attemptSignal.addEventListener("abort", cancel, { once: true });
        try { if (attemptSignal.aborted) cancel(); turn = await submitted.completion; }
        finally { attemptSignal.removeEventListener("abort", cancel); }
      }
      const info = this.getInfo();
      return { status: turn.status, stopReason: turn.stopReason, steps: turn.steps, error: turn.error,
        output: turn.output || verified?.closure.output || "", sessionId: info.sessionId, sessionFile: info.sessionFile,
        modelAlias: info.modelAlias, provider: info.provider, model: info.modelLabel,
        usage: this.commandRuntime.agent.usageSummary(), modelRequests: this.commandRuntime.agent.modelRequestSummary(),
        verificationStatus: verified?.closure.status ?? "not_run",
        deliveryStatus: verified ? verified.closure.status === "completed" ? "verified" : verified.closure.status : "unverified",
        verificationReason: verified?.closure.reason, verification: verified?.closure.evidence,
        approval: verified && verification ? runVerificationApproval(verified.closure.evidence, verification) : undefined,
        taskRunId: verified?.taskRunId };
    } finally {
      deadline?.dispose(); workDeadline?.dispose();
      if (this.oneShot?.runId === runId) this.oneShot = undefined;
    }
  }

  async compactConversation(hint?: string): Promise<string> {
    const controller = new AbortController();
    return await this.runMaintenanceOperation(
      "compact",
      async () => {
        const info = this.getInfo();
        const runId = randomUUID();
        const run = this.standaloneRun(info.sessionId, runId, hint ?? "Compact conversation");
        this.emit({
          ...this.eventBase(run),
          type: "compact.started",
          hint: hint === undefined ? undefined : redactSecrets(hint)
        });
        try {
          const rawSummary = await this.commandRuntime.agent.compactConversation(hint, controller.signal);
          const summary = redactSecrets(rawSummary);
          const context = await this.commandRuntime.agent.contextStatus();
          this.emit({ ...this.eventBase(run), type: "compact.completed", summary, context });
          return summary;
        } catch (error) {
          this.emit({
            ...this.eventBase(run),
            type: "compact.failed",
            error: redactSecrets(error instanceof Error ? error.message : String(error)),
            cancelled: controller.signal.aborted
          });
          throw error;
        }
      },
      controller
    );
  }

  getSnapshot(): InteractiveRuntimeSnapshot {
    const info = this.snapshotInfo();
    if (this.goalSessionId !== info.sessionId && !this.closed) {
      const goal = this.commandRuntime.sessionGoals?.get(info.sessionId);
      this.goalSnapshot = goal ? { objective: goal.objective, status: goal.status } : undefined;
      this.goalSessionId = info.sessionId;
    }
    const processes = this.closed ? [] : (this.commandRuntime.managedProcesses?.listSync?.() ?? []);
    const backgroundProcesses = processes.length > 0
      ? processes.map(toBackgroundProcessSnapshot)
      : undefined;
    return {
      revision: this.revision,
      info,
      permissionMode: this.commandRuntime.agent.getPermissionMode(),
      state: cloneRunState(this.state),
      queuedMessages: this.queuedMessageSnapshots(),
      resourceReadiness: this.commandRuntime.resourceSnapshot?.(),
      sessionGoal: this.goalSnapshot ? { ...this.goalSnapshot } : undefined,
      backgroundProcesses
    };
  }

  private snapshotInfo(): AgentSessionInfo {
    try {
      return this.getInfo();
    } catch (error) {
      if (this.lastInfo) return this.lastInfo;
      throw error;
    }
  }

  subscribe(listener: (update: AgentRuntimeUpdate) => void): () => void {
    return this.updates.subscribe(listener);
  }

  async requestUserInput(input: unknown, scope?: string): Promise<unknown> {
    const run = this.activeExecution?.run;
    if (!scope) throw new Error("Asking requires the current foreground model command context.");
    if (!run) throw new Error("Session command context expired or belongs to another run.");
    return await this.commandRuntime.sessionCommand("AskUserQuestion", input, scope, undefined, this.activeExecution?.controller?.signal, event => {
      if (this.activeExecution?.run === run) this.handleAgentEvent(run, event);
    });
  }

  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    this.cancelCurrentRun("cancelled");
    this.closePromise = (async () => {
      const activeWriters = Promise.all([
        this.activeExecution?.completion,
        this.activeOperation?.completion
      ]).then(() => undefined, () => undefined);
      if (await settlesWithin(activeWriters, this.shutdownDrainMs)) {
        this.resourceChangeUnsubscribe?.();
        this.resourceChangeUnsubscribe = undefined;
        await this.closeCommandRuntime();
        return;
      }

      void activeWriters
        .then(async () => {
          this.resourceChangeUnsubscribe?.();
          this.resourceChangeUnsubscribe = undefined;
          await this.closeCommandRuntime();
        })
        .catch(() => undefined);
    })();
    return this.closePromise;
  }

  private closeCommandRuntime(): Promise<void> {
    this.commandRuntimeClosePromise ??= Promise.resolve().then(async () => {
      this.goalChangeUnsubscribe?.();
      this.goalChangeUnsubscribe = undefined;
      this.processChangeUnsubscribe?.();
      this.processChangeUnsubscribe = undefined;
      try {
        await this.commandRuntime.close();
      } finally {
        this.sessionWriterClaim?.close();
        this.sessionWriterClaim = undefined;
        this.sessionLease?.close();
        this.sessionLease = undefined;
        this.sessionLeases?.close();
      }
    });
    return this.commandRuntimeClosePromise;
  }

  private async runMaintenanceOperation<T>(
    operation: RuntimeOperation,
    execute: () => Promise<T>,
    operationAbortController?: AbortController,
    sessionId = this.getInfo().sessionId
  ): Promise<T> {
    const release = this.beginMaintenanceOperation(operation, operationAbortController, sessionId);
    try {
      return await Promise.resolve().then(execute);
    } finally {
      release();
    }
  }

  private beginMaintenanceOperation(operation: RuntimeOperation, controller?: AbortController, sessionId = this.getInfo().sessionId): () => void {
    if (this.closed) throw new Error("Agent runtime is closed.");
    if (this.state.kind !== "idle" || this.activeExecution || this.activeOperation) {
      throw new Error(`Cannot start ${publicOperationName(operation)} while the runtime is busy.`);
    }
    const leaseState = this.acquireSessionLease(sessionId);
    let complete!: () => void;
    const completion = new Promise<void>(resolve => { complete = resolve; });
    const active = { controller, completion };
    this.activeOperation = active;
    const release = (): void => {
      if (this.activeOperation !== active) return;
      try {
        this.activeOperation = undefined;
        this.releaseSessionLease(leaseState);
        this.setState({ kind: "idle" });
      } finally { complete(); }
    };
    try {
      this.setState({ kind: "maintenance", operation });
    } catch (error) {
      release();
      throw error;
    }
    return release;
  }

  private acquireSessionLease(sessionId: string): SessionLeaseState {
    const current = this.sessionLease;
    if (current?.sessionId === sessionId) return { lease: current };
    current?.close();
    this.sessionLease = undefined;
    if (this.sessionWriterClaim?.sessionId === sessionId) {
      this.sessionLease = this.sessionWriterClaim;
      return { lease: this.sessionLease };
    }
    if (!this.sessionLeases) return { lease: undefined };
    const lease = this.sessionLeases.acquire(sessionId);
    this.sessionLease = lease;
    return { lease };
  }

  private releaseSessionLease(state: SessionLeaseState): void {
    if (!state.lease || this.sessionLease !== state.lease || this.sessionWriterClaim === state.lease) return;
    state.lease.close();
    this.sessionLease = undefined;
  }

  private releaseSessionLeaseIfIdle(): void {
    if (this.state.kind !== "idle") return;
    const lease = this.sessionLease;
    if (!lease) return;
    if (this.sessionWriterClaim === lease) return;
    lease.close();
    this.sessionLease = undefined;
  }

  private async failUncaughtRun(run: AgentRun, error: unknown): Promise<AgentRunOutcome> {
    const message = redactSecrets(error instanceof Error ? error.message : String(error));
    const durationMs = Math.max(0, Date.now() - run.startedAtMs);
    run.status = "failed";
    const outcome: AgentRunOutcome = {
      runId: run.runId,
      status: "failed",
      stopReason: "provider_error",
      steps: 0,
      output: "",
      durationMs,
      error: message
    };
    await this.commitTerminal(run, outcome, {
      status: "failed",
      durationMs,
      stopReason: outcome.stopReason,
      steps: outcome.steps,
      error: message
    });
    this.emit({ ...this.eventBase(run), type: "run.failed", durationMs, error: message });
    return outcome;
  }

  private async recoverTerminalProjection(run: AgentRun, terminalError: unknown): Promise<AgentRunOutcome> {
    const readTerminalOutcome = (this.commandRuntime.agent as unknown as {
      readTerminalOutcome?: (runId: string, turnId: string) => Promise<SessionTurnStatusEvent | undefined>;
    }).readTerminalOutcome;
    let terminal: SessionTurnStatusEvent | undefined;
    try {
      terminal = await readTerminalOutcome?.call(this.commandRuntime.agent, run.runId, run.turnId);
    } catch {}
    try {
      await this.runtimeAuthority?.reconcileRunFromSession(run.runId);
    } catch {}

    const durationMs = Math.max(0, Date.now() - run.startedAtMs);
    if (terminal) {
      const outcome: AgentRunOutcome = {
        runId: run.runId,
        status: terminal.status,
        stopReason: readAgentTurnStopReason(terminal.stopReason, terminal.status),
        finishReason: terminal.finishReason,
        steps: terminal.steps,
        output: "",
        durationMs,
        error: terminal.summary,
        resumable: terminal.resumable,
        blockedReason: terminal.blockedReason,
        requiredAction: terminal.requiredAction,
        affectedTodoIds: terminal.affectedTodoIds === undefined ? undefined : [...terminal.affectedTodoIds]
      };
      run.status = outcome.status;
      this.emitRecoveredTerminal(run, outcome);
      return outcome;
    }

    const message = redactSecrets(
      `Unable to project terminal run state: ${terminalError instanceof Error ? terminalError.message : String(terminalError)}`
    );
    const outcome: AgentRunOutcome = {
      runId: run.runId,
      status: "failed",
      stopReason: "provider_error",
      steps: 0,
      output: "",
      durationMs,
      error: message
    };
    run.status = "failed";
    this.emitRecoveredTerminal(run, outcome);
    return outcome;
  }

  private emitRecoveredTerminal(run: AgentRun, outcome: AgentRunOutcome): void {
    if (outcome.status === "completed") {
      this.emit({
        ...this.eventBase(run),
        type: "run.completed",
        durationMs: outcome.durationMs,
        stopReason: outcome.stopReason,
        finishReason: outcome.finishReason,
        steps: outcome.steps,
        usage: outcome.usage
      });
      return;
    }
    if (outcome.status === "incomplete") {
      this.emit({
        ...this.eventBase(run),
        type: "run.incomplete",
        durationMs: outcome.durationMs,
        reason: redactSecrets(outcome.error ?? incompleteReason(outcome)),
        resumable: outcome.resumable,
        stopReason: outcome.stopReason,
        finishReason: outcome.finishReason,
        steps: outcome.steps,
        usage: outcome.usage
      });
      return;
    }
    if (outcome.status === "blocked") {
      this.emit({
        ...this.eventBase(run),
        type: "run.blocked",
        durationMs: outcome.durationMs,
        reason: normalizeBlockedReason(outcome.blockedReason),
        summary: redactSecrets(outcome.error ?? "The current task is blocked."),
        requiredAction: outcome.requiredAction === undefined ? undefined : redactSecrets(outcome.requiredAction),
        affectedTodoIds: outcome.affectedTodoIds,
        resumable: outcome.resumable,
        stopReason: outcome.stopReason,
        finishReason: outcome.finishReason,
        steps: outcome.steps,
        usage: outcome.usage
      });
      return;
    }
    if (outcome.status === "cancelled") {
      this.emit({
        ...this.eventBase(run),
        type: "run.cancelled",
        durationMs: outcome.durationMs,
        reason: redactSecrets(outcome.error ?? "Current turn cancelled."),
        stopReason: outcome.stopReason,
        finishReason: outcome.finishReason,
        steps: outcome.steps,
        usage: outcome.usage
      });
      return;
    }
    if (outcome.status === "aborted") {
      this.emit({
        ...this.eventBase(run),
        type: "run.aborted",
        durationMs: outcome.durationMs,
        reason: redactSecrets(outcome.error ?? "Current turn interrupted."),
        stopReason: outcome.stopReason,
        finishReason: outcome.finishReason,
        steps: outcome.steps
      });
      return;
    }
    this.emit({
      ...this.eventBase(run),
      type: "run.failed",
      durationMs: outcome.durationMs,
      error: redactSecrets(outcome.error ?? "Unable to determine terminal run state."),
      stopReason: outcome.stopReason,
      finishReason: outcome.finishReason,
      steps: outcome.steps
    });
  }

  private async commitTerminal(
    run: AgentRun,
    outcome: AgentTurnOutcome,
    projection: Pick<AgentTurnOutcome, "status" | "stopReason" | "finishReason" | "steps" | "resumable" | "blockedReason" | "requiredAction" | "error"> & { durationMs: number }
  ): Promise<void> {
    const terminal = await this.commandRuntime.agent.ensureTerminalOutcome(run.runId, run.turnId, outcome);
    if (!terminal) throw new Error(`Run ${run.runId} terminal commit returned no runtime identity.`);
    this.runtimeAuthority?.finishRun({
      runId: run.runId,
      status: outcome.status,
      terminalEventId: terminal.eventId,
      payload: {
        stopReason: outcome.stopReason,
        finishReason: outcome.finishReason,
        steps: outcome.steps,
        output: outcome.output,
        error: outcome.error,
        projection
      }
    });
  }

  private async executeRun(run: AgentRun, signal: AbortSignal): Promise<AgentRunOutcome> {
    const agent = this.commandRuntime.agent;
    const startedAtMs = Date.now();
    const executePerfStartedAt = perfNow();
    const info = this.getInfo();
    run.sessionId = info.sessionId;
    run.status = "thinking";
    run.startedAt = new Date(startedAtMs).toISOString();
    this.commandRuntime.setSubagentParentRunId(run.runId, run.planSupervision);
    this.tools.clear();
    const replacingUserMessage = run.replaceUserMessageId !== undefined && run.replacementUserMessageId !== undefined;
    if (!run.continuation && !run.emptyTurn && !run.supervision && (run.retryOfMessageId === undefined || replacingUserMessage) && typeof agent.admitUserMessage === "function") {
      await agent.admitUserMessage(run.input, {
        runId: run.runId,
        turnId: run.turnId,
        messageId: replacingUserMessage ? run.replacementUserMessageId ?? run.messageId : run.messageId,
        attachments: run.attachments,
        replaceUserMessageId: replacingUserMessage ? run.replaceUserMessageId : undefined,
        replacementUserMessageId: replacingUserMessage ? run.replacementUserMessageId : undefined,
        source: run.messageSource,
        queuedMessageIds: run.queuedMessageIds
      });
    }
    if (!run.supervision && !run.continuation && !run.emptyTurn && run.retryOfMessageId === undefined) {
      this.emit({
        ...this.eventBase(run),
        type: "message.user",
        messageId: run.messageId,
        content: run.input,
        attachments: sessionAttachmentReferences(run.attachments),
        source: run.messageSource,
        queuedMessageIds: run.queuedMessageIds
      });
    } else if (replacingUserMessage) {
      this.emit({
        ...this.eventBase(run),
        type: "message.user",
        messageId: run.replacementUserMessageId!,
        content: run.input,
        attachments: sessionAttachmentReferences(run.attachments)
      });
    }
    try {
      if (run.modelRoute === "tool") {
        signal.throwIfAborted();
        run.modelOverride = await this.commandRuntime.resolveToolModelForRun?.(signal);
        signal.throwIfAborted();
      }
      const runModelInfo = run.modelOverride?.getInfo() ?? info;
      this.emit({
        ...this.eventBase(run),
        type: "run.started",
        messageId: run.messageId,
        retryOfMessageId: run.retryOfMessageId,
        input: run.input,
        model: {
          alias: runModelInfo.modelAlias,
          provider: runModelInfo.provider,
          label: runModelInfo.modelLabel,
          reasoning: runModelInfo.reasoningLabel
        },
        skills: this.commandRuntime.runSkillPaths?.(run.runId) ?? info.skills ?? []
      });

      this.runtimeAuthority?.markRunRunning(run.runId, run.startedAt);
      await this.commandRuntime.prepareMainConversation?.(run.sessionId);
      this.commandRuntime.setUserInputRun?.(run.allowUserInput && run.source === undefined && !run.supervision
        ? { sessionId: run.sessionId, runId: run.runId } : undefined);
      recordPerfPhase("runtime.executeRun.pre", executePerfStartedAt, { runId: run.runId, sessionId: run.sessionId }, this.commandRuntime.workspaceRoot);
      let turn: AgentTurnOutcome | undefined;
      let terminalEvents = 0;
      let streamFailure: string | undefined;
      const runOptions = {
        abortSignal: signal,
        confirmPermission: async (request: AgentPermissionEventRequest) => await this.waitForPermission(run, request),
        attachments: run.attachments,
        promptContext: run.promptContext,
        capabilitySelection: run.capabilitySelection,
        fastMode: run.fastMode,
        modelOverride: run.modelOverride,
        runId: run.runId,
        messageId: run.messageId,
        retryOfMessageId: run.retryOfMessageId,
        replaceUserMessageId: run.replaceUserMessageId,
        replacementInput: run.replaceUserMessageId === undefined ? undefined : run.input,
        replacementUserMessageId: run.replacementUserMessageId,
        turnId: run.turnId,
        emotionAnalysis: run.emotionAnalysis,
        source: run.source,
        recordSessionUserMessage: run.supervision ? false : undefined
      };
      const stream = run.notice
        ? agent.postNotice(run.notice, runOptions)
        : run.emptyTurn
        ? agent.startInterruptedFollowup(runOptions)
        : run.continuation
          ? agent.continueInterruptedTurn(runOptions)
        : run.retryOfMessageId === undefined
          ? agent.prompt(run.input, runOptions)
          : agent.retry(run.retryOfMessageId, runOptions);
      for await (const event of stream) {
        streamFailure ??= this.handleAgentEvent(run, event);
        if (event.type === "done") {
          terminalEvents += 1;
          turn = event.outcome;
          const context = await agent.contextStatus();
          this.emit({ ...this.eventBase(run), type: "context.updated", context });
        }
      }
      if (signal.aborted && !turn) throw new Error("Current turn cancelled.");
      if (terminalEvents !== 1 || !turn) {
        throw new Error(terminalEvents > 1
          ? "Agent stream emitted multiple terminal results."
          : streamFailure ?? "Agent stream ended without a terminal result.");
      }
      const durationMs = Date.now() - startedAtMs;
      if (turn.status === "completed") {
        if (turn.stopReason !== "model_stop") {
          return this.failRun(
            run,
            durationMs,
            `Completed outcome has a non-natural stop reason (${turn.stopReason}).`,
            turn
          );
        }
        return this.completeRun(run, durationMs, turn);
      }
      if (turn.status === "incomplete") return this.incompleteRun(run, durationMs, turn);
      if (turn.status === "blocked") return this.blockRun(run, durationMs, turn);
      if (turn.status === "cancelled") {
        return this.cancelledRun(run, durationMs, turn.error ?? "Current turn cancelled.", turn);
      }
      if (turn.status === "aborted") return this.abortRun(run, durationMs, turn.error ?? "Current turn interrupted.", turn);
      return this.failRun(run, durationMs, turn.error ?? "Agent run failed.", turn);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const durationMs = Date.now() - startedAtMs;
      if (signal.aborted) {
        const cancellation = cancellationReason(signal);
        const reason = cancellation === "interrupted"
          ? "Current turn interrupted by the user."
          : cancellation === "replaced"
            ? "Current turn replaced by newer user input."
            : "Current turn cancelled.";
        return this.cancelledRun(run, durationMs, reason, undefined, cancellation);
      }
      agent.recordError(error);
      return this.failRun(run, durationMs, message);
    } finally {
      this.pendingPermission = undefined;
      this.commandRuntime.setUserInputRun?.();
      this.commandRuntime.setSubagentParentRunId(undefined);
      this.tools.clear();
    }
  }

  private async completeRun(run: AgentRun, durationMs: number, turn: AgentTurnOutcome): Promise<AgentRunOutcome> {
    run.status = "completed";
    const outcome = { runId: run.runId, durationMs, ...turn };
    await this.commitTerminal(run, turn, {
      status: "completed",
      durationMs,
      stopReason: turn.stopReason,
      finishReason: turn.finishReason,
      steps: turn.steps
    });
    this.emit({
      ...this.eventBase(run),
      type: "run.completed",
      durationMs,
      stopReason: turn.stopReason,
      finishReason: turn.finishReason,
      steps: turn.steps,
      usage: turn.usage,
      notification: turn.notification
    });
    return outcome;
  }

  private async incompleteRun(run: AgentRun, durationMs: number, turn: AgentTurnOutcome): Promise<AgentRunOutcome> {
    const reason = turn.error ?? incompleteReason(turn);
    run.status = "incomplete";
    const outcome = { runId: run.runId, durationMs, ...turn, error: turn.error ?? redactSecrets(reason) };
    await this.commitTerminal(run, turn, {
      status: "incomplete",
      durationMs,
      stopReason: turn.stopReason,
      finishReason: turn.finishReason,
      steps: turn.steps,
      resumable: turn.resumable,
      error: outcome.error
    });
    this.emit({
      ...this.eventBase(run),
      type: "run.incomplete",
      durationMs,
      reason: redactSecrets(reason),
      resumable: turn.resumable,
      stopReason: turn.stopReason,
      finishReason: turn.finishReason,
      steps: turn.steps,
      usage: turn.usage
    });
    return outcome;
  }

  private async blockRun(run: AgentRun, durationMs: number, turn: AgentTurnOutcome): Promise<AgentRunOutcome> {
    const summary = redactSecrets(turn.error ?? "The current task is blocked.");
    const requiredAction = turn.requiredAction === undefined ? undefined : redactSecrets(turn.requiredAction);
    run.status = "blocked";
    const outcome = {
      runId: run.runId,
      durationMs,
      ...turn,
      error: summary,
      requiredAction
    };
    await this.commitTerminal(run, turn, {
      status: "blocked",
      durationMs,
      stopReason: turn.stopReason,
      finishReason: turn.finishReason,
      steps: turn.steps,
      resumable: turn.resumable,
      blockedReason: normalizeBlockedReason(turn.blockedReason),
      requiredAction,
      error: summary
    });
    this.emit({
      ...this.eventBase(run),
      type: "run.blocked",
      durationMs,
      reason: normalizeBlockedReason(turn.blockedReason),
      summary,
      requiredAction,
      affectedTodoIds: turn.affectedTodoIds,
      resumable: turn.resumable,
      stopReason: turn.stopReason,
      finishReason: turn.finishReason,
      steps: turn.steps,
      usage: turn.usage,
      notification: turn.notification
    });
    return outcome;
  }

  private async cancelledRun(
    run: AgentRun,
    durationMs: number,
    reason: string,
    turn?: AgentTurnOutcome,
    cancellation: AgentTurnCancellationReason = "cancelled"
  ): Promise<AgentRunOutcome> {
    const publicReason = redactSecrets(reason);
    run.status = "cancelled";
    const outcome: AgentRunOutcome = {
      runId: run.runId,
      status: "cancelled",
      stopReason: turn?.stopReason ?? cancellation,
      finishReason: turn?.finishReason,
      steps: turn?.steps ?? 0,
      output: turn?.output ?? "",
      durationMs,
      usage: turn?.usage,
      resumable: turn?.resumable,
      error: publicReason
    };
    await this.commitTerminal(run, outcome, {
      status: "cancelled",
      durationMs,
      stopReason: turn?.stopReason ?? cancellation,
      finishReason: turn?.finishReason,
      steps: turn?.steps ?? 0,
      resumable: turn?.resumable,
      error: publicReason
    });
    this.emit({
      ...this.eventBase(run),
      type: "run.cancelled",
      durationMs,
      reason: publicReason,
      stopReason: turn?.stopReason ?? cancellation,
      finishReason: turn?.finishReason,
      steps: turn?.steps ?? 0,
      usage: turn?.usage
    });
    return outcome;
  }

  private async abortRun(
    run: AgentRun,
    durationMs: number,
    reason: string,
    turn?: AgentTurnOutcome
  ): Promise<AgentRunOutcome> {
    const publicReason = redactSecrets(reason);
    run.status = "aborted";
    const outcome: AgentRunOutcome = {
      runId: run.runId,
      status: "aborted",
      stopReason: "aborted",
      finishReason: turn?.finishReason,
      steps: turn?.steps ?? 0,
      output: turn?.output ?? "",
      durationMs,
      usage: turn?.usage,
      error: publicReason
    };
    await this.commitTerminal(run, outcome, {
      status: "aborted",
      durationMs,
      stopReason: turn?.stopReason ?? "aborted",
      finishReason: turn?.finishReason,
      steps: turn?.steps ?? 0,
      error: publicReason
    });
    this.emit({
      ...this.eventBase(run),
      type: "run.aborted",
      durationMs,
      reason: publicReason,
      stopReason: turn?.stopReason ?? "aborted",
      finishReason: turn?.finishReason,
      steps: turn?.steps ?? 0
    });
    return outcome;
  }

  private async failRun(
    run: AgentRun,
    durationMs: number,
    error: string,
    turn?: AgentTurnOutcome
  ): Promise<AgentRunOutcome> {
    const publicError = redactSecrets(error);
    run.status = "failed";
    const outcome: AgentRunOutcome = {
      runId: run.runId,
      status: "failed",
      stopReason: turn?.stopReason ?? "provider_error",
      finishReason: turn?.finishReason,
      steps: turn?.steps ?? 0,
      output: turn?.output ?? "",
      durationMs,
      usage: turn?.usage,
      error: publicError
    };
    await this.commitTerminal(run, outcome, {
      status: "failed",
      durationMs,
      stopReason: turn?.stopReason ?? "provider_error",
      finishReason: turn?.finishReason,
      steps: turn?.steps ?? 0,
      error: publicError
    });
    this.emit({
      ...this.eventBase(run),
      type: "run.failed",
      durationMs,
      error: publicError,
      stopReason: turn?.stopReason ?? "provider_error",
      finishReason: turn?.finishReason,
      steps: turn?.steps ?? 0
    });
    return outcome;
  }

  private handleAgentEvent(
    run: ActiveRunSnapshot,
    event: AgentSessionEvent
  ): string | undefined {
    if (event.type === "status") {
      run.status = event.status === "waiting_permission"
        ? "waiting_permission"
        : event.status === "running"
          ? "running"
          : event.status === "error"
            ? "failed"
            : event.status;
      if (isTerminalAgentSessionStatus(event.status)) {
        return event.status === "error" ? "Agent run failed." : undefined;
      }
      this.syncActiveRunStatus(run);
      return event.status === "error" ? "Agent run failed." : undefined;
    }

    if (event.type === "message.user") {
      this.emit({
        ...this.eventBase(run),
        type: event.type,
        messageId: event.messageId,
        content: redactSecrets(event.content),
        attachments: event.attachments,
        delivery: event.delivery
      });
      return undefined;
    }

    if (event.type === "preparation.updated" || event.type === "context.retrying" || event.type === "context.updated") {
      this.emit({ ...this.eventBase(run), ...event });
      return undefined;
    }

    if (event.type === "assistant.delta" || event.type === "assistant.completed") {
      this.emit({
        ...this.eventBase(run),
        type: event.type,
        content: redactSecrets(event.content)
      });
      return undefined;
    }

    if (event.type === "reasoning.started") {
      this.emit({ ...this.eventBase(run), ...event });
      return undefined;
    }

    if (event.type === "reasoning.delta") {
      this.emit({ ...this.eventBase(run), type: event.type, content: redactSecrets(event.content) });
      return undefined;
    }

    if (event.type === "reasoning.completed") {
      this.emit({ ...this.eventBase(run), ...event });
      return undefined;
    }

    if (event.type === "tool.input") {
      this.emit({ ...this.eventBase(run), ...event, args: redactSensitiveValue(event.args) });
      return undefined;
    }

    if (event.type === "tool.started") {
      run.status = "running";
      const args = redactSensitiveValue(event.args);
      const display = redactToolDisplay(event.display);
      this.tools.set(event.toolCallId, { startedAtMs: Date.now() });
      this.emit({
        ...this.eventBase(run),
        ...event,
        args,
        description: event.description === undefined ? undefined : redactSecrets(event.description),
        display
      });
      return undefined;
    }

    if (event.type === "tool.progress") {
      const update = redactSensitiveValue(event.update) as typeof event.update;
      this.emit({ ...this.eventBase(run), ...event, update });
      return undefined;
    }

    if (event.type === "tool.change_committed") {
      this.emit({ ...this.eventBase(run), ...event });
      return undefined;
    }

    if (event.type === "tool.completed") {
      this.completeTool(run, event.toolCallId, event.tool, event.result, event.durationMs, event.executionStatus, event.recovered, event.operationId, event.evidence, event);
      return undefined;
    }

    if (event.type === "tool.failed") {
      this.failTool(run, event.toolCallId, event.tool, event.error, event.result, event.durationMs, event.executionStatus, event.recovered, event.operationId, event.evidence, event);
      return undefined;
    }

    if (event.type === "error") {
      return event.fatal === false ? undefined : event.message;
    }
    return undefined;
  }

  private async waitForPermission(run: ActiveRunSnapshot, request: AgentPermissionEventRequest): Promise<AgentPermissionResult> {
    const toolCallId = request.toolCallId;
    const requestId = randomUUID();
    const publicRequest = redactPermissionRequest(request);
    const result = await new Promise<AgentPermissionResult>((resolve) => {
      this.pendingPermission = {
        sessionId: run.sessionId,
        runId: run.runId,
        requestId,
        toolCallId,
        request: publicRequest,
        resolve
      };
      this.emit({ ...this.eventBase(run), type: "permission.requested", requestId, toolCallId, request: publicRequest });
    });
    this.emit({
      ...this.eventBase(run),
      type: "permission.resolved",
      requestId,
      toolCallId,
      tool: publicRequest.tool,
      approved: result.approved,
      action: result.action ?? permissionActionForResult(result),
      scope: result.scope,
      message: result.message === undefined ? undefined : redactSecrets(result.message)
    });
    return result;
  }

  private completeTool(
    run: ActiveRunSnapshot,
    toolCallId: string,
    tool: string,
    result: unknown,
    reportedDurationMs?: number,
    executionStatus?: "cancelled" | "succeeded" | "failed" | "unknown",
    recovered?: boolean,
    operationId?: string,
    evidence?: string,
    projection?: { optimization?: ToolOptimization; modelResult?: unknown }
  ): void {
    const active = this.tools.get(toolCallId);
    const durationMs = reportedDurationMs
      ?? readNumber(result, "durationMs")
      ?? (active ? Date.now() - active.startedAtMs : undefined);
    const publicResult = redactSensitiveValue(result);
    this.emit({ ...this.eventBase(run), type: "tool.completed", toolCallId, tool, result: publicResult, durationMs, executionStatus, recovered, operationId, evidence, optimization: projection?.optimization, modelResult: redactSensitiveValue(projection?.modelResult) });
    this.tools.delete(toolCallId);
  }

  private failTool(
    run: ActiveRunSnapshot,
    toolCallId: string,
    tool: string,
    error: string,
    result?: unknown,
    reportedDurationMs?: number,
    executionStatus?: "cancelled" | "succeeded" | "failed" | "unknown",
    recovered?: boolean,
    operationId?: string,
    evidence?: string,
    projection?: { optimization?: ToolOptimization; modelResult?: unknown }
  ): void {
    const active = this.tools.get(toolCallId);
    const durationMs = reportedDurationMs
      ?? readNumber(result, "durationMs")
      ?? (active ? Date.now() - active.startedAtMs : undefined);
    const publicError = redactSecrets(error);
    const publicResult = result === undefined ? undefined : redactSensitiveValue(result);
    this.emit({
      ...this.eventBase(run),
      type: "tool.failed",
      toolCallId,
      tool,
      error: publicError,
      result: publicResult,
      durationMs,
      executionStatus,
      recovered,
      operationId,
      evidence,
      optimization: projection?.optimization,
      modelResult: redactSensitiveValue(projection?.modelResult)
    });
    this.tools.delete(toolCallId);
  }

  private eventBase(run: Pick<ActiveRunSnapshot, "sessionId" | "runId">): Pick<AgentHostEvent, "sessionId" | "runId" | "timestamp"> {
    return { sessionId: run.sessionId, runId: run.runId, timestamp: new Date().toISOString() };
  }

  private standaloneRun(sessionId: string, runId: string, input: string): ActiveRunSnapshot {
    return {
      sessionId,
      runId,
      messageId: randomUUID(),
      input,
      status: "running",
      startedAt: new Date().toISOString()
    };
  }

  private emit(event: AgentHostEvent): void {
    this.state = reduceInteractiveRunState(this.state, event);
    this.revision += 1;
    this.updates.emit({ event, snapshot: this.getSnapshot() });
  }

  private setState(state: InteractiveRunState): void {
    this.state = state;
    this.publishSnapshot();
  }

  private syncActiveRunStatus(run: ActiveRunSnapshot): void {
    if (this.state.kind !== "runs" || this.state.activeRun.runId !== run.runId) return;
    this.state = {
      ...this.state,
      activeRun: { ...this.state.activeRun, status: run.status }
    };
    this.publishSnapshot();
  }

  private publishSnapshot(): void {
    this.revision += 1;
    this.updates.emit({ snapshot: this.getSnapshot() });
  }
}

export async function createInteractiveAgentHost(workspaceRoot: string, options?: CommandRuntimeOptions): Promise<InteractiveAgentHost> {
  const sessionLeases = await SessionLeaseStore.open(options?.persistenceRoot ?? workspaceRoot);
  let commandRuntime: CommandRuntime | undefined;
  try {
    commandRuntime = await createCommandRuntime(workspaceRoot, options);
    return {
      runtime: new InteractiveAgentRuntime(commandRuntime, { sessionLeases, runtimeAuthority: commandRuntime.runtimeAuthority }),
      commands: commandRuntime
    };
  } catch (error) {
    await commandRuntime?.close();
    sessionLeases.close();
    throw error;
  }
}

function submittedExistingRun(record: RuntimeRunRecord, fallbackMessageId: string): SubmittedAgentRun {
  const terminalStatus = readAgentTurnStatus(record.terminalStatus);
  if (!terminalStatus) throw new Error(`Runtime run ${record.runId} has no usable terminal status.`);
  const terminalPayload = recordObject(record.terminalPayload);
  const projection = recordObject(terminalPayload.projection);
  const admissionPayload = recordObject(record.payload);
  const messageId = typeof admissionPayload.messageId === "string" ? admissionPayload.messageId : fallbackMessageId;
  const outcome: AgentRunOutcome = {
    runId: record.runId,
    status: terminalStatus,
    stopReason: readAgentTurnStopReason(terminalPayload.stopReason, terminalStatus),
    finishReason: typeof terminalPayload.finishReason === "string" ? terminalPayload.finishReason : undefined,
    steps: typeof terminalPayload.steps === "number" ? terminalPayload.steps : 0,
    output: typeof terminalPayload.output === "string" ? terminalPayload.output : "",
    durationMs: typeof projection.durationMs === "number" ? projection.durationMs : 0,
    error: typeof terminalPayload.error === "string" ? terminalPayload.error : undefined,
    resumable: typeof projection.resumable === "boolean" ? projection.resumable : undefined,
    blockedReason: typeof projection.blockedReason === "string" ? projection.blockedReason : undefined,
    requiredAction: typeof projection.requiredAction === "string" ? projection.requiredAction : undefined,
    affectedTodoIds: Array.isArray(projection.affectedTodoIds)
      ? projection.affectedTodoIds.filter((value): value is string => typeof value === "string")
      : undefined
  };
  return { runId: record.runId, messageId, completion: Promise.resolve(outcome) };
}

function readAgentTurnStatus(value: unknown): AgentTurnStatus | undefined {
  return value === "completed" || value === "incomplete" || value === "blocked" || value === "cancelled" || value === "failed" || value === "aborted"
    ? value
    : undefined;
}

function readAgentTurnStopReason(value: unknown, status: AgentTurnStatus): AgentTurnStopReason {
  if (
    value === "model_stop"
    || value === "step_limit"
    || value === "hard_step_limit"
    || value === "tool_call_limit"
    || value === "repeated_action_limit"
    || value === "timeout"
    || value === "model_length"
    || value === "content_filter"
    || value === "provider_error"
    || value === "blocked"
    || value === "interrupted"
    || value === "replaced"
    || value === "cancelled"
    || value === "paused"
    || value === "host_shutdown"
    || value === "aborted"
    || value === "budget_exhausted"
  ) return value;
  return status === "cancelled" ? "cancelled" : status === "aborted" ? "aborted" : status === "blocked" ? "blocked" : "provider_error";
}

function cancellationReason(signal: AbortSignal): AgentTurnCancellationReason {
  return signal.reason instanceof AgentTurnCancellationError ? signal.reason.reason : "cancelled";
}

function recordObject(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function cloneRunState(state: InteractiveRunState): InteractiveRunState {
  if (state.kind === "runs") {
    return {
      kind: "runs",
      activeRun: { ...state.activeRun },
      pendingPermission: state.pendingPermission === undefined
        ? undefined
        : {
          ...state.pendingPermission,
          request: { ...state.pendingPermission.request }
        }
    };
  }
  return { ...state };
}

function isTerminalAgentSessionStatus(
  status: Extract<AgentSessionEvent, { type: "status" }> ["status"]
): boolean {
  return status === "completed"
    || status === "incomplete"
    || status === "blocked"
    || status === "cancelled"
    || status === "aborted"
    || status === "error";
}

function redactPermissionRequest(request: AgentPermissionEventRequest): AgentPermissionEventRequest {
  return {
    ...request,
    command: request.command === undefined ? undefined : redactSecrets(request.command),
    reason: request.reason === undefined ? undefined : redactSecrets(request.reason),
    details: redactSecrets(request.details),
    diff: request.diff === undefined ? undefined : redactSecrets(request.diff),
    preview: request.preview === undefined ? undefined : redactSecrets(request.preview),
    changeSummary: request.changeSummary === undefined ? undefined : redactSecrets(request.changeSummary)
  };
}

function redactToolDisplay(display: ToolInputDisplay | undefined): ToolInputDisplay | undefined {
  if (display?.kind === "file_io") {
    return {
      ...display,
      content: display.content === undefined ? undefined : redactSecrets(display.content),
      before: display.before === undefined ? undefined : redactSecrets(display.before),
      after: display.after === undefined ? undefined : redactSecrets(display.after),
      detail: display.detail === undefined ? undefined : redactSecrets(display.detail)
    };
  }
  if (display?.kind === "command") {
    return {
      ...display,
      command: redactSecrets(display.command),
      description: display.description === undefined ? undefined : redactSecrets(display.description)
    };
  }
  if (display?.kind === "generic") {
    return {
      ...display,
      summary: redactSecrets(display.summary),
      detail: display.detail === undefined ? undefined : redactSensitiveValue(display.detail)
    };
  }
  return undefined;
}

function publicOperationName(operation: RuntimeOperation): string {
  if (operation === "permission") return "a permission update";
  if (operation === "switch_model") return "model switching";
  if (operation === "refresh_model") return "model refresh";
  if (operation === "model_catalog") return "model catalog refresh";
  if (operation === "resume") return "session resume";
  if (operation === "draft") return "a new session";
  if (operation === "compact") return "conversation compaction";
  if (operation === "mcp") return "MCP reconnection";
  if (operation === "memory") return "a memory command";
  if (operation === "soul") return "a Soul command";
  if (operation === "personalization") return "personalization settings";
  if (operation === "plan") return "a plan update";
  if (operation === "checkpoint") return "checkpoint restore";
  if (operation === "message_version") return "message version switching";
  return "a subagent task";
}

async function settlesWithin(completion: Promise<void>, timeoutMs: number): Promise<boolean> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      completion.then(() => true),
      new Promise<boolean>((resolve) => {
        timeout = setTimeout(() => resolve(false), timeoutMs);
      })
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

function readNumber(value: unknown, key: string): number | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const field = (value as Record<string, unknown>)[key];
  return typeof field === "number" ? field : undefined;
}

function normalizeBlockedReason(reason: string | undefined): BlockedReason {
  if (
    reason === "missing_user_input"
    || reason === "waiting_for_approval"
    || reason === "permission_denied"
    || reason === "missing_dependency"
    || reason === "environment_unavailable"
    || reason === "external_service_failure"
    || reason === "unsafe_action_required"
  ) return reason;
  return "environment_unavailable";
}

function incompleteReason(outcome: AgentTurnOutcome): string {
  if (outcome.stopReason === "step_limit") {
    return `Agent attempt reached its ${String(outcome.steps)}-step limit while the model still requested tools.`;
  }
  if (outcome.stopReason === "model_length") return "Agent attempt reached the model output limit before completion.";
  if (outcome.stopReason === "budget_exhausted") return "Task budget was exhausted before completion.";
  return `Agent attempt is incomplete (${outcome.stopReason}).`;
}

function permissionActionForResult(result: PermissionResult): PermissionAction {
  if (result.action !== undefined) return result.action;
  if (!result.approved) return "deny";
  return result.scope === "once" ? "allow_once" : "allow_always";
}

function sessionAttachmentReferences(attachments: AgentAttachment[] | undefined): AttachmentReference[] | undefined {
  const references = attachments
    ?.filter((attachment): attachment is AgentAttachment & { path: string } => Boolean(attachment.path))
    .map(({ name, mimeType, path, size }) => ({ name, mimeType, path, size }));
  return references?.length ? references : undefined;
}
