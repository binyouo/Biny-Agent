import type { AgentMessage } from "../agent/core/types.js";
import type { SessionEvent } from "./recorder.js";

export interface SessionMessageNode {
  id: string;
  parentId?: string;
  slotId?: string;
  eventIndex: number;
  message: AgentMessage;
}

export interface SessionMessageReference {
  id?: string;
  index: number;
  parentId?: string;
  slotId?: string;
}

export function sessionMessageMetadata(events: readonly SessionEvent[], messageId: string): Record<string, unknown> {
  let exists = false;
  let metadata: Record<string, unknown> = {};
  for (const event of events) {
    if ((event.type === "user_message" || event.type === "agent_message" || event.type === "assistant_message")
      && !("auditOnly" in event && event.auditOnly) && event.messageId === messageId && !exists) {
      exists = true;
      metadata = { ...event.metadata };
    }
    if (!exists || event.type !== "message_metadata" || event.messageId !== messageId) continue;
    metadata = mergeMessageMetadata(metadata, event.metadata);
  }
  return metadata;
}

export function sessionMessageMetadataForIds(
  events: readonly SessionEvent[],
  messageIds: ReadonlySet<string>
): ReadonlyMap<string, Record<string, unknown>> {
  const metadataById = new Map<string, Record<string, unknown>>();
  if (!messageIds.size) return metadataById;
  for (const event of events) {
    if (event.type === "message_metadata") {
      const previous = metadataById.get(event.messageId);
      if (previous !== undefined) metadataById.set(event.messageId, mergeMessageMetadata(previous, event.metadata));
    } else if ((event.type === "user_message" || event.type === "agent_message" || event.type === "assistant_message")
      && !("auditOnly" in event && event.auditOnly) && event.messageId !== undefined
      && messageIds.has(event.messageId) && !metadataById.has(event.messageId)) {
      metadataById.set(event.messageId, { ...event.metadata });
    }
  }
  return metadataById;
}

function mergeMessageMetadata(previous: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const previousUsage = previous.usage;
  const metadata = { ...previous, ...patch };
  if (previousUsage || patch.usage) {
    metadata.usage = { ...Object(previousUsage || {}), ...Object(patch.usage || {}) };
  }
  return metadata;
}

export function sessionMessageTree(events: readonly SessionEvent[]): SessionMessageNode[] {
  return events.flatMap((event, eventIndex): SessionMessageNode[] => {
    if (event.type === "user_message" && !event.auditOnly) {
      if (!event.messageId) return [];
      return [{
        id: event.messageId,
        parentId: event.parentMessageId,
        slotId: event.slotId ?? event.messageId,
        eventIndex,
        message: { role: "user", content: event.content }
      }];
    }
    if (event.type === "agent_message") {
      if (!event.messageId) return [];
      return [{
        id: event.messageId,
        parentId: event.parentMessageId,
        slotId: event.slotId ?? event.messageId,
        eventIndex,
        message: event.message
      }];
    }
    return [];
  });
}

