import { isPartialReply } from "./partialReply.js";
import { isQueuedMessageReceipt } from "./queuedMessages.js";
import { assertRetryWindow } from "./retryCommit.js";
import { sameRuntimeHighWater, validateRuntimeEventRecord } from "./runtimeEvent.js";
import { resolveRetryScope } from "./retryOrigin.js";
import type { BlockedReason } from "../agent/types.js";
import type { SessionEvent } from "./recorder.js";
import type { SessionReplay } from "./replay.js";
import type { InterruptedTurn } from "./turnStore.js";

export type ContinuationPlan =
  | { action: "continue"; remainingSteps: number }
  | { action: "finished" }
  | {
    action: "block";
    message: string;
    blockedReason: BlockedReason;
    requiredAction: string;
  }
  | { action: "require-user-input"; message: string }
  | { action: "exhausted"; message: string };

type RecoveryEvidence = Pick<
  SessionReplay,
  "events" | "recoveredToolResults" | "retrySourceEvents"
>;

export function admissionRecoveryInputConflict(
  turn: InterruptedTurn,
  events: readonly SessionEvent[],
  recoveredUserMessageId: string | undefined
): { admittedUserMessageId: string; recoveredUserMessageId: string } | undefined {
  if (turn.retryOrigin || turn.systemPrompt !== undefined || turn.completedSteps !== 0 || turn.terminal
    || !recoveredUserMessageId) return undefined;
  const highWater = turn.runtimeHighWater;
  const owner = turn.turnId;
  if (!owner || !highWater) return undefined;
  const witnesses = events.flatMap((event, index) => sameRuntimeHighWater(event.runtime, highWater) ? [index] : []);
  if (witnesses.length !== 1) return undefined;
  const users = events.slice(0, witnesses[0]! + 1).filter((event): event is Extract<SessionEvent, { type: "user_message" }> =>
    event.type === "user_message" && !event.auditOnly && event.runtime?.turnId === owner);
  if (users.length !== 1) return undefined;
  const admitted = users[0]!;
  const id = admitted.messageId;
  if (!id || admitted.importSource !== undefined || !admitted.runtime?.runId || !validateRuntimeEventRecord(admitted.runtime)) return undefined;
  if (events.some(event => event.runtime?.runId === admitted.runtime!.runId && event.runtime?.turnId !== owner)
    || events.filter(event => (event.type === "agent_message" || event.type === "user_message" && !event.auditOnly)
      && event.messageId === id).length !== 1) return undefined;
  if (events.some(event => event.importSource === undefined && event.runtime?.turnId === owner
    && Boolean(event.runtime.runId) && validateRuntimeEventRecord(event.runtime)
    && event.runtime.eventSeq > admitted.runtime!.eventSeq
    && (event.type === "agent_message" || event.type === "tool_execution"
      || (event.type === "user_message" || event.type === "tool_call" || event.type === "tool_result") && !event.auditOnly
      || event.type === "model_request" && event.metrics.requestContext?.operation === "agent"))) return undefined;
  return id === recoveredUserMessageId ? undefined
    : { admittedUserMessageId: id, recoveredUserMessageId };
}

