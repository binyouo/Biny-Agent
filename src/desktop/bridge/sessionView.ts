import { createChangeReader } from "./changes.js";
import { isTerminalRunEvent, type AgentHostEvent } from "../../runtime/agentEvents.js";
import { splitAttachmentReferences } from "../../attachments/references.js";
import type { TaskInspection, TaskInspectionOptions } from "../../runtime/TaskCommunication.js";
import { messageReactions, type MessageReaction } from "../../session/reactions.js";
import type { SessionEvent } from "../../session/recorder.js";
import { markdownPlainText } from "../renderer/src/markdownPlainText.js";
import { appendLiveTimelineEvents, checkpointPageStart, createSessionTimelineProjector, liveTimelineEvents, type TimelineTool, type TimelineTurn } from "../renderer/src/sessionTimeline.js";
import type { DesktopSessionDocument } from "../protocol.js";
import { subagentTaskRunId } from "../renderer/src/subagentPresentation.js";
import { BridgeTaskTranscript } from "./taskView.js";
import { attachmentViews, buildTimelineRows, timelineTurnKey, type BridgeAttachment, type BridgeRow, type BridgeTimelineContext } from "./timelineRows.js";

export interface BridgeTimelineFrame {
  type: "timeline";
  projectId: string;
  sessionId: string;
  view: number;
  seq: number;
  reset?: true;
  /** 已读入但还没发出的更早回合数。 */
  hidden: number;
  /** 磁盘上还有更早的记录没有读入。 */
  stored?: true;
  /** 新增或整行变化的内容。 */
  rows?: BridgeRow[];
  /** 正文只追加：长回复流式时不重发已有文字。 */
  append?: { key: string; text: string }[];
  /** 行的增删或换序时给出完整顺序；只有尾部新增时省略。 */
  order?: string[];
}

const initialTurns = 40;
const earlierTurns = 60;
/** 个人助手主对话从最近的检查点开始显示，每次多展开这么多轮。 */
const checkpointPageTurns = 30;

/** 重新生成或编辑期间先按结果的样子显示：目标之后的内容撤下，目标显示为进行中。 */
interface PendingRewrite {
  target: TimelineTurn;
  prefix: TimelineTurn[];
  user: string;
  mode: "retry" | "edit";
  /** 编辑回执中的 messageId 属于回复，替换后的用户消息另有编号。 */
  receipt?: { runId: string; messageId: string };
}

/**
 * 一个已打开会话的显示状态。历史来自磁盘快照，增量来自 Host 事件；
 * 快照读取期间到达的事件按对象身份去重，既不漏也不重复。
 */
export class BridgeSessionView {
  private readonly changeReader = createChangeReader();
  changes() { return this.changeReader(this.rewritten(this.turns())); }

  private readonly projector = createSessionTimelineProjector();
  private cache = new WeakMap<TimelineTurn, BridgeRow[]>();
  private cachedReadOnly = false;
  private rewrite: PendingRewrite | undefined;
  /** 编辑被接受后，磁盘历史重读之前先撤下原消息及其后的内容。 */
  private cut: { document: DesktopSessionDocument; messageId: string } | undefined;
  private readonly liveReactions = new Map<string, MessageReaction[]>();
  private storedReactions: { events: SessionEvent[]; reactions: Map<string, MessageReaction[]> } | undefined;
  private readonly tasks = new Map<string, BridgeTaskTranscript>();
  private document: DesktopSessionDocument | undefined;
  private live: AgentHostEvent[] = [];
  private incoming: AgentHostEvent[] = [];
  private held: AgentHostEvent[] | undefined;
  /** 第一条显示出来的回合。固定住它，新回合到来时顶部不会丢行。 */
  private firstTurn: string | undefined;
  private expandedTurns = 0;
  /** 从磁盘补读的更早事件，接在 base 这个位置之前。 */
  private earlier: { base: string; events: SessionEvent[]; cursor?: string } | undefined;
  private sent: BridgeRow[] = [];
  private sentStart = 0;
  private seq = 0;
  private needsReset = true;
  private sentState: string | undefined;

  constructor(readonly projectId: string, readonly sessionId: string, readonly view: number, private readonly pagedFromCheckpoint: boolean) {}

  beginLoad(): void {
    this.held = [];
  }