export function activeSessionMessageIds(
  events: readonly SessionEvent[],
  nodes: readonly SessionMessageNode[] = sessionMessageTree(events)
): ReadonlySet<string> {
  if (!nodes.length) return new Set<string>();
  const selectedSlots = new Map<string, string>();
  for (const event of events) {
    if (event.type === "message_version_selected") {
      selectedSlots.delete(event.slotId);
      selectedSlots.set(event.slotId, event.messageId);
    }
  }
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const pathFor = (leaf: SessionMessageNode): Set<string> => {
    const path = new Set<string>();
    let current: SessionMessageNode | undefined = leaf;
    while (current && !path.has(current.id)) {
      path.add(current.id);
      current = current.parentId === undefined ? undefined : byId.get(current.parentId);
    }
    return path;
  };
  if (!selectedSlots.size) return pathFor(nodes[nodes.length - 1]!);
  const selected = [...selectedSlots].every(([slotId, id]) => (byId.get(id)?.slotId ?? id) === slotId)
    ? compatibleSessionSelections(nodes, byId, [...selectedSlots.values()])
    : new Set(selectedSlots.values());
  const counts = new Map<string, number>();
  for (const node of nodes) {
    if (counts.has(node.id)) continue;
    const trail: SessionMessageNode[] = [];
    const positions = new Map<string, number>();
    let current: SessionMessageNode | undefined = node;
    while (current && !counts.has(current.id) && !positions.has(current.id)) {
      positions.set(current.id, trail.length);
      trail.push(current);
      current = current.parentId === undefined ? undefined : byId.get(current.parentId);
    }
    let count = current ? counts.get(current.id) ?? 0 : 0;
    const cycleStart = current ? positions.get(current.id) : undefined;
    if (cycleStart !== undefined) {
      const cycle = trail.splice(cycleStart);
      count = cycle.reduce((sum, item) => sum + Number(selected.has(item.id)), 0);
      for (const item of cycle) counts.set(item.id, count);
    }
    for (let index = trail.length - 1; index >= 0; index -= 1) {
      const item = trail[index]!;
      count += Number(selected.has(item.id));
      counts.set(item.id, count);
    }
  }
  const leaf = [...nodes].reverse().find((node) => counts.get(node.id) === selected.size) ?? nodes.at(-1);
  if (!leaf) return new Set<string>();
  return pathFor(leaf);
}

function compatibleSessionSelections(
  nodes: readonly SessionMessageNode[],
  byId: ReadonlyMap<string, SessionMessageNode>,
  choices: readonly string[]
): ReadonlySet<string> {
  const all = new Set(choices);
  if (byId.size !== nodes.length || choices.some((id) => !byId.has(id))) return all;
  const children = new Map<string, string[]>();
  const roots: string[] = [];
  for (const node of nodes) {
    if (node.parentId === undefined || !byId.has(node.parentId)) roots.push(node.id);
    else {
      const siblings = children.get(node.parentId) ?? [];
      siblings.push(node.id);
      children.set(node.parentId, siblings);
    }
  }
  const starts = new Map<string, number>();
  const ends = new Map<string, number>();
  const stack = roots.map((id) => ({ id, leaving: false }));
  let order = 0;
  while (stack.length) {
    const { id, leaving } = stack.pop()!;
    if (leaving) ends.set(id, order);
    else {
      starts.set(id, order++);
      stack.push({ id, leaving: true });
      for (const child of children.get(id) ?? []) stack.push({ id: child, leaving: false });
    }
  }
  if (starts.size !== byId.size) return all;
  const ancestorOf = (ancestor: string, descendant: string): boolean =>
    starts.get(ancestor)! <= starts.get(descendant)! && starts.get(descendant)! < ends.get(ancestor)!;
  const selected = new Set<string>();
  let deepest: string | undefined;
  for (let index = choices.length - 1; index >= 0; index -= 1) {
    const id = choices[index]!;
    if (deepest === undefined || ancestorOf(deepest, id)) {
      selected.add(id);
      deepest = id;
    } else if (ancestorOf(id, deepest)) selected.add(id);
  }
  return selected;
}

export function activeSessionEventsForPath(events: readonly SessionEvent[]): SessionEvent[] {
  const recordedEvents = [...events];
  const nodes = sessionMessageTree(recordedEvents);
  const messageTreeIds = new Set(nodes.map((node) => node.id));
  const activeIds = activeSessionMessageIds(recordedEvents, nodes);
  if (!activeIds.size) return recordedEvents;
  const activeRuns = new Set(
    nodes
      .filter((node) => activeIds.has(node.id))
      .map((node) => recordedEvents[node.eventIndex]?.runtime?.runId)
      .filter((runId): runId is string => runId !== undefined)
  );
  return recordedEvents.filter((event) => {
    if (event.type === "message_version_selected") return true;
    if (event.type === "user_message" || event.type === "agent_message") {
      return event.messageId === undefined || activeIds.has(event.messageId);
    }
    if ((event.type === "assistant_message" || event.type === "message_metadata") && event.messageId !== undefined) {
      return !messageTreeIds.has(event.messageId) || activeIds.has(event.messageId);
    }
    if (event.runtime?.runId !== undefined && activeRuns.size > 0) {
      return activeRuns.has(event.runtime.runId);
    }
    return true;
  });
}
