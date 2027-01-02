import { sessionMessageMetadataForIds } from "./messageTree.js";
import path from "node:path";
import { isPartialReply } from "./partialReply.js";
import { withMessageSentAt } from "../agent/modelMessages.js";
import { resolveRetryScope, retryProjectionEvents, type RetryOrigin } from "./retryOrigin.js";
import { parseFileChange, type CommittedFileChange } from "../tools/file/fileChange.js";
import type { AgentAssistantMessage, AgentMessage, AgentReasoningContent, AgentToolResultMessage, AgentUserMessage, ModelRequestMetrics } from "../agent/core/types.js";
import { createToolOperationId, type ToolExecutionState, type ToolOutcomeUnknownReason, type ToolRetrySafety } from "../tools/types.js";
import { readSessionEvents, readStoredSessionEvents } from "./events.js";
import { activeSessionEventsForPath, activeSessionMessageIds, sessionMessageTree, type SessionMessageNode, type SessionMessageReference } from "./messageTree.js";
import type { ReasoningBlock, SessionContextCheckpoint, SessionContextState, SessionEvent, SessionUsage } from "./recorder.js";
import { validateRuntimeEventStream, type RuntimeHighWater } from "./runtimeEvent.js";
export { activeSessionEventsForPath, activeSessionMessageIds, sessionMessageTree, type SessionMessageNode, type SessionMessageReference } from "./messageTree.js";

export interface SessionReplay {
  events: SessionEvent[];
  truncated?: boolean;
  messages: AgentMessage[];
  messageReferences: SessionMessageReference[];
  contextStartMessageIndex: number;
  contextStartUserMessageIndex: number;
  totalMessageCount: number;
  contextState?: SessionContextState;
  contextCheckpoint?: SessionContextCheckpoint;
  usage: SessionUsage[];
  modelRequests: ModelRequestMetrics[];
  recoveredToolResults: Array<Extract<SessionEvent, { type: "tool_result" }>>;
  discardedToolCalls: SessionDiscardedToolCall[];
  messageTree: SessionMessageNode[];
  runtimeHighWater?: RuntimeHighWater;
  retrySourceEvents?: SessionEvent[];
}

export interface SessionReplayOptions {
  includeCompactedMessages?: boolean;
  sessionId?: string;
  retryOrigin?: RetryOrigin;
  expectedRuntimeHighWater?: RuntimeHighWater;
  resolveToolOutcome?: (call: { tool: string; sessionId: string; turnId: string; toolCallId: string; operationId: string; request: unknown }) => Pick<Extract<SessionEvent, { type: "tool_result" }>, "result" | "executionStatus" | "outcomeUnknownReason" | "evidence"> | undefined;
}

export interface SessionDiscardedToolCall {
  tool: string;
  toolCallId?: string;
  sequence?: number;
  operationId: string;
  state: "not_started";
  reason: "not_started";
}

export async function replaySession(filePath: string): Promise<SessionReplay> {
  return replaySessionEvents(await readSessionEvents(filePath), { sessionId: sessionIdFromPath(filePath) });
}

export async function replayStoredSession(workspaceRoot: string, session: string | undefined): Promise<SessionReplay> {
  const stored = await readStoredSessionEvents(workspaceRoot, session);
  return { ...replaySessionEvents(stored.events), truncated: stored.truncated };
}

export function replaySessionEvents(recordedEvents: SessionEvent[], options: SessionReplayOptions = {}): SessionReplay {
  const runtimeHighWater = validateRuntimeEventStream(recordedEvents);
  validateCanonicalToolPairing(recordedEvents);
  const expectedRuntimeHighWater = options.expectedRuntimeHighWater;
  if (expectedRuntimeHighWater) {
    const found = recordedEvents.some((event) =>
      event.runtime?.eventId === expectedRuntimeHighWater.eventId
      && event.runtime.eventSeq === expectedRuntimeHighWater.eventSeq
      && event.runtime.runId === expectedRuntimeHighWater.runId
      && event.runtime.turnId === expectedRuntimeHighWater.turnId
    );
    if (!found) throw new Error("Session runtime high-water is not present in the recorded event stream.");
  }
  const retryScope = options.retryOrigin ? resolveRetryScope(recordedEvents, options.retryOrigin, {
    sessionId: options.sessionId, runtimeHighWater: options.expectedRuntimeHighWater
  }) : undefined;
  const activeRetry = retryScope?.status === "active" ? retryScope : undefined;
  const recovery = interruptedToolResults(recordedEvents, options);
  const recoveredToolResults = recovery.results;
  const events = orderRecoveredToolResults(recordedEvents, recoveredToolResults);
  const messageTree = sessionMessageTree(events);
  const activeEvents = activeRetry && options.retryOrigin
    ? retryProjectionEvents(events, activeRetry, options.retryOrigin)
    : activeSessionEventsForPath(events, messageTree);
  const projectionOptions = {
    discardedToolCallIds: new Set(recovery.discarded.map((call) => call.toolCallId).filter((id): id is string => id !== undefined)),
    recoveredToolResults,
    ownedRetryTurnId: activeRetry ? options.retryOrigin?.ownerTurnId : undefined
  };
  const projection = projectSessionConversation(activeEvents, projectionOptions, events);
  const checkpointPath = contextCheckpointPath(events, messageTree, projection, projectionOptions,
    activeRetry && options.retryOrigin ? prefix => {
      const witness = options.retryOrigin!.admissionHighWater;
      if (!prefix.some(event => event.runtime?.eventId === witness.eventId)) {
        return projectSessionConversation(activeSessionEventsForPath(prefix), projectionOptions, prefix);
      }
      const scope = resolveRetryScope(prefix, options.retryOrigin!, { sessionId: options.sessionId });
      return projectSessionConversation(scope.status === "active" ? retryProjectionEvents(prefix, scope, options.retryOrigin!)
        : activeSessionEventsForPath(prefix), projectionOptions, prefix);
    } : undefined);
  const selectedCheckpoint = latestContextCheckpoint(events, checkpointPath);
  const contextCheckpoint = selectedCheckpoint?.checkpoint;
  const activeProjection = options.includeCompactedMessages ? projection : applyContextCheckpoint(
    projection, contextCheckpoint, selectedCheckpoint?.start
  );
  const contextStartMessageIndex = activeProjection.references[0]?.index ?? projection.messages.length;
  const acceptsContextState = (state: SessionContextState, event: SessionEvent): boolean => !state.checkpoint || checkpointPath(state.checkpoint, event).applicable;
  const persistedContextState = latestContextState(activeEvents, acceptsContextState);
  const contextState = persistedContextState && contextCheckpoint
    ? {
      ...persistedContextState,
      summary: contextCheckpoint.summary,
      compactedMessages: Math.max(persistedContextState.compactedMessages, contextCheckpoint.compactedMessages),
      lastCompactedAt: contextCheckpoint.createdAt,
      checkpoint: contextCheckpoint
    }
    : persistedContextState;
  return {
    events,
    messages: activeProjection.messages,
    messageReferences: activeProjection.references,
    contextStartMessageIndex,
    contextStartUserMessageIndex: projection.messages
      .slice(0, contextStartMessageIndex)
      .filter((message) => message.role === "user").length,
    totalMessageCount: projection.messages.length,
    contextState,
    contextCheckpoint,
    usage: sessionUsage(activeEvents),
    modelRequests: sessionModelRequests(activeEvents),
    recoveredToolResults,
    discardedToolCalls: recovery.discarded,
    messageTree,
    runtimeHighWater,
    ...(options.retryOrigin ? { retrySourceEvents: recordedEvents } : {})
  };
}