  /** 返回 false 表示读取期间回合已结束，这份快照可能缺少终态，需要重读。 */
  completeLoad(document: DesktopSessionDocument): boolean {
    const held = this.held ?? [];
    this.held = undefined;
    const included = new Set(document.liveEvents);
    // 两边顺序一致：快照里最后一条已含事件之前的内容，要么已包含，要么已被同一工具的新参数取代。
    const missed = held.slice(held.findLastIndex((event) => included.has(event)) + 1);
    this.document = document;
    this.live = liveTimelineEvents(document.liveEvents);
    this.incoming = missed;
    return !held.some((event) => isTerminalRunEvent(event));
  }

  abortLoad(): void {
    this.held = undefined;
  }

  get loaded(): boolean {
    return this.document !== undefined;
  }

  get current(): DesktopSessionDocument | undefined {
    return this.document;
  }

  receive(event: AgentHostEvent): void {
    if (event.type === "session.title" || event.type === "recipe.ready" || event.type === "skill_extraction.updated") return;
    if (event.type === "message.reactions") {
      this.liveReactions.set(event.messageId, event.reactions);
      return;
    }
    this.held?.push(event);
    // 重读期间旧快照继续推进画面，新快照到达后以它为准。
    if (this.document) this.incoming.push(event);
  }

  /** 多显示一页更早的内容；指定消息时一直读到那条消息为止。 */
  async revealEarlier(target: string | undefined, read: (before: string) => Promise<{ events: SessionEvent[]; earlierCursor?: string }>): Promise<void> {
    const turns = this.turns();
    const start = this.startOf(turns);
    const index = target === undefined ? -1 : turns.findIndex((turn) => turn.userMessageId === target || turn.assistantMessageId === target);
    if (index >= start) return;
    if (target === undefined ? start > 0 : index >= 0) {
      const next = Math.max(0, index >= 0 ? index : start - earlierTurns);
      this.expandedTurns += this.pagedFromCheckpoint && index < 0 ? checkpointPageTurns : start - next;
      this.firstTurn = timelineTurnKey(turns[next]!);
      return;
    }
    const base = this.document?.earlierCursor;
    let cursor = this.earlier?.base === base ? this.earlier?.cursor : base;
    if (!base || !cursor) return;
    const pages: SessionEvent[][] = [];
    while (cursor) {
      const page = await read(cursor);
      pages.unshift(page.events);
      cursor = page.earlierCursor;
      if (target === undefined || page.events.some((event) => (event.type === "user_message" || event.type === "assistant_message" || event.type === "agent_message") && event.messageId === target)) break;
      if (!cursor) throw new Error("未在当前会话找到原消息。");
    }
    if (this.document?.earlierCursor !== base) return;
    this.earlier = { base, cursor, events: [...pages.flat(), ...this.earlier?.base === base ? this.earlier.events : []] };
    this.firstTurn = undefined;
    this.expandedTurns = target === undefined ? this.expandedTurns + checkpointPageTurns : Number.MAX_SAFE_INTEGER;
  }

  requireReset(): void {
    this.needsReset = true;
  }

  /** 主时间线的回合，或某个子代理记录里的回合。 */
  turnsOf(task?: string, turn?: string, attemptId?: string): readonly TimelineTurn[] {
    if (task !== undefined) {
      const key = `${task}\0${attemptId ?? ""}`;
      return this.tasks.get(key)?.turns ?? [];
    }
    if (turn === undefined) return this.turns();
    const match = this.turn(turn);
    return match ? [match] : [];
  }

  turn(key: string): TimelineTurn | undefined {
    return this.turns().find((turn) => timelineTurnKey(turn) === key);
  }

  text(key: string, side: "user" | "assistant", format: "markdown" | "plain"): string | undefined {
    const turn = this.turn(key);
    if (!turn) return undefined;
    const content = side === "assistant" ? turn.assistant : splitAttachmentReferences(turn.user).text;
    return format === "plain" ? markdownPlainText(content) : content;
  }

  reactions(): Record<string, MessageReaction[]> {
    const document = this.document;
    const events = document && this.events();
    if (events && this.storedReactions?.events !== events) this.storedReactions = { events, reactions: messageReactions(events) };
    return Object.fromEntries([...this.storedReactions?.reactions ?? [], ...this.liveReactions].filter(([, list]) => list.length > 0));
  }