export function resolveContinuationPlan(
  turn: InterruptedTurn,
  replay: RecoveryEvidence,
  turnLimit: number
): ContinuationPlan {
  const turnId = turn.turnId ?? turn.runtimeHighWater?.turnId;
  const retry = turn.retryOrigin ? resolveRetryScope(replay.retrySourceEvents ?? replay.events, turn.retryOrigin, turn) : undefined;
  if (turn.retryOrigin) assertRetryWindow(replay.retrySourceEvents ?? replay.events, turn.retryOrigin, turn.retryWindow);
  if (retry && retry.status !== "active") return { action: "finished" };
  if (turnId && replay.events.some((event) => event.type === "turn_status"
    && event.runtime?.turnId === turnId
    && (event.status === "completed" || event.status === "cancelled" && event.stopReason !== "paused"))) {
    return { action: "finished" };
  }
  const latestInput = [...replay.events].reverse().find((event) => event.type === "user_message" && event.runtime?.turnId);
  if (!retry && turnId && latestInput?.runtime?.turnId && latestInput.runtime.turnId !== turnId) return { action: "finished" };
  if (!turnId) {
    const pausedIndex = lastPausedIndex(replay.events);
    if (pausedIndex >= 0 && replay.events.slice(pausedIndex + 1).some((event) => event.type === "user_message" && !isQueuedMessageReceipt(event))) {
      return { action: "finished" };
    }
  }
  const operationTurnIds = toolOperationTurnIds(replay.events);
  const unsafeTools = new Set<string>();

  for (const operation of unknownToolOperations(replay)) {
    const operationTurnId = operation.toolCallId
      ? operationTurnIds.get(operation.toolCallId)
      : undefined;
    if (!turnId || !operationTurnId || operationTurnId === turnId) unsafeTools.add(operation.tool);
  }

  if (unsafeTools.size > 0) {
    return {
      action: "block",
      message: `${[...unsafeTools].join("、")} 可能产生了未确认的副作用，恢复已阻塞。`,
      blockedReason: "unsafe_action_required",
      requiredAction: "Inspect the session facts and workspace, then start a new turn after resolving the unknown tool operation."
    };
  }
  if (retry && retry.final?.messageId === retry.cursor && !turn.terminal && !turn.retryCommit) {
    return { action: "block", blockedReason: "environment_unavailable",
      message: "Retry stopped between an intermediate reply and queued-message delivery; its final outcome is not recorded.",
      requiredAction: "Inspect the saved reply and undelivered messages, then explicitly start a new turn. No tool operation has been rerun." };
  }
  if (
    turn.terminal?.status === "blocked"
    && (turn.terminal.blockedReason === "missing_user_input"
      || turn.terminal.blockedReason === "unsafe_action_required")
  ) {
    return {
      action: "require-user-input",
      message: turn.terminal.requiredAction
        ? `This blocked turn requires a new user message: ${turn.terminal.requiredAction}`
        : "This blocked turn requires a new user message before it can continue."
    };
  }
  const remainingSteps = turnLimit - turn.completedSteps;
  if (remainingSteps < 1) {
    return {
      action: "exhausted",
      message: `The interrupted turn already reached its ${String(turnLimit)}-step limit. Send a new user message to start another turn.`
    };
  }
  return { action: "continue", remainingSteps };
}

export function pausedTurnAvailable(turn: InterruptedTurn, replay: Pick<SessionReplay, "events">): boolean {
  const turnId = turn.turnId ?? turn.runtimeHighWater?.turnId;
  if (turn.retryOrigin && resolveRetryScope("retrySourceEvents" in replay && Array.isArray(replay.retrySourceEvents) ? replay.retrySourceEvents : replay.events, turn.retryOrigin, turn).status !== "active") return false;
  const pausedIndex = lastPausedIndex(replay.events, turnId);
  if (pausedIndex < 0) return false;
  if (executionAfterPause(replay.events, pausedIndex, turnId)) return false;
  // 暂停前后排队的消息只留下收件凭据，还没有开始新的一轮。
  return !replay.events.slice(pausedIndex + 1).some((event) => event.type === "user_message" && !isQueuedMessageReceipt(event)
    || event.type === "turn_status" && (event.status === "completed" || event.status === "cancelled" && event.stopReason !== "paused")
      && (turnId === undefined || event.runtime?.turnId === undefined || event.runtime.turnId === turnId));
}

