import { randomUUID } from "node:crypto";
import { createSessionFile, sessionIdFromFile } from "./store.js";
import { createSessionId } from "./recorder.js";
import { readStoredSessionEvents } from "./events.js";
import type { SessionEvent } from "./recorder.js";
import { registerSessionBranch } from "./catalog.js";

export interface ForkSessionOptions {
  upToEvent?: number;
}

export interface ForkedSession {
  sessionId: string;
  filePath: string;
  sourceSessionId: string;
  events: number;
}

export function rebaseForkedSessionEvents(events: readonly SessionEvent[]): SessionEvent[] {
  const runIds = new Map<string, string>();
  const turnIds = new Map<string, string>();
  let eventSeq = 0;
  const remap = (ids: Map<string, string>, value: string | undefined): string | undefined => {
    if (value === undefined) return undefined;
    const existing = ids.get(value);
    if (existing !== undefined) return existing;
    const replacement = randomUUID();
    ids.set(value, replacement);
    return replacement;
  };

  return events.map((event) => {
    const runtime = event.runtime;
    if (runtime === undefined) return event;
    eventSeq += 1;
    return {
      ...event,
      runtime: {
        eventId: randomUUID(),
        eventSeq,
        runId: remap(runIds, runtime.runId),
        turnId: remap(turnIds, runtime.turnId)
      }
    };
  });
}

export async function forkSession(
  persistenceRoot: string,
  sourceSession: string | undefined,
  options: ForkSessionOptions = {}
): Promise<ForkedSession> {
  const { events, filePath: sourcePath } = await readStoredSessionEvents(persistenceRoot, sourceSession);
  if (!events.length) throw new Error("Cannot fork an empty session.");

  const requested = options.upToEvent ?? events.length;
  if (!Number.isSafeInteger(requested) || requested < 1) {
    throw new RangeError("upToEvent must be a positive integer.");
  }
  const cut = safeCutPoint(events, Math.min(requested, events.length));
  if (cut === 0) throw new Error("No safe fork point exists before the requested event.");

  const kept = rebaseForkedSessionEvents(events.slice(0, cut));
  const bytes = Buffer.from(`${kept.map((event) => JSON.stringify(event)).join("\n")}\n`, "utf8");
  const sessionId = createSessionId();
  const filePath = await createSessionFile(persistenceRoot, sessionId, bytes, {
    beforeWrite: async () => {
      await registerSessionBranch(persistenceRoot, {
        sessionId,
        parentSessionId: sessionIdFromFile(sourcePath),
        branchPoint: { kind: "event", index: kept.length }
      });
    }
  });
  return { sessionId, filePath, sourceSessionId: sessionIdFromFile(sourcePath), events: kept.length };
}

function safeCutPoint(events: readonly SessionEvent[], requested: number): number {
  const open = new Set<string>();
  let safe = 0;
  for (let index = 0; index < requested; index += 1) {
    const event = events[index]!;
    if (event.type === "tool_call") {
      open.add(event.toolCallId ?? `sequence-${String(event.sequence ?? index)}`);
    } else if (event.type === "tool_result") {
      open.delete(event.toolCallId ?? `sequence-${String(event.sequence ?? index)}`);
    }
    if (open.size === 0) safe = index + 1;
  }
  return safe;
}