  setReactions(messageId: string, reactions: MessageReaction[]): void {
    this.liveReactions.set(messageId, reactions);
  }

  task(taskRunId: string, attemptId: string | undefined, inspect: (taskRunId: string, options: TaskInspectionOptions) => Promise<TaskInspection>): { transcript: BridgeTaskTranscript; tool?: TimelineTool } {
    const key = `${taskRunId}\0${attemptId ?? ""}`;
    const transcript = this.tasks.get(key) ?? new BridgeTaskTranscript(taskRunId, attemptId, inspect);
    this.tasks.set(key, transcript);
    return { transcript, tool: this.turns().flatMap((turn) => turn.tools).findLast((tool) => tool.tool === "Task" && subagentTaskRunId(tool, this.sessionId) === taskRunId) };
  }

  hasUserMessage(messageId: string): boolean {
    return [...this.live, ...this.incoming].some((event) => (event.type === "message.user" || event.type === "steering.accepted") && event.messageId === messageId)
      || this.document?.events.some((event) => event.type === "user_message" && event.messageId === messageId) === true;
  }

  /** 用回复或用户消息的编号都能找到这一轮；改写画面立即生效。 */
  beginRewrite(messageId: string, mode: PendingRewrite["mode"], user?: string): { text: string; attachments: BridgeAttachment[] } | undefined {
    const turns = this.turns();
    const index = turns.findLastIndex((turn) => turn.assistantMessageId === messageId || turn.userMessageId === messageId);
    const target = turns[index];
    if (!target) return undefined;
    this.rewrite = { target, prefix: turns.slice(0, index), user: user ?? target.user, mode };
    return { text: target.user, attachments: attachmentViews(target.userAttachments) ?? [] };
  }

  settleRewrite(receipt?: { runId: string; messageId: string }): void {
    const pending = this.rewrite;
    this.rewrite = receipt && pending ? { ...pending, receipt } : undefined;
    if (!receipt || pending?.mode !== "edit" || !this.document || pending.target.userMessageId === undefined) return;
    this.cut = { document: this.document, messageId: pending.target.userMessageId };
    this.live = appendLiveTimelineEvents(this.live, this.incoming).filter((event) => event.runId === receipt.runId);
    this.incoming = [];
  }

  get rewriting(): boolean {
    return this.rewrite !== undefined;
  }

  changedState(serialized: string): boolean {
    if (serialized === this.sentState) return false;
    this.sentState = serialized;
    return true;
  }

  /** 与上次发出的画面比较，没有变化时返回 undefined。 */
  frame(context: Omit<BridgeTimelineContext, "sessionId">): BridgeTimelineFrame | undefined {
    if (!this.document) return undefined;
    if (context.readOnly !== this.cachedReadOnly) {
      this.cachedReadOnly = context.readOnly;
      this.cache = new WeakMap();
    }
    const turns = this.rewritten(this.turns());
    const start = this.startOf(turns);
    const rows = uniqueKeys(buildTimelineRows(turns.slice(start), this.cache, { ...context, sessionId: this.sessionId }));
    const header = { type: "timeline" as const, projectId: this.projectId, sessionId: this.sessionId, view: this.view, hidden: start, stored: this.hasStored() };
    if (this.needsReset) {
      this.needsReset = false;
      this.sent = rows;
      this.sentStart = start;
      this.seq = 1;
      return { ...header, seq: this.seq, reset: true, rows };
    }
    const previous = new Map(this.sent.map((row) => [row.key, row]));
    const changed: BridgeRow[] = [];
    const append: { key: string; text: string }[] = [];
    for (const row of rows) {
      const before = previous.get(row.key);
      if (before === row) continue;
      if (!before) { changed.push(row); continue; }
      if (row.kind === "assistant" && before.kind === "assistant" && row.done === before.done
        && row.text !== before.text && row.text?.startsWith(before.text ?? "")) {
        append.push({ key: row.key, text: row.text.slice((before.text ?? "").length) });
      } else if (JSON.stringify(before) !== JSON.stringify(row)) changed.push(row);
    }
    const keptPrefix = rows.length >= this.sent.length && this.sent.every((row, index) => rows[index]!.key === row.key);
    this.sent = rows;
    if (!changed.length && !append.length && keptPrefix && start === this.sentStart) return undefined;
    this.sentStart = start;
    this.seq += 1;
    return {
      ...header, seq: this.seq,
      rows: changed.length ? changed : undefined,
      append: append.length ? append : undefined,
      order: keptPrefix ? undefined : rows.map((row) => row.key)
    };
  }

