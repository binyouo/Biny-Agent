import { parseSessionEvents, type SessionEvent, type SessionLinePosition } from "../../src/session/events.js";
import type { LocatedSessionMessage } from "../../src/session/locatedMessages.js";
import { expectedSummaryRefusal } from "./sessionSummaryRefusal.js";

/**
 * session.messages 里 Go 那一半的参考实现：输入文件的字节和页的范围，输出每条消息的来源行，或者拒绝码。
 * 规则见 fixtures/go-contract/session-messages/README.txt。只从事件里取 README 列出的那些字段，不产生任何文字，也不调用回放的代码。
 */
export const maxMessagesNesting = 1_000;
export const maxMessagesEvents = 50_000;
export const maxPageSources = 50_000;

export interface MessagesPage { offset: number; limit: number; fromEnd: boolean }
export interface LocatedPage { total: number; offset: number; messages: LocatedSessionMessage[] }
/** 走到了哪些分支，只供统计覆盖。 */
export type Trace = (branch: string) => void;

type Of<Type extends SessionEvent["type"]> = Extract<SessionEvent, { type: Type }>;
interface Row<Event extends SessionEvent = SessionEvent> { event: Event; source: SessionLinePosition }
const is = <Type extends SessionEvent["type"]>(row: Row, type: Type): row is Row<Of<Type>> => row.event.type === type;
const audit = ({ event }: Row) => "auditOnly" in event && event.auditOnly === true;

export function locateSessionMessages(bytes: Buffer, page: MessagesPage, trace: Trace = () => undefined): { goError: string } | { located: LocatedPage } {
  const refusal = expectedSummaryRefusal(bytes, maxMessagesNesting);
  if (refusal) return { goError: refusal };
  const rows = readRows(bytes);
  const ledger = rows.length > maxMessagesEvents || !runtimeIsContinuous(rows) || !toolsArePaired(rows) ? undefined : readLedger(rows);
  if (!ledger) return { goError: "unsupported_invalid_history" };
  if (ledger.open) return { goError: "unsupported_open_tool_call" };
  const ordered = orderRecovered(rows, trace);
  const messages = project(activeRows(ordered, trace), ordered, ledger.discarded, trace);
  const offset = page.fromEnd ? Math.max(0, messages.length - page.limit) : page.offset;
  const slice = messages.slice(offset, offset + page.limit);
  if (slice.reduce((sum, { sources }) => sum + sources.length, 0) > maxPageSources) return { goError: "unsupported_page_size" };
  return { located: { total: messages.length, offset, messages: slice } };
}

function readRows(bytes: Buffer): Row[] {
  const rows: Row[] = [];
  for (let offset = 0, line = 1; offset < bytes.length; line += 1) {
    const end = bytes.indexOf(0x0a, offset);
    const [event] = parseSessionEvents(bytes.toString("utf8", offset, end + 1));
    if (event) rows.push({ event, source: { line, offset, length: end - offset } });
    offset = end + 1;
  }
  return rows;
}

/** README 第五节第 2 条。 */
function runtimeIsContinuous(rows: readonly Row[]): boolean {
  const ids = new Set<string>();
  let previous: number | undefined;
  for (const { event: { runtime } } of rows) {
    if (!runtime) continue;
    if (ids.has(runtime.eventId) || previous !== undefined && runtime.eventSeq !== previous + 1) return false;
    ids.add(runtime.eventId);
    previous = runtime.eventSeq;
  }
  return true;
}