function validateCanonicalToolPairing(events: readonly SessionEvent[]): void {
  for (const event of events) {
    if ((event.type === "tool_call" || event.type === "tool_result") && !event.auditOnly && !event.toolCallId) {
      throw new Error("Session tool facts require an explicit toolCallId.");
    }
  }
  const canonicalEvents = events.filter((event) => event.runtime !== undefined);
  if (!canonicalEvents.length) return;
  const calls = new Map<string, { tool: string; operationId?: string; canonical: boolean; turnId?: string }>();
  for (const event of events) {
    if (event.type !== "tool_call" || !event.toolCallId || event.runtime !== undefined || calls.has(event.toolCallId)) continue;
    calls.set(event.toolCallId, { tool: event.tool, canonical: false });
  }
  const results = new Set<string>();
  for (const event of canonicalEvents) {
    if (event.type === "tool_call" && event.toolCallId) {
      const existing = calls.get(event.toolCallId);
      if (existing?.canonical) throw new Error(`Duplicate canonical tool call: ${event.toolCallId}`);
      calls.set(event.toolCallId, { tool: event.tool, canonical: true, turnId: event.runtime?.turnId });
      continue;
    }
    if (event.type === "tool_execution") {
      const call = calls.get(event.toolCallId);
      if (!call) throw new Error(`Tool execution has no matching tool call: ${event.toolCallId}`);
      if (call.tool !== event.tool) throw new Error(`Tool call ${event.toolCallId} changed tool identity.`);
      if (call.turnId && call.turnId !== event.runtime?.turnId) throw new Error(`Tool execution ${event.toolCallId} changed turn identity.`);
      if (call.operationId !== undefined && call.operationId !== event.operationId) {
        throw new Error(`Tool call ${event.toolCallId} changed operation identity.`);
      }
      call.operationId = event.operationId;
      continue;
    }
    if (event.type === "tool_result" && event.toolCallId) {
      const call = calls.get(event.toolCallId);
      if (!call) throw new Error(`Tool result has no matching tool call: ${event.toolCallId}`);
      if (call.tool !== event.tool) throw new Error(`Tool result ${event.toolCallId} changed tool identity.`);
      if (results.has(event.toolCallId)) throw new Error(`Duplicate canonical tool result: ${event.toolCallId}`);
      if (event.operationId !== undefined && call.operationId !== undefined && event.operationId !== call.operationId) {
        throw new Error(`Tool result ${event.toolCallId} has a mismatched operation identity.`);
      }
      if (event.operationId !== undefined) call.operationId = event.operationId;
      results.add(event.toolCallId);
    }
  }
}

type ToolResultEvent = Extract<SessionEvent, { type: "tool_result" }>;
type ToolCallEvent = Extract<SessionEvent, { type: "tool_call" }>;

function orderRecoveredToolResults(recordedEvents: SessionEvent[], newResults: ToolResultEvent[]): SessionEvent[] {
  const recoveryEvents: ToolResultEvent[] = [];
  const seen = new Set<ToolResultEvent>();
  for (const event of recordedEvents) {
    if (event.type !== "tool_result" || !event.recovered || seen.has(event)) continue;
    seen.add(event);
    recoveryEvents.push(event);
  }
  for (const event of newResults) {
    if (seen.has(event)) continue;
    seen.add(event);
    recoveryEvents.push(event);
  }
  if (!recoveryEvents.length) return recordedEvents;

  const base = recordedEvents.filter((event) => event.type !== "tool_result" || !event.recovered);
  // 从尾往前只记录最近一次调用之后的消息边界。canonical 消息本身也可能包含调用。
  const missing = new Set(recoveryEvents.map((result) => result.toolCallId));
  const legacy = missing.delete(undefined);
  const byId = new Map<string, number>();
  const byTool = new Map<string, Map<number | undefined, number>>();
  let next = base.length;
  for (let index = base.length - 1; index >= 0 && (missing.size || legacy); index -= 1) {
    const event = base[index]!;
    if (event.type === "tool_call") {
      if (event.toolCallId !== undefined && missing.delete(event.toolCallId)) byId.set(event.toolCallId, next);
      if (legacy) {
        const sequences = byTool.get(event.tool) ?? new Map<number | undefined, number>();
        if (!sequences.has(undefined)) sequences.set(undefined, next);
        if (!sequences.has(event.sequence)) sequences.set(event.sequence, next);
        byTool.set(event.tool, sequences);
      }
    } else if (event.type === "agent_message" && event.message.role === "assistant") {
      for (const part of event.message.content) {
        if (part.type === "toolCall" && missing.delete(part.id)) byId.set(part.id, next);
      }
      next = index;
    } else if ((event.type === "user_message" || event.type === "assistant_message") && !event.auditOnly) {
      next = index;
    }
  }

  const insertBefore = new Map<number, ToolResultEvent[]>();
  for (const result of recoveryEvents) {
    const boundary = (result.toolCallId === undefined
      ? byTool.get(result.tool)?.get(result.sequence)
      : byId.get(result.toolCallId)) ?? base.length;
    const pending = insertBefore.get(boundary) ?? [];
    pending.push(result);
    insertBefore.set(boundary, pending);
  }

  const ordered: SessionEvent[] = [];
  for (let index = 0; index <= base.length; index += 1) {
    for (const result of insertBefore.get(index) ?? []) ordered.push(result);
    const event = base[index];
    if (event) ordered.push(event);
  }
  return ordered;
}