  private startOf(turns: readonly TimelineTurn[]): number {
    if (this.pagedFromCheckpoint) return checkpointPageStart(turns, this.expandedTurns);
    if (this.hasStored() || this.earlier) return 0;
    const pinned = this.firstTurn === undefined ? -1 : turns.findIndex((turn) => timelineTurnKey(turn) === this.firstTurn);
    const start = pinned >= 0 ? pinned : Math.max(0, turns.length - initialTurns);
    this.firstTurn = turns[start] && timelineTurnKey(turns[start]);
    return start;
  }

  private hasStored(): true | undefined {
    const base = this.document?.earlierCursor;
    return (this.earlier && this.earlier.base === base ? this.earlier.cursor : base) ? true : undefined;
  }

  private hasEditedTurn(turns: TimelineTurn[], runId: string): boolean {
    // 消息可能在回执之前已落盘。用同一轮的用户事件关联实时流和历史快照。
    const live = this.live.find((event) => event.runId === runId && event.type === "message.user");
    const saved = live ? undefined : this.events().findLast((event) => event.type === "user_message" && event.runtime?.runId === runId);
    const id = live?.type === "message.user" ? live.messageId : saved?.type === "user_message" ? saved.messageId : undefined;
    return id !== undefined && turns.some((turn) => turn.userMessageId === id);
  }

  private rewritten(turns: TimelineTurn[]): TimelineTurn[] {
    const pending = this.rewrite;
    if (!pending) return turns;
    const { target, user, mode, receipt } = pending;
    const index = turns.findIndex((turn) => turn.id === target.id || (target.userMessageId !== undefined && turn.userMessageId === target.userMessageId));
    const current = turns[index];
    const replaced = receipt !== undefined && (mode === "retry"
      ? current !== undefined && (current.retryOfMessageId !== undefined || current.assistantMessageId !== target.assistantMessageId)
      : this.hasEditedTurn(turns, receipt.runId));
    if (replaced) {
      this.rewrite = undefined;
      return turns;
    }
    // 替换事件可能先于提交回执到达。此时原回合已经消失，不能把新回合再拼在占位消息前。
    const kept = current ?? target;
    return [...pending.prefix, {
      id: kept.id, user, userMessageIndex: kept.userMessageIndex, userMessageId: kept.userMessageId, userAttachments: kept.userAttachments, userSteering: kept.userSteering,
      assistant: "", reasoning: "", skills: [], status: "running", tools: [], steps: []
    }];
  }

  private turns(): TimelineTurn[] {
    if (this.incoming.length) {
      this.live = appendLiveTimelineEvents(this.live, this.incoming);
      this.incoming = [];
    }
    return this.projector.update({ sessionId: this.sessionId, events: this.events(), liveEvents: this.live });
  }

  private merged: { document: DesktopSessionDocument; earlier?: object; cut?: object; events: SessionEvent[] } | undefined;

  private events(): SessionEvent[] {
    const document = this.document!;
    const earlier = this.earlier?.base === document.earlierCursor ? this.earlier : undefined;
    const cut = this.cut?.document === document ? this.cut : undefined;
    if (!earlier && !cut) return document.events;
    // 投影器按数组身份识别历史有没有变，合并结果要保持稳定。
    if (this.merged?.document !== document || this.merged.earlier !== earlier || this.merged.cut !== cut) {
      const events = [...earlier?.events ?? [], ...document.events];
      const end = cut ? events.findIndex((event) => event.type === "user_message" && event.messageId === cut.messageId) : -1;
      this.merged = { document, earlier, cut, events: end < 0 ? events : events.slice(0, end) };
    }
    return this.merged.events;
  }
}

function uniqueKeys(rows: BridgeRow[]): BridgeRow[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const count = seen.get(row.key) ?? 0;
    seen.set(row.key, count + 1);
    return count === 0 ? row : { ...row, key: `${row.key}#${String(count)}` };
  });
}
