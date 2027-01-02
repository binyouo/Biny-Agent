import type { TimelineTurn } from "../../presentation/sessionTimeline.js";
import { buildTimelineRows, type BridgeRow, type BridgeTimelineContext } from "./timelineRows.js";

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

/** 记住界面上已有的画面，每次只算出变化的行。本机会话与远程会话共用。 */
export class BridgeTimelineFrames {
  private cache = new WeakMap<TimelineTurn, BridgeRow[]>();
  private cachedReadOnly = false;
  private sent: BridgeRow[] = [];
  private sentStart = 0;
  private seq = 0;
  private needsReset = true;

  requireReset(): void {
    this.needsReset = true;
  }

  /** start 之前的回合已读入但不显示。与上次发出的画面相同时返回 undefined。 */
  next(
    target: Pick<BridgeTimelineFrame, "projectId" | "sessionId" | "view" | "stored">, turns: readonly TimelineTurn[], start: number,
    context: Omit<BridgeTimelineContext, "sessionId">
  ): BridgeTimelineFrame | undefined {
    if (context.readOnly !== this.cachedReadOnly) {
      this.cachedReadOnly = context.readOnly;
      this.cache = new WeakMap();
    }
    const rows = uniqueKeys(buildTimelineRows(turns.slice(start), this.cache, { ...context, sessionId: target.sessionId }));
    const header = { type: "timeline" as const, ...target, hidden: start };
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
      } else if (!sameFields(before, row) && JSON.stringify(before) !== JSON.stringify(row)) changed.push(row);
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
}

/** 各字段还是同一个对象时内容必然相同，不必把几百次工具调用重新序列化。 */
function sameFields(before: BridgeRow, row: BridgeRow): boolean {
  const names = Object.keys(row) as (keyof BridgeRow)[];
  return names.length === Object.keys(before).length && names.every((name) => row[name] === before[name]);
}

function uniqueKeys(rows: BridgeRow[]): BridgeRow[] {
  const seen = new Map<string, number>();
  return rows.map((row) => {
    const count = seen.get(row.key) ?? 0;
    seen.set(row.key, count + 1);
    return count === 0 ? row : { ...row, key: `${row.key}#${String(count)}` };
  });
}