/**
 * 补齐没有结果的工具调用。
 *
 * 进程被 Ctrl+C 或崩溃打断时，session 里会留下只有 tool_call 没有 tool_result 的记录，
 * 而模型协议要求每个 tool-call 必须有对应结果，缺一个整段历史就会被拒。这里根据审计账本
 * 补一条成功、取消、失败或 unknown 的结果；未提交执行证据的调用保守处理为 unknown。
 */
interface RecoveryLedgerEntry {
  tool: string;
  toolCallId?: string;
  sequence?: number;
  operationId: string;
  state?: ToolExecutionState;
  outcomeUnknownReason?: ToolOutcomeUnknownReason;
  evidence?: string;
  lifecycleSeen: boolean;
  hasResult: boolean;
  auditOnly?: boolean;
  discarded?: boolean;
  change?: CommittedFileChange;
  fileChangeIsResult?: boolean;
  retrySafety?: ToolRetrySafety;
  request?: unknown;
  turnId?: string;
}

interface RecoveryLedger {
  results: Array<Extract<SessionEvent, { type: "tool_result" }>>;
  discarded: SessionDiscardedToolCall[];
}

function interruptedToolResults(events: SessionEvent[], options: SessionReplayOptions): RecoveryLedger {
  const entries = new Map<string, RecoveryLedgerEntry>();
  const ensureEntry = (
    tool: string,
    toolCallId: string | undefined,
    sequence: number | undefined,
    auditOnly?: boolean
  ): RecoveryLedgerEntry => {
    if (!toolCallId) throw new Error("Session tool facts require an explicit toolCallId.");
    const current = entries.get(toolCallId);
    if (current) {
      current.sequence ??= sequence;
      current.auditOnly ??= auditOnly;
      return current;
    }
    const entry: RecoveryLedgerEntry = {
      tool,
      toolCallId,
      sequence,
      operationId: createToolOperationId(options.sessionId ?? "replay", toolCallId),
      lifecycleSeen: false,
      hasResult: false,
      auditOnly
    };
    entries.set(toolCallId, entry);
    return entry;
  };
  for (const event of events) {
    if (event.type === "user_message" && !event.auditOnly) {
      continue;
    }
    if (event.type === "assistant_message" && !event.auditOnly) {
      continue;
    }
    if (event.type === "agent_message") {
      if (event.message.role === "assistant") {
        for (const part of event.message.content) {
          if (part.type !== "toolCall") continue;
          const entry = ensureEntry(part.name, part.id, undefined);
          entry.request = part.arguments;
          entry.turnId = event.runtime?.turnId ?? entry.turnId;
        }
      } else {
        const entry = entries.get(event.message.toolCallId);
        if (entry) entry.hasResult = true;
      }
      continue;
    }
    if (event.type === "tool_call") {
      if (event.auditOnly) continue;
      const entry = ensureEntry(event.tool, event.toolCallId, event.sequence, event.auditOnly);
      entry.request = event.args;
      entry.turnId = event.runtime?.turnId ?? entry.turnId;
      continue;
    }
    if (event.type === "tool_execution") {
      if (event.change && !entries.has(event.toolCallId)) throw new Error("File commit has no matching tool call.");
      const entry = entries.get(event.toolCallId) ?? ensureEntry(event.tool, event.toolCallId, event.sequence);
      if (entry.lifecycleSeen && entry.operationId !== event.operationId) throw new Error("Conflicting operation identity in file change history.");
      if (event.change !== undefined) {
        const change = parseFileChange(event.change);
        if (!change || event.state !== "side_effect_committed") throw new Error("Invalid file commit evidence.");
        if (entry.change && (JSON.stringify(entry.change) !== JSON.stringify(change) || entry.fileChangeIsResult !== (event.fileChangeIsResult === true))) throw new Error("Conflicting file commit evidence.");
        entry.change = change;
        entry.fileChangeIsResult = event.fileChangeIsResult === true;
      }
      entry.operationId = event.operationId;
      entry.state = event.state;
      entry.retrySafety = event.retrySafety ?? entry.retrySafety;
      entry.outcomeUnknownReason = event.outcomeUnknownReason ?? entry.outcomeUnknownReason;
      entry.evidence = event.evidence;
      entry.lifecycleSeen = true;
      continue;
    }
    if (event.type === "tool_result") {
      const entry = event.toolCallId ? entries.get(event.toolCallId) : undefined;
      if (entry) {
        entry.hasResult = true;
        if (event.executionStatus === "cancelled" && resultStatus(event.result) === "skipped") {
          entry.state = "not_started";
          entry.lifecycleSeen = true;
          entry.discarded = true;
        }
      }
    }
  }

  const results: Array<Extract<SessionEvent, { type: "tool_result" }>> = [];
  const discarded: SessionDiscardedToolCall[] = [];
  for (const call of entries.values()) {
    if (!call.discarded) continue;
    discarded.push({
      tool: call.tool,
      toolCallId: call.toolCallId,
      sequence: call.sequence,
      operationId: call.operationId,
      state: "not_started",
      reason: "not_started"
    });
  }
  for (const call of entries.values()) {
    if (call.hasResult) continue;
    const state = call.lifecycleSeen ? call.state ?? "unknown" : "unknown";
    const operationId = call.operationId;
    const durableOutcome = call.lifecycleSeen && call.toolCallId && call.turnId && options.sessionId && call.request !== undefined
      ? options.resolveToolOutcome?.({ tool: call.tool, sessionId: options.sessionId, turnId: call.turnId, toolCallId: call.toolCallId, operationId, request: call.request })
      : undefined;
    if (durableOutcome) {
      results.push({ type: "tool_result", tool: call.tool, toolCallId: call.toolCallId, sequence: call.sequence, operationId, recovered: true, ...durableOutcome });
      continue;
    }
    if (state === "not_started") {
      discarded.push({
        tool: call.tool,
        toolCallId: call.toolCallId,
        sequence: call.sequence,
        operationId,
        state,
        reason: "not_started"
      });
      results.push({
        type: "tool_result",
        tool: call.tool,
        toolCallId: call.toolCallId,
        sequence: call.sequence,
        operationId,
        executionStatus: "cancelled",
        recovered: true,
        auditOnly: true,
        evidence: call.evidence,
        outcomeUnknownReason: call.outcomeUnknownReason,
        result: { status: "skipped", interrupted: true, recovered: true, executionStatus: "cancelled", operationId, evidence: call.evidence, outcomeUnknownReason: call.outcomeUnknownReason }
      });
      continue;
    }
    const retryableRead = call.retrySafety === "safe" && !call.change
      && (state === "admitted" || state === "running" || state === "cancel_requested");
    const executionStatus = call.change && call.fileChangeIsResult || state === "succeeded"
      ? "succeeded"
      : state === "cancelled" || retryableRead
        ? "cancelled"
        : state === "failed"
          ? "failed"
          : "unknown";
    const result = executionStatus === "succeeded"
      ? { status: "recovered-success", recovered: true, executionStatus, operationId, evidence: call.evidence, change: call.change }
      : executionStatus === "cancelled"
        ? { status: "cancelled", interrupted: true, recovered: true, executionStatus, operationId, evidence: call.evidence, retryable: retryableRead, message: retryableRead ? "Read interrupted without a persisted result; read again if still needed." : undefined }
        : executionStatus === "failed"
          ? { error: "Tool call failed before its result was persisted.", interrupted: true, recovered: true, executionStatus, operationId, evidence: call.evidence, change: call.change }
          : { error: "Tool call was interrupted; completion status is unknown.", interrupted: true, recovered: true, executionStatus: "unknown" as const, operationId, change: call.change };
    results.push({
      type: "tool_result",
      tool: call.tool,
      toolCallId: call.toolCallId,
      sequence: call.sequence,
      operationId,
      executionStatus,
      outcomeUnknownReason: call.outcomeUnknownReason,
      recovered: true,
      evidence: call.evidence,
      result: typeof result === "object" && result !== null ? { ...result, outcomeUnknownReason: call.outcomeUnknownReason } : result
    });
  }
  return { results, discarded };
}