/** README 第五节第 3、4 条。 */
function toolsArePaired(rows: readonly Row[]): boolean {
  if (rows.some(row => (is(row, "tool_call") || is(row, "tool_result")) && !audit(row) && !row.event.toolCallId)) return false;
  const calls = new Map<string, { tool: string; numbered: boolean; turnId?: string; operationId?: string }>();
  for (const row of rows) if (is(row, "tool_call") && !row.event.runtime && row.event.toolCallId && !calls.has(row.event.toolCallId)) calls.set(row.event.toolCallId, { tool: row.event.tool, numbered: false });
  const results = new Set<string>();
  for (const row of rows) {
    const { runtime } = row.event;
    if (!runtime) continue;
    if (is(row, "tool_call") && row.event.toolCallId) {
      if (calls.get(row.event.toolCallId)?.numbered) return false;
      calls.set(row.event.toolCallId, { tool: row.event.tool, numbered: true, turnId: runtime.turnId });
    } else if (is(row, "tool_execution")) {
      const call = calls.get(row.event.toolCallId);
      if (!call || call.tool !== row.event.tool || call.turnId !== undefined && call.turnId !== runtime.turnId) return false;
      if (call.operationId !== undefined && call.operationId !== row.event.operationId) return false;
      call.operationId = row.event.operationId;
    } else if (is(row, "tool_result") && row.event.toolCallId) {
      const { toolCallId, operationId, tool } = row.event;
      const call = calls.get(toolCallId);
      if (!call || call.tool !== tool || results.has(toolCallId)) return false;
      if (operationId !== undefined && call.operationId !== undefined && operationId !== call.operationId) return false;
      call.operationId = operationId ?? call.operationId;
      results.add(toolCallId);
    }
  }
  return true;
}

/** README 第五节第 5 条：每次调用的结局。undefined 是历史不合法。 */
function readLedger(rows: readonly Row[]): { open: boolean; discarded: ReadonlySet<string> } | undefined {
  const entries = new Map<string, { done: boolean; discarded: boolean; changed: boolean; seen: boolean; operationId?: string }>();
  const open = (id: string) => {
    const entry = entries.get(id) ?? { done: false, discarded: false, changed: false, seen: false };
    entries.set(id, entry);
    return entry;
  };
  for (const row of rows) {
    if (is(row, "agent_message")) {
      const { message } = row.event;
      if (message.role === "assistant") {
        for (const part of message.content) if (part.type === "toolCall") {
          if (!part.id) return undefined;
          open(part.id);
        }
      } else {
        const entry = entries.get(message.toolCallId);
        if (entry) entry.done = true;
      }
    } else if (is(row, "tool_call")) {
      if (!audit(row)) open(row.event.toolCallId!);
    } else if (is(row, "tool_execution")) {
      const { toolCallId, change, state, operationId } = row.event;
      if (!toolCallId || change && !entries.has(toolCallId)) return undefined;
      const entry = open(toolCallId);
      // 结果先把调用标成丢弃时，TypeScript 拿按会话算出的编号来比，Go 不算它，一律拒绝。
      if (entry.seen && entry.operationId !== operationId) return undefined;
      if (change && (state !== "side_effect_committed" || entry.changed)) return undefined;
      entry.changed ||= change !== undefined;
      entry.operationId = operationId;
      entry.seen = true;
    } else if (is(row, "tool_result")) {
      const { toolCallId, executionStatus, result } = row.event;
      const entry = toolCallId ? entries.get(toolCallId) : undefined;
      if (!entry) continue;
      entry.done = true;
      if (executionStatus === "cancelled" && typeof result === "object" && result !== null && (result as { status?: unknown }).status === "skipped") entry.discarded = entry.seen = true;
    }
  }
  return { open: [...entries.values()].some(({ done }) => !done), discarded: new Set([...entries].filter(([, { discarded }]) => discarded).map(([id]) => id)) };
}