function executionAfterPause(events: readonly SessionEvent[], pausedIndex: number, turnId?: string): boolean {
  const pause = events[pausedIndex];
  if (!turnId || pause?.type !== "turn_status" || pause.status !== "cancelled"
    || pause.importSource !== undefined || pause.runtime?.turnId !== turnId
    || !pause.runtime.runId || !validateRuntimeEventRecord(pause.runtime)) return false;
  const isExecution = (event: SessionEvent): boolean => {
    const runtime = event.runtime;
    return (event.type === "tool_call" && !event.auditOnly || event.type === "tool_execution")
      && event.importSource === undefined && runtime !== undefined && validateRuntimeEventRecord(runtime)
      && runtime.turnId === turnId && Boolean(runtime.runId) && runtime.runId !== pause.runtime!.runId
      && runtime.eventSeq > pause.runtime!.eventSeq;
  };
  let hasExecution = false;
  for (let index = pausedIndex + 1; index < events.length; index += 1) {
    if (isExecution(events[index]!)) { hasExecution = true; break; }
  }
  if (!hasExecution) return false;
  const ambiguousRuns = new Set<string>();
  const eventIds = new Set<string>();
  const sequences = new Set<number>();
  const duplicateIds = new Set<string>();
  const duplicateSequences = new Set<number>();
  for (const [index, event] of events.entries()) {
    const runtime = event.runtime;
    if (!runtime) continue;
    if (eventIds.has(runtime.eventId)) duplicateIds.add(runtime.eventId);
    if (sequences.has(runtime.eventSeq)) duplicateSequences.add(runtime.eventSeq);
    eventIds.add(runtime.eventId);
    sequences.add(runtime.eventSeq);
    if (runtime.runId && (event.importSource !== undefined || !validateRuntimeEventRecord(runtime)
      || runtime.turnId !== turnId || index < pausedIndex && runtime.runId !== pause.runtime.runId)) {
      ambiguousRuns.add(runtime.runId);
    }
  }
  const unique = (runtime: NonNullable<SessionEvent["runtime"]>): boolean =>
    !duplicateIds.has(runtime.eventId) && !duplicateSequences.has(runtime.eventSeq);
  if (ambiguousRuns.has(pause.runtime.runId) || !unique(pause.runtime)) return false;
  return events.slice(pausedIndex + 1).some(event => {
    return isExecution(event) && !ambiguousRuns.has(event.runtime!.runId!) && unique(event.runtime!);
  });
}

function lastPausedIndex(events: readonly SessionEvent[], turnId?: string): number {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type === "turn_status" && event.stopReason === "paused"
      && (turnId === undefined || event.runtime?.turnId === undefined || event.runtime.turnId === turnId)) return index;
  }
  return -1;
}

function toolOperationTurnIds(events: readonly SessionEvent[]): Map<string, string> {
  const result = new Map<string, string>();
  for (const event of events) {
    const turnId = event.runtime?.turnId;
    if (!turnId) continue;
    if ((event.type === "tool_call" || event.type === "tool_execution") && event.toolCallId) {
      result.set(event.toolCallId, turnId);
      continue;
    }
    if (event.type !== "agent_message" || event.message.role !== "assistant") continue;
    for (const part of event.message.content) {
      if (part.type === "toolCall") result.set(part.id, turnId);
    }
  }
  return result;
}

function unknownToolOperations(replay: RecoveryEvidence): Array<{ tool: string; toolCallId?: string }> {
  const operations = new Map<string, { tool: string; toolCallId?: string }>();
  for (const [index, event] of [...replay.events, ...replay.recoveredToolResults].entries()) {
    if (event.type !== "tool_result" || event.executionStatus !== "unknown") continue;
    const key = event.operationId ?? event.toolCallId ?? `legacy-tool-result-${String(index)}`;
    operations.set(key, {
      tool: event.tool,
      toolCallId: event.toolCallId
    });
  }
  return [...operations.values()];
}

export const pausedTurnMarker = `<turn_paused>
The previous turn was paused before completion. Running processes may still be active in the background. If tools or commands were cancelled, they may have partially executed.
</turn_paused>`;