function resultStatus(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const status = (value as Record<string, unknown>).status;
  return typeof status === "string" ? status : undefined;
}

function canonicalCheckpointPath(
  events: SessionEvent[],
  nodes: SessionMessageNode[],
  projection: SessionConversationProjection,
  projectionOptions: Parameters<typeof projectSessionConversation>[1]
): ((checkpoint: SessionContextCheckpoint, event: SessionEvent) => { applicable: boolean; start: number } | undefined) | undefined {
  const byId = new Map(nodes.map((node, index) => [node.id, index]));
  if (byId.size !== nodes.length) return undefined;
  const callNodes = new Map<string, number>();
  const resultNodes = new Map<string, number>();
  for (const [index, node] of nodes.entries()) {
    if (node.message.role === "assistant") {
      for (const part of node.message.content) if (part.type === "toolCall") callNodes.set(part.id, index);
    } else if (node.message.role === "toolResult") resultNodes.set(node.message.toolCallId, index);
  }
  const auditWeights = new Int32Array(nodes.length);
  const auditBefore = new Int32Array(nodes.length);
  const nodesByEvent = new Map(nodes.map((node, index) => [node.eventIndex, index]));
  let audits = 0;
  const canonicalCalls = new Set<string>();
  const canonicalResults = new Set<string>();
  const pendingCalls = new Set<string>();
  const pendingResults = new Set<string>();
  for (const [index, event] of events.entries()) {
    const node = nodesByEvent.get(index);
    if (node !== undefined) auditBefore[node] = audits;
    if ((event.type === "tool_call" || event.type === "tool_result") && !event.auditOnly) {
      audits += 1;
      const canonical = event.toolCallId === undefined ? undefined
        : (event.type === "tool_call" ? callNodes : resultNodes).get(event.toolCallId);
      if (canonical !== undefined && nodes[canonical]!.eventIndex > index) auditWeights[canonical]! += 1;
    }
    if (event.type === "assistant_message" && !event.auditOnly && !isPartialReply(event) && (event.content || event.reasoningContent)) {
      const canonical = event.messageId === undefined ? undefined : byId.get(event.messageId);
      if (canonical === undefined || nodes[canonical]!.message.role !== "assistant" || nodes[canonical]!.eventIndex >= index) return undefined;
    }
    if (event.type === "agent_message" && event.message.role === "assistant") {
      for (const part of event.message.content) if (part.type === "toolCall") {
        if (canonicalCalls.has(part.id)) return undefined;
        canonicalCalls.add(part.id);
        pendingCalls.delete(part.id);
      }
    } else if (event.type === "agent_message" && event.message.role === "toolResult") {
      if (canonicalResults.has(event.message.toolCallId)) return undefined;
      canonicalResults.add(event.message.toolCallId);
      pendingResults.delete(event.message.toolCallId);
    } else if (event.type === "tool_call" && !event.auditOnly) {
      if (!event.toolCallId) return undefined;
      if (!canonicalCalls.has(event.toolCallId)) pendingCalls.add(event.toolCallId);
    } else if (event.type === "tool_result" && !event.auditOnly) {
      if (!event.toolCallId) return undefined;
      if (!canonicalResults.has(event.toolCallId)) pendingResults.add(event.toolCallId);
    }
    if (event.type === "context_checkpoint" && (pendingCalls.size || pendingResults.size)) return undefined;
  }
  const parents = new Int32Array(nodes.length).fill(-1);
  const children = nodes.map(() => [] as number[]);
  const roots: number[] = [];
  for (const [index, node] of nodes.entries()) {
    if (node.parentId === undefined) roots.push(index);
    else {
      const parent = byId.get(node.parentId);
      if (parent === undefined || parent >= index) return undefined;
      parents[index] = parent;
      children[parent]!.push(index);
    }
  }
  const physical = projectSessionConversation(events, projectionOptions);
  const weights = new Int32Array(nodes.length);
  const unindexedBefore = new Int32Array(nodes.length);
  let unindexed = 0;
  for (const reference of physical.references) {
    if (reference.id === undefined) { unindexed += 1; continue; }
    const index = byId.get(reference.id);
    if (index === undefined || weights[index]) return undefined;
    weights[index] = 1;
    unindexedBefore[index] = unindexed;
  }
  const starts = new Int32Array(nodes.length);
  const ends = new Int32Array(nodes.length);
  const lengths = new Int32Array(nodes.length);
  const pathAudits = new Int32Array(nodes.length);
  for (let index = 0; index < nodes.length; index += 1) {
    lengths[index] = weights[index]! + (parents[index]! < 0 ? 0 : lengths[parents[index]!]!);
    pathAudits[index] = auditWeights[index]! + (parents[index]! < 0 ? 0 : pathAudits[parents[index]!]!);
  }
  let order = 0;
  const stack = [...roots].reverse().map((index) => ({ index, leaving: false }));
  while (stack.length) {
    const { index, leaving } = stack.pop()!;
    if (leaving) ends[index] = order;
    else {
      starts[index] = order++;
      stack.push({ index, leaving: true });
      for (let child = children[index]!.length - 1; child >= 0; child -= 1) {
        stack.push({ index: children[index]![child]!, leaving: false });
      }
    }
  }
  const ancestors = [parents];
  for (let span = 2; span <= nodes.length; span *= 2) {
    const previous = ancestors.at(-1)!;
    ancestors.push(Int32Array.from(previous, (parent) => parent < 0 ? -1 : previous[parent]!));
  }
  const slots = new Map<string, number>();
  for (const event of events) if (event.type === "message_version_selected" && !slots.has(event.slotId)) slots.set(event.slotId, slots.size);
  let size = 1;
  while (size < Math.max(nodes.length, slots.size)) size *= 2;
  const latest = new Int32Array(size * 2).fill(-1);
  const selectedStart = new Int32Array(size * 2);
  const selectedEnd = new Int32Array(size * 2).fill(nodes.length);
  const nodeEvents = new Map(nodes.map((node, index) => [events[node.eventIndex], index]));
  const leaves = new Map<SessionEvent, number>();
  let lastNode = -1;
  for (const event of events) {
    const node = nodeEvents.get(event);
    if (node !== undefined) {
      lastNode = node;
      let position = size + starts[node]!;
      latest[position] = node;
      while ((position = Math.floor(position / 2)) > 0) latest[position] = Math.max(latest[position * 2]!, latest[position * 2 + 1]!);
    }
    if (event.type === "message_version_selected") {
      const selected = byId.get(event.messageId);
      let position = size + slots.get(event.slotId)!;
      selectedStart[position] = selected === undefined ? nodes.length : starts[selected]!;
      selectedEnd[position] = selected === undefined ? 0 : ends[selected]!;
      while ((position = Math.floor(position / 2)) > 0) {
        selectedStart[position] = Math.max(selectedStart[position * 2]!, selectedStart[position * 2 + 1]!);
        selectedEnd[position] = Math.min(selectedEnd[position * 2]!, selectedEnd[position * 2 + 1]!);
      }
    }
    if (event.type !== "context_checkpoint") continue;
    if (selectedStart[1]! >= selectedEnd[1]!) continue;
    let left = size + selectedStart[1]!;
    let right = size + selectedEnd[1]!;
    let leaf = -1;
    while (left < right) {
      if (left % 2) leaf = Math.max(leaf, latest[left++]!);
      if (right % 2) leaf = Math.max(leaf, latest[--right]!);
      left = Math.floor(left / 2);
      right = Math.floor(right / 2);
    }
    leaves.set(event, leaf < 0 ? lastNode : leaf);
  }
  const activeIds = activeSessionMessageIds(events, nodes);
  return (checkpoint, event) => {
    const leaf = leaves.get(event);
    if (leaf === undefined || leaf < 0) return undefined;
    let start: number;
    if (checkpoint.firstKeptMessageId === undefined) start = Math.min(checkpoint.firstKeptMessageIndex, lengths[leaf]!);
    else {
      const kept = byId.get(checkpoint.firstKeptMessageId);
      if (kept === undefined || !weights[kept] || starts[leaf]! < starts[kept]! || starts[leaf]! >= ends[kept]!) return undefined;
      start = lengths[kept]! - 1;
    }
    if (unindexed || audits) {
      if (activeIds.has(nodes[leaf]!.id)) return undefined;
      let divergent = leaf;
      for (let level = ancestors.length - 1; level >= 0; level -= 1) {
        const parent = ancestors[level]![divergent]!;
        if (parent >= 0 && !activeIds.has(nodes[parent]!.id)) divergent = parent;
      }
      const shared = parents[divergent]!;
      const sharedLength = shared < 0 ? 0 : lengths[shared]!;
      if (lengths[leaf]! <= sharedLength) return undefined;
      divergent = leaf;
      for (let level = ancestors.length - 1; level >= 0; level -= 1) {
        const parent = ancestors[level]![divergent]!;
        if (parent >= 0 && lengths[parent]! > sharedLength) divergent = parent;
      }
      const unknownBefore = unindexedBefore[divergent]! + auditBefore[divergent]! - pathAudits[divergent]!;
      const covered = checkpoint.firstKeptMessageId === undefined
        ? checkpoint.firstKeptMessageIndex > sharedLength + unknownBefore
        : start > sharedLength;
      return covered ? { applicable: false, start: 0 } : undefined;
    }
    if (start === 0) return { applicable: true, start };
    let covered = leaf;
    for (let level = ancestors.length - 1; level >= 0; level -= 1) {
      const parent = ancestors[level]![covered]!;
      if (parent >= 0 && lengths[parent]! >= start) covered = parent;
    }
    return { applicable: projection.references[start - 1]?.id === nodes[covered]!.id, start };
  };
}

