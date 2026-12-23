import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { AgentRuntimeUpdate } from "../agentEvents.js";
import { isRuntimeUpdate } from "./protocol.js";

export interface RuntimeHostJournalRecord {
  sequence: number;
  update: AgentRuntimeUpdate;
}

export type RuntimeHostJournalStatus =
  | { state: "healthy"; sequence: number; persistedSequence: number }
  | { state: "degraded"; sequence: number; persistedSequence: number; error: string };

const journalFailureMessage = "Runtime Host event journal persistence failed; recent events may be unavailable after a process restart.";

/** 流式片段最多攒这么久再落盘。进程崩溃时只会少回放这段时间内的片段。 */
const streamFlushDelayMs = 200;

interface WidgetPreviewDelta {
  baseSequence: number;
  prefixLength: number;
  suffix: string;
  update: AgentRuntimeUpdate;
}

function previewKey(event: Extract<NonNullable<AgentRuntimeUpdate["event"]>, { type: "tool.input" }>): string {
  return JSON.stringify([event.sessionId, event.runId, event.toolCallId]);
}

function widgetArgs(update: AgentRuntimeUpdate): Record<string, unknown> | undefined {
  const event = update.event;
  return event?.type === "tool.input" && event.tool === "WidgetRenderer"
    && event.args !== null && typeof event.args === "object" && !Array.isArray(event.args)
    ? event.args as Record<string, unknown> : undefined;
}