export function witnessedPausedFollowupMarker(events: readonly SessionEvent[], turn: InterruptedTurn, admitted: boolean): string {
  const witness = events.findIndex(event => sameRuntimeHighWater(event.runtime, turn.runtimeHighWater));
  if (!turn.turnId || witness < 0) throw new Error("Paused followup checkpoint has no exact runtime witness.");
  let boundary = events.length;
  let owner = turn.turnId;
  if (admitted) {
    const admissions = events.flatMap((event, index) => event.type === "user_message" && event.auditOnly
      && event.metadata?.turnTrigger === "resume_interrupted_task" && event.runtime?.turnId === turn.turnId ? [{ event, index }] : []);
    const admission = admissions[0];
    if (turn.retryOrigin || turn.retryWindow || turn.retryCommit || turn.terminal || turn.prompt !== "" || turn.completedSteps !== 0
      || admissions.length !== 1 || !admission || admission.index > witness || admission.event.importSource !== undefined
      || admission.event.content !== "" || !admission.event.runtime?.runId) throw new Error("Invalid native paused-followup admission checkpoint.");
    boundary = admission.index;
    const preceding = events.slice(0, boundary).filter(event => event.type === "turn_status" && event.stopReason === "paused").at(-1);
    if (preceding?.type !== "turn_status" || !preceding.runtime?.turnId) throw new Error("Admitted followup has no preceding native pause.");
    owner = preceding.runtime.turnId;
    if (events.slice(boundary + 1).some(event => event.type !== "message_metadata" && event.type !== "model_request" && event.type !== "error"
      && !isQueuedMessageReceipt(event) && !isPartialReply(event)
      && !(event.type === "turn_status" && event.status === "failed" && event.runtime?.turnId === turn.turnId))) {
      throw new Error("Admitted paused followup already advanced beyond its initial boundary.");
    }
  } else {
    if (!turn.retryOrigin || resolveRetryScope(events, turn.retryOrigin, turn).status !== "active") throw new Error("Paused retry followup was superseded.");
    assertRetryWindow(events, turn.retryOrigin, turn.retryWindow);
    if (!pausedTurnAvailable(turn, { events: [...events] })) throw new Error("Retry is no longer paused.");
  }
  let pausedIndex = -1;
  for (let index = boundary - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type === "turn_status" && event.stopReason === "paused" && event.runtime?.turnId === owner) { pausedIndex = index; break; }
  }
  const terminal = events[pausedIndex];
  if (!admitted && witness > pausedIndex) throw new Error("Paused checkpoint witness is newer than its pause.");
  if (terminal?.type !== "turn_status" || terminal.status !== "cancelled" || terminal.importSource !== undefined
    || !terminal.runtime?.runId) throw new Error("Paused followup has no native paused terminal.");
  if (events.slice(pausedIndex + 1, boundary).some(event => event.type === "user_message" && !isQueuedMessageReceipt(event) || event.type === "agent_message"
    || event.type === "message_version_selected" || event.type === "turn_status" && (event.status === "completed"
      || event.status === "cancelled" && event.stopReason !== "paused"))) throw new Error("Paused followup has newer task or version intent.");
  let markerIndex = -1;
  for (let index = pausedIndex - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type === "turn_interrupted" && event.reason === "paused" && event.runtime?.turnId === owner
      && event.runtime.runId === terminal.runtime.runId) { markerIndex = index; break; }
  }
  const marker = events[markerIndex];
  if (marker?.type !== "turn_interrupted" || marker.importSource !== undefined || marker.content !== pausedTurnMarker) {
    throw new Error("Paused followup has no exact native control marker.");
  }
  if (events.slice(markerIndex + 1, pausedIndex).some(event => event.type !== "message_metadata"
    && event.type !== "model_request" && event.type !== "error" && !isQueuedMessageReceipt(event))) throw new Error("Pause marker chronology contains later execution.");
  return marker.content;
}
