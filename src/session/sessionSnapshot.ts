import { promises as fs } from "node:fs";
import path from "node:path";
import type { AgentMessage } from "../agent/core/types.js";
import type { SessionReplay, SessionMessageReference, SessionDiscardedToolCall, SessionMessageNode } from "./replay.js";
import type { SessionEvent, SessionContextState, SessionContextCheckpoint, SessionUsage } from "./recorder.js";
import type { ModelRequestMetrics } from "../agent/core/types.js";
import type { RuntimeHighWater } from "./runtimeEvent.js";

const replayVersion = 5;

export interface SessionSnapshotData {
  replayVersion: number;
  fingerprint: { size: number; mtimeMs: number };
  createdAt: string;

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

  maxToolCallSequence: number;
}

function snapshotFilePath(jsonlPath: string): string {
  const dir = path.dirname(jsonlPath);
  const base = path.basename(jsonlPath, ".jsonl");
  return path.join(dir, `${base}.snap.json`);
}

export async function tryReadSessionSnapshot(
  jsonlPath: string,
  fingerprint: { size: number; mtimeMs: number }
): Promise<SessionSnapshotData | undefined> {
  const snapPath = snapshotFilePath(jsonlPath);
  try {
    const raw = await fs.readFile(snapPath, "utf-8");
    const snapshot: SessionSnapshotData = JSON.parse(raw);

    if (snapshot.replayVersion !== replayVersion) return undefined;

    if (
      snapshot.fingerprint.size !== fingerprint.size ||
      snapshot.fingerprint.mtimeMs !== fingerprint.mtimeMs
    ) {
      return undefined;
    }

    return snapshot;
  } catch {
    return undefined;
  }
}

export async function writeSessionSnapshot(
  jsonlPath: string,
  fingerprint: { size: number; mtimeMs: number },
  replay: SessionReplay
): Promise<void> {
  if (replay.retrySourceEvents !== undefined) return;
  try {
    const snapPath = snapshotFilePath(jsonlPath);
    const data: SessionSnapshotData = {
      replayVersion,
      fingerprint: { size: fingerprint.size, mtimeMs: fingerprint.mtimeMs },
      createdAt: new Date().toISOString(),
      messages: replay.messages,
      messageReferences: replay.messageReferences,
      contextStartMessageIndex: replay.contextStartMessageIndex,
      contextStartUserMessageIndex: replay.contextStartUserMessageIndex,
      totalMessageCount: replay.totalMessageCount,
      contextState: replay.contextState,
      contextCheckpoint: replay.contextCheckpoint,
      usage: replay.usage,
      modelRequests: replay.modelRequests,
      recoveredToolResults: replay.recoveredToolResults,
      discardedToolCalls: replay.discardedToolCalls,
      messageTree: replay.messageTree,
      runtimeHighWater: replay.runtimeHighWater,
      maxToolCallSequence: maxToolCallSequence(replay.events),
    };
    await fs.writeFile(snapPath, JSON.stringify(data), "utf-8");
  } catch {}
}

export function snapshotToReplay(snapshot: SessionSnapshotData): SessionReplay {
  return {
    events: [],
    messages: snapshot.messages,
    messageReferences: snapshot.messageReferences,
    contextStartMessageIndex: snapshot.contextStartMessageIndex,
    contextStartUserMessageIndex: snapshot.contextStartUserMessageIndex,
    totalMessageCount: snapshot.totalMessageCount,
    contextState: snapshot.contextState,
    contextCheckpoint: snapshot.contextCheckpoint,
    usage: snapshot.usage,
    modelRequests: snapshot.modelRequests,
    recoveredToolResults: snapshot.recoveredToolResults,
    discardedToolCalls: snapshot.discardedToolCalls,
    messageTree: snapshot.messageTree,
    runtimeHighWater: snapshot.runtimeHighWater,
  };
}

function maxToolCallSequence(events: SessionReplay["events"]): number {
  return events.reduce((maximum, event) => {
    if ((event.type !== "tool_call" && event.type !== "tool_result") || typeof event.sequence !== "number") return maximum;
    return Math.max(maximum, event.sequence);
  }, 0);
}