/** README 第六节第 1 步。auditOnly 的已恢复结果不影响任何一步，直接去掉。 */
function orderRecovered(rows: readonly Row[], trace: Trace): Row[] {
  const recovered = rows.filter((row): row is Row<Of<"tool_result">> => is(row, "tool_result") && row.event.recovered === true);
  if (!recovered.length) return [...rows];
  const base = rows.filter(row => !(is(row, "tool_result") && row.event.recovered));
  const missing = new Set(recovered.filter(row => !audit(row)).map(row => row.event.toolCallId!));
  const boundaries = new Map<string, number>();
  let next = base.length;
  for (let index = base.length - 1; index >= 0; index -= 1) {
    const row = base[index]!;
    if (is(row, "tool_call")) {
      if (row.event.toolCallId !== undefined && missing.delete(row.event.toolCallId)) boundaries.set(row.event.toolCallId, next);
    } else if (is(row, "agent_message")) {
      if (row.event.message.role !== "assistant") continue;
      for (const part of row.event.message.content) if (part.type === "toolCall" && missing.delete(part.id)) boundaries.set(part.id, next);
      next = index;
    } else if ((is(row, "user_message") || is(row, "assistant_message")) && !audit(row)) next = index;
  }
  const before = new Map<number, Row[]>();
  for (const row of recovered) {
    if (audit(row)) continue;
    const at = boundaries.get(row.event.toolCallId!) ?? base.length;
    before.set(at, [...before.get(at) ?? [], row]);
  }
  const ordered: Row[] = [];
  for (let index = 0; index <= base.length; index += 1) ordered.push(...before.get(index) ?? [], ...base.slice(index, index + 1));
  trace("recovered result");
  if (ordered.filter(row => !audit(row)).some((row, index, list) => index > 0 && list[index - 1]!.source.line > row.source.line)) trace("recovered result moved");
  return ordered;
}

interface Node { id: string; parent?: string; slot: string; row: Row }

/** README 第六节第 2、3 步。 */
function activeRows(rows: readonly Row[], trace: Trace): Row[] {
  const nodes: Node[] = [];
  for (const row of rows) {
    if (!is(row, "agent_message") && !(is(row, "user_message") && !audit(row))) continue;
    const { messageId: id, parentMessageId: parent, slotId } = row.event;
    if (id) nodes.push({ id, parent, slot: slotId ?? id, row });
  }
  if (!nodes.length) { trace("no message tree"); return [...rows]; }
  const active = activeIds(rows, nodes, trace);
  const all = new Set(nodes.map(node => node.id));
  const runs = new Set(nodes.filter(node => active.has(node.id)).map(node => node.row.event.runtime?.runId).filter(run => run !== undefined));
  const kept = rows.filter(row => {
    const { event } = row;
    if (is(row, "message_version_selected")) return true;
    if (is(row, "user_message") || is(row, "agent_message")) return row.event.messageId === undefined || active.has(row.event.messageId);
    if ((is(row, "assistant_message") || is(row, "message_metadata")) && row.event.messageId !== undefined) return !all.has(row.event.messageId) || active.has(row.event.messageId);
    return event.runtime?.runId === undefined || runs.size === 0 || runs.has(event.runtime.runId);
  });
  if (kept.length < rows.length) trace("inactive branch");
  return kept;
}

function activeIds(rows: readonly Row[], nodes: readonly Node[], trace: Trace): ReadonlySet<string> {
  const choices = new Map<string, string>();
  for (const row of rows) if (is(row, "message_version_selected")) {
    // 重新选择的槽排到最后。
    choices.delete(row.event.slotId);
    choices.set(row.event.slotId, row.event.messageId);
  }
  const byId = new Map(nodes.map(node => [node.id, node]));
  if (byId.size < nodes.length) trace("duplicate message id");
  const parentOf = (node: Node) => node.parent === undefined ? undefined : byId.get(node.parent);
  if (nodes.some(node => node.parent !== undefined && !parentOf(node))) trace("missing parent");
  const pathFrom = (leaf: Node) => {
    const path = new Set<string>();
    let node: Node | undefined = leaf;
    for (; node && !path.has(node.id); node = parentOf(node)) path.add(node.id);
    if (node) trace("cycle");
    return path;
  };
  if (!choices.size) return pathFrom(nodes.at(-1)!);
  trace("version selected");
  const matching = [...choices].every(([slot, id]) => (byId.get(id)?.slot ?? id) === slot);
  const wanted = matching ? compatible(nodes, byId, [...choices.values()]) : new Set(choices.values());
  if (wanted.size < new Set(choices.values()).size) trace("conflicting selections");
  // 每个节点往上走到头（或走完一圈）能遇到几个选中的编号。有环时，环上的每个节点看到整个环。
  const counted = new Map<string, number>();
  const count = (start: Node): number => {
    const trail: Node[] = [];
    const at = new Map<string, number>();
    let node: Node | undefined = start;
    for (; node && !counted.has(node.id) && !at.has(node.id); node = parentOf(node)) { at.set(node.id, trail.length); trail.push(node); }
    let sum = node ? counted.get(node.id) ?? 0 : 0;
    const loop = node ? at.get(node.id) : undefined;
    if (loop !== undefined) {
      const ring = trail.splice(loop);
      sum = ring.filter(item => wanted.has(item.id)).length;
      for (const item of ring) counted.set(item.id, sum);
    }
    for (const item of trail.reverse()) counted.set(item.id, sum += Number(wanted.has(item.id)));
    return counted.get(start.id)!;
  };
  for (const node of nodes) count(node);
  const leaf = nodes.findLast(node => counted.get(node.id) === wanted.size);
  if (!leaf) trace("no leaf with every selection");
  return pathFrom(leaf ?? nodes.at(-1)!);
}