function contextCheckpointPath(
  events: SessionEvent[],
  nodes: SessionMessageNode[],
  projection: SessionConversationProjection,
  projectionOptions: Parameters<typeof projectSessionConversation>[1],
  projectSourcePrefix?: (events: SessionEvent[]) => SessionConversationProjection
): (checkpoint: SessionContextCheckpoint, source: SessionEvent) => { applicable: boolean; start?: number } {
  if (!events.some((event) => event.type === "context_checkpoint")) return () => ({ applicable: true });
  const activeIds = activeSessionMessageIds(events, nodes);
  if (nodes.every((node) => activeIds.has(node.id))) return () => ({ applicable: true });
  const canonicalPath = projectSourcePrefix ? undefined : canonicalCheckpointPath(events, nodes, projection, projectionOptions);
  const projectedIndexes = new Map(projection.references.map((reference, index) => [reference.id, index]));
  const indexes = new Map<string, number[]>();
  const eventIndexes = new Map(events.map((event, index) => [event, index]));
  const key = (checkpoint: SessionContextCheckpoint): string => JSON.stringify([
    checkpoint.createdAt, checkpoint.firstKeptMessageId, checkpoint.firstKeptMessageIndex,
    checkpoint.compactedMessages, checkpoint.summary, checkpoint.tokensBefore, checkpoint.formatVersion,
    checkpoint.state, checkpoint.evidence, checkpoint.parentCreatedAt, checkpoint.coveredMessageCount,
    checkpoint.tokensAfter, checkpoint.summaryProvider, checkpoint.summaryModel, checkpoint.summaryPromptVersion
  ]);
  for (const [index, event] of events.entries()) {
    if (event.type !== "context_checkpoint") continue;
    const identity = key(event);
    const matches = indexes.get(identity) ?? [];
    matches.push(index);
    indexes.set(identity, matches);
  }
  const cache = new Map<number, { applicable: boolean; start?: number }>();
  return (checkpoint, source) => {
    const sourceIndex = eventIndexes.get(source)!;
    const matches = source.type === "context_checkpoint" ? [] : indexes.get(key(checkpoint)) ?? [];
    let left = 0;
    let right = matches.length;
    while (left < right) {
      const middle = Math.floor((left + right) / 2);
      if (matches[middle]! < sourceIndex) left = middle + 1;
      else right = middle;
    }
    const eventIndex = source.type === "context_checkpoint" ? sourceIndex : matches[left - 1];
    if (eventIndex === undefined) return { applicable: false };
    const cached = cache.get(eventIndex);
    if (cached) return cached;
    const keptIndex = checkpoint.firstKeptMessageId === undefined ? -1
      : projectedIndexes.get(checkpoint.firstKeptMessageId) ?? -1;
    if (keptIndex >= 0) {
      const result = { applicable: true, start: keptIndex };
      cache.set(eventIndex, result);
      return result;
    }
    const indexed = canonicalPath?.(checkpoint, events[eventIndex]!);
    if (indexed) {
      cache.set(eventIndex, indexed);
      return indexed;
    }
    const sourcePrefix = events.slice(0, eventIndex);
    const original = projectSourcePrefix?.(sourcePrefix)
      ?? projectSessionConversation(activeSessionEventsForPath(sourcePrefix), projectionOptions, sourcePrefix);
    const originalKeptIndex = checkpoint.firstKeptMessageId === undefined ? -1
      : original.references.findIndex((reference) => reference.id === checkpoint.firstKeptMessageId);
    const start = originalKeptIndex >= 0 ? originalKeptIndex : Math.min(checkpoint.firstKeptMessageIndex, original.messages.length);
    const covered = original.references.slice(0, start);
    const applicable = covered.every((reference, index) => reference.id === undefined || reference.id === projection.references[index]?.id);
    const result = { applicable, start: covered.some((reference) => reference.id !== undefined) ? start : undefined };
    cache.set(eventIndex, result);
    return result;
  };
}

