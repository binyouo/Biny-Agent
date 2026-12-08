import { randomUUID } from "node:crypto";

export interface RuntimeEventIdentity {
  eventId: string;
  eventSeq: number;
  runId?: string;
  turnId?: string;
}

export interface RuntimeEventContext {
  runId: string;
  turnId: string;
}

export type RuntimeEventRecord = { runtime?: RuntimeEventIdentity };

export interface RuntimeHighWater {
  eventId: string;
  eventSeq: number;
  runId?: string;
  turnId?: string;
}

export interface RuntimeEventSinkInput {
  sessionId: string;
  runtime: RuntimeEventIdentity;
  event: unknown;
  createdAt: string;
}

export interface RuntimeEventSink {
  appendSessionEvent(input: RuntimeEventSinkInput): void;
  /** 可选批量投影入口：单次事务落库多个已 fsync 事件，提升多事件 flush 吞吐。 */
  appendSessionEvents?(inputs: readonly RuntimeEventSinkInput[]): void;
}

export function createRuntimeEventIdentity(
  eventSeq: number,
  context?: RuntimeEventContext,
  eventId = randomUUID()
): RuntimeEventIdentity {
  assertRuntimeEventSequence(eventSeq);
  assertRuntimeEventId(eventId);
  return {
    eventId,
    eventSeq,
    ...(context ? { runId: context.runId, turnId: context.turnId } : {})
  };
}

export function validateRuntimeEventRecord(value: unknown): value is RuntimeEventIdentity | undefined {
  if (value === undefined) return true;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  if (typeof candidate.eventId !== "string" || !candidate.eventId) return false;
  if (!Number.isSafeInteger(candidate.eventSeq) || (candidate.eventSeq as number) < 1) return false;
  if (candidate.runId !== undefined && (typeof candidate.runId !== "string" || !candidate.runId)) return false;
  if (candidate.turnId !== undefined && (typeof candidate.turnId !== "string" || !candidate.turnId)) return false;
  return true;
}

export function sameRuntimeHighWater(left: RuntimeHighWater | undefined, right: RuntimeHighWater | undefined): boolean {
  const valid = (value: RuntimeHighWater | undefined): value is RuntimeHighWater => value !== undefined
    && validateRuntimeEventRecord(value)
    && Object.hasOwn(value, "eventId") && Object.hasOwn(value, "eventSeq")
    && Reflect.ownKeys(value).every(key => key === "eventId" || key === "eventSeq" || key === "runId" || key === "turnId");
  return valid(left) && valid(right)
    && Object.getPrototypeOf(left) === Object.getPrototypeOf(right)
    && left.eventId === right.eventId && left.eventSeq === right.eventSeq
    && left.runId === right.runId && left.turnId === right.turnId;
}

export function assertRuntimeEventSequence(value: number): void {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError("Runtime event sequence must be a positive safe integer.");
  }
}

function assertRuntimeEventId(value: string): void {
  if (!value) throw new Error("Runtime event id cannot be empty.");
}

export function validateRuntimeEventStream(
  events: readonly RuntimeEventRecord[],
  expected?: { runId?: string; turnId?: string; upToEventSeq?: number }
): RuntimeHighWater | undefined {
  const eventIds = new Set<string>();
  let previousSequence = 0;
  let highWater: RuntimeHighWater | undefined;
  for (const event of events) {
    const runtime = event.runtime;
    if (!runtime) continue;
    if (!validateRuntimeEventRecord(runtime)) throw new Error("Invalid runtime event metadata.");
    if (eventIds.has(runtime.eventId)) throw new Error(`Duplicate runtime event id: ${runtime.eventId}`);
    if (runtime.eventSeq <= previousSequence) {
      throw new Error(`Runtime event sequence is not increasing at ${String(runtime.eventSeq)}.`);
    }
    if (highWater && runtime.eventSeq !== previousSequence + 1) {
      throw new Error(`Runtime event sequence is not continuous at ${String(runtime.eventSeq)}.`);
    }
    if (expected?.runId !== undefined && runtime.runId === expected.runId && expected.turnId !== undefined && runtime.turnId !== expected.turnId) {
      throw new Error(`Runtime event ${runtime.eventId} belongs to another turn.`);
    }
    if (expected?.upToEventSeq !== undefined && runtime.eventSeq > expected.upToEventSeq) break;
    eventIds.add(runtime.eventId);
    previousSequence = runtime.eventSeq;
    highWater = { ...runtime };
  }
  return highWater;
}

export function runtimeEventsForRun<T extends RuntimeEventRecord>(
  events: readonly T[],
  runId: string
): T[] {
  return events.filter((event) => event.runtime?.runId === runId);
}