export async function writeRuntimeHostJournalAtomically(filePath: string, content: string): Promise<void> {
  const directory = path.dirname(filePath);
  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  let tempFile: Awaited<ReturnType<typeof fs.open>> | undefined;
  try {
    tempFile = await fs.open(tempPath, "wx", 0o600);
    await tempFile.writeFile(content, "utf8");
    await tempFile.sync();
    await tempFile.close();
    tempFile = undefined;
    await fs.rename(tempPath, filePath);
    if (process.platform !== "win32") {
      const directoryHandle = await fs.open(directory, "r");
      try {
        await directoryHandle.sync();
      } finally {
        await directoryHandle.close();
      }
    }
  } catch (error) {
    await tempFile?.close().catch(() => undefined);
    await fs.rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export class RuntimeHostEventJournal {
  private persistedSequence = 0;
  private lastError: string | undefined;
  private needsRewrite = false;
  private tail: Promise<void> = Promise.resolve();
  private pendingSequence = 0;
  private pendingRewrite = false;
  private pendingReadHistory: (() => readonly RuntimeHostJournalRecord[]) | undefined;
  private draining = false;
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private deferred: { sequence: number; readHistory: () => readonly RuntimeHostJournalRecord[] } | undefined;
  /** 最近一次完整落盘的快照（不含 revision），后续相同的快照只写 revision。 */
  private storedSnapshot: string | undefined;
  private readonly widgetPreviews = new Map<string, { sequence: number; html: string }>();

  constructor(
    private readonly filePath: string,
    private readonly historyLimit: number
  ) {
    if (!Number.isSafeInteger(historyLimit) || historyLimit <= 0) {
      throw new Error("historyLimit must be a positive safe integer.");
    }
  }

  async initialize(): Promise<{ sequence: number; records: RuntimeHostJournalRecord[] }> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    let text: string;
    try {
      text = await fs.readFile(this.filePath, "utf8");
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") {
        return { sequence: 0, records: [] };
      }
      throw error;
    }

    this.needsRewrite = text.length > 0 && !text.endsWith("\n");
    const records: RuntimeHostJournalRecord[] = [];
    const latestPreviews = new Map<string, number>();
    this.widgetPreviews.clear();
    let malformed = false;
    let highWaterSequence = 0;
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        const value = JSON.parse(line) as Partial<RuntimeHostJournalRecord> & { widgetPreview?: Partial<WidgetPreviewDelta> };
        if (!Number.isSafeInteger(value.sequence) || (value.sequence ?? 0) <= 0) {
          malformed = true;
          continue;
        }
        const sequence = value.sequence as number;
        highWaterSequence = Math.max(highWaterSequence, sequence);
        const previousSnapshot = records.at(-1)?.update.snapshot;
        const update = value.widgetPreview === undefined
          ? this.restoreSnapshot(value.update, previousSnapshot)
          : this.restoreWidgetPreview(sequence, {
              ...value.widgetPreview, update: this.restoreSnapshot(value.widgetPreview.update, previousSnapshot)
            });
        if (!isRuntimeUpdate(update) || value.widgetPreview !== undefined && value.update !== undefined) {
          malformed = true;
          continue;
        }
        if (records.at(-1)?.sequence !== undefined && sequence !== records.at(-1)!.sequence + 1) malformed = true;
        const record = { sequence, update };
        this.rememberWidgetPreview(record);
        if (update.event?.type === "tool.input") {
          const key = previewKey(update.event);
          const previousIndex = latestPreviews.get(key);
          const previous = previousIndex === undefined ? undefined : records[previousIndex];
          if (previous?.update.event?.type === "tool.input") records[previousIndex!] = {
            ...previous, update: { ...previous.update, event: { ...previous.update.event, args: {} } }
          };
          latestPreviews.set(key, records.length);
        }
        records.push(record);
      } catch {
        malformed = true;
      }
    }
    this.persistedSequence = highWaterSequence;
    if (malformed) {
      this.lastError = journalFailureMessage;
      this.widgetPreviews.clear();
      return { sequence: highWaterSequence, records: [] };
    }
    if (records.length > this.historyLimit) records.splice(0, records.length - this.historyLimit);
    return { sequence: highWaterSequence, records };
  }

  persist(sequence: number, readHistory: () => readonly RuntimeHostJournalRecord[], rewrite = false): Promise<void> {
    if (sequence > this.pendingSequence) this.pendingSequence = sequence;
    if (rewrite) this.pendingRewrite = true;
    this.pendingReadHistory = readHistory;
    if (!this.draining) {
      this.draining = true;
      this.tail = this.tail.then(() => this.drainPending()).finally(() => {
        this.draining = false;
      });
    }
    return this.tail;
  }

  /** 流式片段逐条落盘会让每个 token 写一次磁盘。攒批写入，其他事件的立即写入会把它们一并带上。 */
  persistSoon(sequence: number, readHistory: () => readonly RuntimeHostJournalRecord[]): void {
    this.deferred = { sequence, readHistory };
    this.flushTimer ??= setTimeout(() => { void this.flushDeferred(); }, streamFlushDelayMs);
  }

  private flushDeferred(): Promise<void> {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    const deferred = this.deferred;
    this.deferred = undefined;
    return deferred ? this.persist(deferred.sequence, deferred.readHistory) : this.tail;
  }

  private async drainPending(): Promise<void> {
    while (this.pendingSequence > this.persistedSequence || this.pendingRewrite) {
      const target = this.pendingSequence;
      const rewrite = this.pendingRewrite;
      const readHistory = this.pendingReadHistory;
      this.pendingRewrite = false;
      if (!readHistory) break;
      try {
        if (target <= this.persistedSequence && !rewrite) continue;
        const history = readHistory();
        const firstSequence = history[0]?.sequence;
        const nextSequence = this.persistedSequence + 1;
        const crossesCompaction = Math.floor(target / this.historyLimit) > Math.floor(this.persistedSequence / this.historyLimit);
        const startIndex = firstSequence === undefined ? -1 : nextSequence - firstSequence;
        const endIndex = firstSequence === undefined ? -1 : target - firstSequence;
        const canAppendBatch = !rewrite && !this.needsRewrite && this.lastError === undefined
          && !crossesCompaction
          && startIndex >= 0 && endIndex >= startIndex && endIndex < history.length
          && history[startIndex]?.sequence === nextSequence
          && history[endIndex]?.sequence === target;
        if (!canAppendBatch) {
          const targetRecord = firstSequence === undefined ? undefined : history[target - firstSequence];
          if (!rewrite && targetRecord?.sequence !== target && (firstSequence === undefined || target > (history.at(-1)?.sequence ?? 0))) {
            throw new Error("Runtime Host event is missing from the in-memory replay history.");
          }
          const records = [...history];
          const latestSequence = records.at(-1)?.sequence ?? target;
          this.storedSnapshot = undefined;
          await writeRuntimeHostJournalAtomically(
            this.filePath,
            records.map((item) => JSON.stringify(this.withStoredSnapshot(item))).join("\n") + (records.length ? "\n" : "")
          );
          this.persistedSequence = latestSequence;
          this.widgetPreviews.clear();
          for (const item of records) this.rememberWidgetPreview(item);
        } else {
          // 合并突发事件为单次 appendFile，降低高频流式 token 落盘的系统调用次数。
          const lines: string[] = [];
          for (let index = startIndex; index <= endIndex; index += 1) {
            const item = history[index];
            if (item?.sequence !== firstSequence! + index) {
              throw new Error("Runtime Host event is missing from the in-memory replay history.");
            }
            lines.push(JSON.stringify(this.encodeWidgetPreview(this.withStoredSnapshot(item))));
            this.rememberWidgetPreview(item);
          }
          await fs.appendFile(this.filePath, `${lines.join("\n")}\n`, { mode: 0o600 });
          this.persistedSequence = target;
        }
        this.needsRewrite = false;
        this.lastError = undefined;
      } catch {
        this.lastError = journalFailureMessage;
        this.widgetPreviews.clear();
        if (this.pendingSequence === target && !this.pendingRewrite) break;
      }
    }
  }

  status(sequence: number): RuntimeHostJournalStatus {
    if (this.lastError !== undefined) {
      return { state: "degraded", sequence, persistedSequence: this.persistedSequence, error: this.lastError };
    }
    return { state: "healthy", sequence, persistedSequence: this.persistedSequence };
  }

  async close(): Promise<void> {
    await this.flushDeferred();
  }

  /** 相邻事件的快照通常只有 revision 不同。正文只写一次，避免快照占去日志的大部分体积。 */
  private withStoredSnapshot(record: RuntimeHostJournalRecord): RuntimeHostJournalRecord {
    const { revision, ...rest } = record.update.snapshot;
    const content = JSON.stringify(rest);
    if (content !== this.storedSnapshot) {
      this.storedSnapshot = content;
      return record;
    }
    return { ...record, update: { ...record.update, snapshot: { revision } as AgentRuntimeUpdate["snapshot"] } };
  }

  private restoreSnapshot(update: AgentRuntimeUpdate | undefined, previous: AgentRuntimeUpdate["snapshot"] | undefined): AgentRuntimeUpdate | undefined {
    const snapshot = update?.snapshot;
    if (!previous || !snapshot || Object.keys(snapshot).join() !== "revision") return update;
    return { ...update, snapshot: { ...previous, revision: snapshot.revision } };
  }

  private encodeWidgetPreview(record: RuntimeHostJournalRecord): RuntimeHostJournalRecord | { sequence: number; widgetPreview: WidgetPreviewDelta } {
    const args = widgetArgs(record.update);
    const event = record.update.event;
    if (!args || typeof args.html !== "string" || event?.type !== "tool.input") return record;
    const previous = this.widgetPreviews.get(previewKey(event));
    if (!previous || previous.sequence < record.sequence - this.historyLimit + 1) return record;
    let prefixLength = 0;
    const limit = Math.min(previous.html.length, args.html.length);
    while (prefixLength < limit && previous.html.charCodeAt(prefixLength) === args.html.charCodeAt(prefixLength)) prefixLength++;
    return { sequence: record.sequence, widgetPreview: {
      baseSequence: previous.sequence, prefixLength, suffix: args.html.slice(prefixLength),
      update: { ...record.update, event: { ...event, args: { ...args, html: undefined } } }
    } };
  }

  private restoreWidgetPreview(sequence: number, delta: Partial<WidgetPreviewDelta>): AgentRuntimeUpdate {
    if (!delta || !isRuntimeUpdate(delta.update) || !Number.isSafeInteger(delta.baseSequence)
      || !Number.isSafeInteger(delta.prefixLength) || typeof delta.suffix !== "string") {
      throw new Error("Invalid Widget preview delta.");
    }
    const args = widgetArgs(delta.update);
    const event = delta.update.event;
    const previous = event?.type === "tool.input" ? this.widgetPreviews.get(previewKey(event)) : undefined;
    const prefixLength = delta.prefixLength!;
    if (!args || args.html !== undefined || event?.type !== "tool.input" || !previous
      || previous.sequence !== delta.baseSequence || previous.sequence >= sequence
      || previous.sequence < sequence - this.historyLimit + 1 || prefixLength < 0 || prefixLength > previous.html.length) {
      throw new Error("Widget preview delta baseline is unavailable.");
    }
    return { ...delta.update, event: { ...event, args: { ...args, html: previous.html.slice(0, prefixLength) + delta.suffix } } };
  }

  private rememberWidgetPreview(record: RuntimeHostJournalRecord): void {
    for (const [key, previous] of this.widgetPreviews) {
      if (previous.sequence >= record.sequence - this.historyLimit + 1) break;
      this.widgetPreviews.delete(key);
    }
    const event = record.update.event;
    if (event?.type !== "tool.input") return;
    const key = previewKey(event);
    const args = widgetArgs(record.update);
    if (event.tool !== "WidgetRenderer") this.widgetPreviews.delete(key);
    else if (typeof args?.html === "string") {
      this.widgetPreviews.delete(key);
      this.widgetPreviews.set(key, { sequence: record.sequence, html: args.html });
    }
  }
}