function latestContextState(events: SessionEvent[], accepts: (state: SessionContextState, event: SessionEvent) => boolean): SessionContextState | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if ((event?.type === "assistant_message" || event?.type === "user_message") && event.contextState !== undefined && accepts(event.contextState, event)) return event.contextState;
  }
  return undefined;
}

function latestContextCheckpoint(
  events: SessionEvent[],
  resolve: (checkpoint: SessionContextCheckpoint, source: SessionEvent) => { applicable: boolean; start?: number }
): { checkpoint: SessionContextCheckpoint; start?: number } | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type !== "context_checkpoint") continue;
    const resolved = resolve(event, event);
    if (!resolved.applicable) continue;
    return { start: resolved.start, checkpoint: {
      summary: event.summary,
      firstKeptMessageId: event.firstKeptMessageId,
      firstKeptMessageIndex: event.firstKeptMessageIndex,
      tokensBefore: event.tokensBefore,
      compactedMessages: event.compactedMessages,
      createdAt: event.createdAt,
      formatVersion: event.formatVersion,
      state: event.state === undefined ? undefined : {
        ...event.state,
        goal: [...event.state.goal],
        constraints: [...event.state.constraints],
        done: [...event.state.done],
        inProgress: [...event.state.inProgress],
        blocked: [...event.state.blocked],
        decisions: [...event.state.decisions],
        errorsAndFixes: [...event.state.errorsAndFixes],
        userMessages: [...event.state.userMessages],
        nextSteps: [...event.state.nextSteps],
        criticalContext: [...event.state.criticalContext],
        promises: [...event.state.promises],
        waitingOn: [...event.state.waitingOn]
      },
      evidence: event.evidence?.map((claim) => ({
        ...claim,
        references: claim.references.map((item) => ({ ...item }))
      })),
      parentCreatedAt: event.parentCreatedAt,
      coveredMessageCount: event.coveredMessageCount,
      tokensAfter: event.tokensAfter,
      summaryProvider: event.summaryProvider,
      summaryModel: event.summaryModel,
      summaryPromptVersion: event.summaryPromptVersion
    } };
  }
  return undefined;
}

function applyContextCheckpoint(
  projection: SessionConversationProjection,
  checkpoint: SessionContextCheckpoint | undefined,
  resolvedStart?: number
): SessionConversationProjection {
  if (!checkpoint) return projection;
  const idBoundary = checkpoint.firstKeptMessageId === undefined
    ? -1
    : projection.references.findIndex((reference) => reference.id === checkpoint.firstKeptMessageId);
  const start = resolvedStart ?? (idBoundary >= 0
    ? idBoundary
    : Math.min(checkpoint.firstKeptMessageIndex, projection.messages.length));
  return {
    messages: projection.messages.slice(start),
    references: projection.references.slice(start)
  };
}

export function sessionUsage(events: SessionEvent[]): SessionUsage[] {
  const usage: SessionUsage[] = [];
  for (const event of events) {
    if (event.type === "assistant_message" && event.usage !== undefined) usage.push(event.usage);
    if (event.type === "user_message" && event.preparationUsage !== undefined) {
      for (const item of event.preparationUsage) usage.push(item);
    }
    if ("relatedUsage" in event && event.relatedUsage !== undefined) {
      for (const item of event.relatedUsage) usage.push(item);
    }
  }
  return usage;
}

function sessionModelRequests(events: SessionEvent[]): ModelRequestMetrics[] {
  const requests: ModelRequestMetrics[] = [];
  for (const event of events) if (event.type === "model_request") requests.push(event.metrics);
  return requests;
}

export function sessionEventsToConversation(
  events: SessionEvent[],
  options: {
    discardedToolCallIds?: ReadonlySet<string>;
    recoveredToolResults?: ReadonlyArray<Extract<SessionEvent, { type: "tool_result" }>>;
  } = {}
): AgentMessage[] {
  return projectSessionConversation(events, options).messages;
}

interface SessionConversationProjection {
  messages: AgentMessage[];
  references: SessionMessageReference[];
}