/** 从最后的选择往前，只留下与已经留下的在同一条祖先链上的。编号重复、有环或者选了不存在的编号时全部留下。 */
function compatible(nodes: readonly Node[], byId: ReadonlyMap<string, Node>, choices: readonly string[]): ReadonlySet<string> {
  if (byId.size !== nodes.length || choices.some(id => !byId.has(id))) return new Set(choices);
  const ancestors = (id: string): Set<string> | undefined => {
    const path = new Set<string>();
    for (let node = byId.get(id); node; node = node.parent === undefined ? undefined : byId.get(node.parent)) {
      if (path.has(node.id)) return undefined;
      path.add(node.id);
    }
    return path;
  };
  if (nodes.some(node => !ancestors(node.id))) return new Set(choices);
  const kept = new Set<string>();
  let deepest: string | undefined;
  for (const id of [...choices].reverse()) {
    if (deepest === undefined || ancestors(id)!.has(deepest)) { kept.add(id); deepest = id; }
    else if (ancestors(deepest)!.has(id)) kept.add(id);
  }
  return kept;
}

/** README 第六节第 4 步：最后一条带调用的 canonical 助手消息之后、没有被它覆盖的调用。rows 是排好序的全部事件。 */
function tailCalls(active: readonly Row[], rows: readonly Row[]): ReadonlySet<Row> {
  const projected = new Set(active);
  const tail = new Set<Row>();
  let frontier: Row<Of<"agent_message">> | undefined;
  let pending: Row[] = [];
  const finish = () => {
    if (frontier && projected.has(frontier) && frontier.event.message.role === "assistant" && frontier.event.message.content.some(part => part.type === "toolCall")) for (const row of pending) if (projected.has(row)) tail.add(row);
  };
  for (const row of rows) {
    if (is(row, "user_message") && !audit(row) || is(row, "turn_interrupted")) {
      finish();
      frontier = undefined;
      pending = [];
    } else if (is(row, "agent_message") && row.event.message.role === "assistant") {
      frontier = row;
      pending = [];
    } else if (frontier && is(row, "tool_call") && !audit(row) && row.event.importSource === undefined) pending.push(row);
  }
  finish();
  return tail;
}

/** 要投影的一项。completed 是由 tool_result 补出的 canonical 结果消息。 */
type Item = { row: Row; completed: false } | { row: Row<Of<"tool_result">>; completed: true };

/** README 第六节第 5 步。 */
function completeSteps(active: readonly Row[], trace: Trace): Item[] {
  const done = new Set<string>();
  const results = new Map<string, Row<Of<"tool_result">>>();
  for (const row of active) {
    if (is(row, "agent_message") && row.event.message.role === "toolResult") done.add(row.event.message.toolCallId);
    if (is(row, "tool_result") && !audit(row)) results.set(row.event.toolCallId!, row);
  }
  const items: Item[] = [];
  for (const row of active) {
    items.push({ row, completed: false });
    if (!is(row, "agent_message") || row.event.message.role !== "assistant") continue;
    for (const part of row.event.message.content) {
      if (part.type !== "toolCall" || done.has(part.id)) continue;
      const result = results.get(part.id);
      if (!result || result.event.tool !== part.name) continue;
      done.add(part.id);
      items.push({ row: result, completed: true });
      trace("completed step result");
    }
  }
  return items;
}