function uncoveredCanonicalToolCalls(
  events: readonly SessionEvent[],
  sourceEvents: readonly SessionEvent[]
): ReadonlySet<SessionEvent> {
  const uncovered = new Set<SessionEvent>();
  if (!events.some(event => event.type === "agent_message" && event.message.role === "assistant")) return uncovered;
  const projected = new Set(events);
  let frontier: Extract<SessionEvent, { type: "agent_message" }> | undefined;
  let tail: SessionEvent[] = [];
  const finishSegment = (): void => {
    if (frontier?.message.role !== "assistant" || !projected.has(frontier)
      || !frontier.message.content.some((part) => part.type === "toolCall")) return;
    for (const event of tail) if (projected.has(event)) uncovered.add(event);
  };
  for (const event of sourceEvents) {
    if ((event.type === "user_message" && !event.auditOnly) || event.type === "turn_interrupted") {
      finishSegment();
      frontier = undefined;
      tail = [];
    } else if (event.type === "agent_message" && event.message.role === "assistant") {
      frontier = event;
      tail = [];
    } else if (frontier && event.type === "tool_call" && event.toolCallId && !event.auditOnly && event.importSource === undefined) {
      tail.push(event);
    }
  }
  finishSegment();
  return uncovered;
}

function projectSessionConversation(
  events: SessionEvent[],
  options: {
    ownedRetryTurnId?: string;
    discardedToolCallIds?: ReadonlySet<string>;
    recoveredToolResults?: ReadonlyArray<Extract<SessionEvent, { type: "tool_result" }>>;
  } = {},
  sourceEvents: readonly SessionEvent[] = events
): SessionConversationProjection {
  const userIds = new Set<string>();
  for (const event of events) if (event.type === "user_message" && event.messageId) userIds.add(event.messageId);
  const emotionMetadata = sessionMessageMetadataForIds(events, userIds);
  const uncoveredCalls = new Set(uncoveredCanonicalToolCalls(events, sourceEvents));
  if (options.ownedRetryTurnId) for (const event of events) {
    if (event.type === "tool_call" && !event.auditOnly && event.importSource === undefined
      && event.runtime?.turnId === options.ownedRetryTurnId) uncoveredCalls.add(event);
  }
  events = completeCanonicalStepResults(events);
  const messages: AgentMessage[] = [];
  const references: SessionMessageReference[] = [];
  const pendingCalls: ToolCallEvent[] = [];
  const openCalls = new Set<string>();
  // Canonical agent_message 与审计事件会同时记录同一次调用；无论落盘顺序如何都只投影一次。
  const canonicalCallIds = new Set<string>();
  const canonicalResultIds = new Set<string>();
  for (const event of events) {
    if (event.type !== "agent_message") continue;
    if (event.message.role === "toolResult") canonicalResultIds.add(event.message.toolCallId);
    else for (const part of event.message.content) if (part.type === "toolCall") canonicalCallIds.add(part.id);
  }
  let callsFlushed = false;
  let canonicalTurn = false;
  const projectedTailCallIds = new Set<string>();
  let recoveryByCall: Map<string, Array<{ event: ToolResultEvent; order: number }>> | undefined;
  const consumedRecoveredResults = new Set<Extract<SessionEvent, { type: "tool_result" }>>();
  const appendMessage = (message: AgentMessage, id?: string, parentId?: string, slotId?: string): void => {
    references.push({ id, index: messages.length, parentId, slotId });
    messages.push(message);
  };

  const flushPendingCalls = (): void => {
    if (!pendingCalls.length || callsFlushed) return;
    appendMessage(toolCallsMessage(pendingCalls));
    callsFlushed = true;
  };

  const resetPendingCalls = (): void => {
    pendingCalls.splice(0, pendingCalls.length);
    openCalls.clear();
    callsFlushed = false;
  };

  const appendToolResult = (
    event: Extract<SessionEvent, { type: "tool_result" }>,
    toolCallId: string
  ): void => {
    appendMessage(toolResultMessage(event, toolCallId));
    openCalls.delete(toolCallId);
  };

  const appendRecoveredResultsForOpenCalls = (): void => {
    if (!openCalls.size || !options.recoveredToolResults?.length) return;
    // 被分支筛选或中断标记隔开的调用才需要补查。每个调用按恢复顺序消费一次。
    if (!recoveryByCall) {
      recoveryByCall = new Map();
      const results = [...new Set(options.recoveredToolResults)];
      for (let order = results.length - 1; order >= 0; order--) {
        const event = results[order]!;
        if (!event.toolCallId) continue;
        const queue = recoveryByCall.get(event.toolCallId) ?? [];
        queue.push({ event, order });
        recoveryByCall.set(event.toolCallId, queue);
      }
    }
    const pending = [];
    for (const id of openCalls) {
      const next = recoveryByCall.get(id)?.pop();
      if (next) pending.push(next);
    }
    pending.sort((left, right) => left.order - right.order);
    for (const { event } of pending) {
      const toolCallId = event.toolCallId!;
      consumedRecoveredResults.add(event);
      if (event.auditOnly || options.discardedToolCallIds?.has(toolCallId)) {
        openCalls.delete(toolCallId);
        continue;
      }
      flushPendingCalls();
      appendToolResult(event, toolCallId);
    }
  };

  for (const event of events) {
    if (
      (event.type === "user_message"
        || event.type === "assistant_message"
        || event.type === "tool_call"
        || event.type === "tool_result")
      && event.auditOnly
    ) continue;
    if (event.type === "user_message") {
      flushPendingCalls();
      appendRecoveredResultsForOpenCalls();
      resetPendingCalls();
      const snapshot = event.messageId ? emotionMetadata.get(event.messageId)?.emotionSnapshot : undefined;
      const userMessage = withMessageSentAt(userTextMessage(event), event);
      appendMessage(typeof snapshot === "string" ? { ...userMessage, emotionSnapshot: snapshot } : userMessage,
        event.messageId, event.parentMessageId, event.slotId);
      canonicalTurn = false;
      projectedTailCallIds.clear();
      continue;
    }

    if (event.type === "turn_interrupted") {
      flushPendingCalls();
      appendRecoveredResultsForOpenCalls();
      resetPendingCalls();
      appendMessage(userTextMessage(event));
      canonicalTurn = false;
      projectedTailCallIds.clear();
      continue;
    }

    if (event.type === "agent_message") {
      flushPendingCalls();
      appendRecoveredResultsForOpenCalls();
      resetPendingCalls();
      if (event.message.role === "assistant") {
        const message = agentAssistantMessage(event.message, (part) => part.type === "toolCall" && options.discardedToolCallIds?.has(part.id) === true);
        if (message.content.length) appendMessage(message, event.messageId, event.parentMessageId, event.slotId);
      } else {
        appendMessage(event.message, event.messageId, event.parentMessageId, event.slotId);
      }
      if (event.message.role !== "assistant") {
        openCalls.delete(event.message.toolCallId);
      }
      canonicalTurn = true;
      continue;
    }

    if (event.type === "assistant_message") {
      if (canonicalTurn || isPartialReply(event)) continue;
      flushPendingCalls();
      appendRecoveredResultsForOpenCalls();
      resetPendingCalls();
      const message = flatAssistantMessage(event);
      if (message.content.length) appendMessage(message, event.messageId, event.parentMessageId, event.slotId);
      continue;
    }

    if (event.type === "tool_call") {
      if (event.toolCallId && options.discardedToolCallIds?.has(event.toolCallId)) continue;
      if (event.toolCallId && canonicalCallIds.has(event.toolCallId)) continue;
      if (canonicalTurn && event.importSource === undefined && !uncoveredCalls.has(event)) {
        const id = event.toolCallId!;
        openCalls.add(id);
        continue;
      }
      if (uncoveredCalls.has(event) && event.toolCallId) projectedTailCallIds.add(event.toolCallId);
      if (callsFlushed && openCalls.size === 0) resetPendingCalls();
      pendingCalls.push(event);
      openCalls.add(event.toolCallId!);
      callsFlushed = false;
      continue;
    }

    if (event.type === "tool_result") {
      if (event.toolCallId && options.discardedToolCallIds?.has(event.toolCallId)) continue;
      if (event.toolCallId && canonicalResultIds.has(event.toolCallId)) continue;
      if (event.recovered && consumedRecoveredResults.has(event)) continue;
      // 已提交批次继续使用 canonical；未提交尾批次的持久结果随已投影的调用一起保留。
      if (canonicalTurn && !event.recovered && event.importSource === undefined
        && !(event.toolCallId && projectedTailCallIds.has(event.toolCallId))) continue;
      const toolCallId = event.toolCallId!;
      flushPendingCalls();
      appendToolResult(event, toolCallId);
      continue;
    }

    flushPendingCalls();
  }

  flushPendingCalls();
  appendRecoveredResultsForOpenCalls();
  return { messages, references };
}

function completeCanonicalStepResults(events: SessionEvent[]): SessionEvent[] {
  if (!events.some(event => event.type === "agent_message" && event.message.role === "assistant")) return events;
  const canonicalResults = new Set<string>();
  const auditedResults = new Map<string, ToolResultEvent>();
  for (const event of events) {
    if (event.type === "agent_message") {
      if (event.message.role === "toolResult") canonicalResults.add(event.message.toolCallId);
    } else if (event.type === "tool_result" && event.toolCallId && !event.auditOnly) {
      auditedResults.set(event.toolCallId, event);
    }
  }
  if (!auditedResults.size) return events;
  const completed: SessionEvent[] = [];
  for (const event of events) {
    completed.push(event);
    if (event.type !== "agent_message" || event.message.role !== "assistant") continue;
    for (const part of event.message.content) {
      if (part.type !== "toolCall" || canonicalResults.has(part.id)) continue;
      const result = auditedResults.get(part.id);
      if (!result || result.tool !== part.name) continue;
      canonicalResults.add(part.id);
      completed.push({ type: "agent_message", message: {
        ...toolResultMessage(result, part.id),
        isError: result.executionStatus !== undefined && result.executionStatus !== "succeeded"
      } });
    }
  }
  return completed;
}

// 下面五个函数由一行或几行事件得到一条消息。会话消息分页按来源行拼装时也用它们，两条路径的结果才会相同。

export function userTextMessage(event: { content: string }): AgentUserMessage {
  return { role: "user", content: event.content };
}

/** omit 为真的部分不进消息。可能一个部分都不剩，由调用方决定要不要这条消息。 */
export function agentAssistantMessage(message: AgentAssistantMessage, omit: (part: AgentAssistantMessage["content"][number], index: number) => boolean): AgentAssistantMessage {
  return { ...message, content: message.content.filter((part, index) => !omit(part, index)) };
}

/** 没有文字、也没有可以回放的思考时，content 是空的。 */
export function flatAssistantMessage(event: Extract<SessionEvent, { type: "assistant_message" }>): AgentAssistantMessage {
  return { role: "assistant", content: [...replayReasoningParts(event.reasoningBlocks), ...(event.content ? [{ type: "text" as const, text: event.content }] : [])] };
}

/** 连续的几次调用合成一条消息，文字和思考各取最后一个写了的。 */
export function toolCallsMessage(calls: readonly ToolCallEvent[]): AgentAssistantMessage {
  let assistantContent = "";
  let reasoningBlocks: ReasoningBlock[] | undefined;
  for (const call of calls) {
    assistantContent = call.assistantContent ?? assistantContent;
    reasoningBlocks = call.reasoningBlocks ?? reasoningBlocks;
  }
  return {
    role: "assistant",
    content: [
      ...replayReasoningParts(reasoningBlocks),
      ...(assistantContent ? [{ type: "text" as const, text: assistantContent }] : []),
      ...calls.map((call) => ({ type: "toolCall" as const, id: call.toolCallId!, name: call.tool, arguments: normalizeToolArguments(call.args) }))
    ]
  };
}

export function toolResultMessage(event: ToolResultEvent, toolCallId: string): AgentToolResultMessage {
  return {
    role: "toolResult",
    toolCallId,
    toolName: event.tool,
    content: [{ type: "text", text: stringifyResult(event.result) }],
    details: event.result,
    ...(event.executionStatus === undefined ? {} : { isError: event.executionStatus !== "succeeded" })
  };
}

function replayReasoningParts(blocks: ReasoningBlock[] | undefined): AgentReasoningContent[] {
  return (blocks ?? [])
    .filter((block) => block.text && block.providerOptions)
    .map((block) => ({ type: "reasoning", text: block.text, providerMetadata: block.providerOptions }));
}

function normalizeToolArguments(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : { value };
}

function stringifyResult(result: unknown): string {
  if (typeof result === "string") return result;
  try {
    return JSON.stringify(result);
  } catch {
    return String(result);
  }
}

function sessionIdFromPath(filePath: string): string | undefined {
  const base = path.basename(filePath);
  return base.endsWith(".jsonl") ? base.slice(0, -6) : undefined;
}