/** README 第六节第 6 步。 */
function project(active: readonly Row[], rows: readonly Row[], discarded: ReadonlySet<string>, trace: Trace): LocatedSessionMessage[] {
  const tail = tailCalls(active, rows);
  const items = completeSteps(active, trace);
  const callIds = new Set<string>();
  const resultIds = new Set<string>();
  for (const { row, completed } of items) {
    if (completed) resultIds.add(row.event.toolCallId!);
    else if (is(row, "agent_message")) {
      const { message } = row.event;
      if (message.role === "toolResult") resultIds.add(message.toolCallId);
      else for (const part of message.content) if (part.type === "toolCall") callIds.add(part.id);
    }
  }
  const messages: LocatedSessionMessage[] = [];
  let calls: Row[] = [];
  let flushed = false;
  let canonical = false;
  const waiting = new Set<string>();
  const tailIds = new Set<string>();
  const append = (kind: LocatedSessionMessage["kind"], sources: Row[], omitted: number[] = []) => { messages.push({ kind, sources: sources.map(({ source }) => source), omitted }); };
  const flush = () => {
    if (!calls.length || flushed) return;
    append("toolCalls", calls);
    if (calls.length > 1) trace("several calls in one message");
    flushed = true;
  };
  const reset = () => { calls = []; waiting.clear(); flushed = false; };
  for (const { row, completed } of items) {
    if (completed) {
      flush();
      reset();
      append("toolResult", [row]);
      if (discarded.has(row.event.toolCallId!)) trace("completed result of a discarded call");
      canonical = true;
      continue;
    }
    if (audit(row)) { trace("audit only"); continue; }
    if (is(row, "user_message") || is(row, "turn_interrupted")) {
      flush();
      reset();
      append(is(row, "user_message") ? "user" : "interrupted", [row]);
      canonical = false;
      tailIds.clear();
    } else if (is(row, "agent_message")) {
      flush();
      reset();
      const { message } = row.event;
      const omitted = message.role === "assistant" ? message.content.flatMap((part, index) => part.type === "toolCall" && discarded.has(part.id) ? [index] : []) : [];
      if (omitted.length) trace("omitted part");
      if (message.role === "toolResult" || message.content.length > omitted.length) append("agent", [row], omitted);
      else trace("empty canonical message");
      canonical = true;
    } else if (is(row, "assistant_message")) {
      if (canonical) { trace("flat copy of a canonical message"); continue; }
      flush();
      reset();
      if (row.event.content || row.event.reasoningBlocks?.some(block => block.text && block.providerOptions)) append("assistant", [row]);
      else trace("empty flat message");
    } else if (is(row, "tool_call")) {
      const id = row.event.toolCallId!;
      if (discarded.has(id)) { trace("discarded call"); continue; }
      if (callIds.has(id)) { trace("audit copy of a canonical call"); continue; }
      if (canonical && row.event.importSource === undefined && !tail.has(row)) { waiting.add(id); trace("uncommitted call"); continue; }
      if (tail.has(row)) { tailIds.add(id); trace("tail batch"); }
      if (flushed && waiting.size === 0) reset();
      if (flushed) trace("calls repeated in a later message");
      calls.push(row);
      waiting.add(id);
      flushed = false;
    } else if (is(row, "tool_result")) {
      const id = row.event.toolCallId!;
      if (discarded.has(id) || resultIds.has(id)) continue;
      if (canonical && !row.event.recovered && row.event.importSource === undefined && !tailIds.has(id)) { trace("uncommitted result"); continue; }
      flush();
      append("toolResult", [row]);
      waiting.delete(id);
    } else flush();
  }
  flush();
  return messages;
}
