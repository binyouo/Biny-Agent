import type { TimelineTool, TimelineTurn } from "./sessionTimeline.js";
import { classifyDiffLines } from "../../../utils/diffLines.js";

export interface DiffHunkLine {
  kind: "add" | "del" | "ctx";
  text: string;
  lineNo?: number;
}

export interface DiffHunk {
  oldStart: number;
  newStart: number;
  lines: DiffHunkLine[];
}

export function parseDiffHunks(diff: string): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  let current: DiffHunk | undefined;
  let oldLine = 0;
  let newLine = 0;
  for (const part of classifyDiffLines(diff)) {
    const raw = part.line;
    if (part.kind === "hunk") {
      oldLine = part.oldStart;
      newLine = part.newStart;
      current = { oldStart: oldLine, newStart: newLine, lines: [] };
      hunks.push(current);
      continue;
    }
    if (part.kind === "old-header" || part.kind === "new-header" || raw.startsWith("diff --git ")) {
      current = undefined;
      continue;
    }
    if (!current || part.kind === "meta") continue;
    if (part.kind === "add") {
      current.lines.push({ kind: "add", text: raw.slice(1), lineNo: newLine });
      newLine += 1;
    } else if (part.kind === "delete") {
      current.lines.push({ kind: "del", text: raw.slice(1), lineNo: oldLine });
      oldLine += 1;
    } else {
      current.lines.push({ kind: "ctx", text: raw.startsWith(" ") ? raw.slice(1) : raw, lineNo: newLine });
      oldLine += 1;
      newLine += 1;
    }
  }
  return hunks;
}

export function countDiffStats(diff: string): { add: number; del: number } {
  let add = 0;
  let del = 0;
  for (const part of classifyDiffLines(diff)) {
    if (part.kind === "add") add += 1;
    else if (part.kind === "delete") del += 1;
  }
  return { add, del };
}

const toolDiffStats = new WeakMap<TimelineTool, { diff: string; stats: { add: number; del: number } }>();

export function countToolDiffStats(tool: TimelineTool): { add: number; del: number } {
  const diff = typeof tool.diff === "string" ? tool.diff : "";
  let cached = toolDiffStats.get(tool);
  if (!cached || cached.diff !== diff) {
    cached = { diff, stats: countDiffStats(diff) };
    toolDiffStats.set(tool, cached);
  }
  return cached.stats;
}

export interface SessionFileChange {
  path: string;
  sourcePath?: string;
  operation: "create" | "update" | "delete" | "move";
  changeCount: number;
  diff: string;
  add: number;
  del: number;
  status: "writing" | "completed";
}

const IGNORED_STATUSES = new Set(["failed", "denied", "aborted", "cancelled", "skipped", "unknown"]);

function changeOperation(tool: TimelineTool): SessionFileChange["operation"] | undefined {
  if (tool.fileChange) return tool.fileChange.operation;
  if (tool.status !== "running" && tool.status !== "waiting") return undefined;
  if (tool.display?.kind !== "file_io") return undefined;
  if (tool.display.operation === "write") return "create";
  if (["update", "delete", "move"].includes(tool.display.operation)) return tool.display.operation as SessionFileChange["operation"];
  return undefined;
}

export function collectSessionChanges(turns: TimelineTurn[]): SessionFileChange[] {
  const changes = new Map<string, SessionFileChange>();
  const seen = new Set<string>();
  for (const turn of turns) {
    for (const tool of turn.tools) {
      if (tool.fileChange?.server) continue;
      const identity = tool.operationId ?? `${turn.id}:${tool.id}`;
      if (seen.has(identity)) continue;
      seen.add(identity);
      const operation = changeOperation(tool);
      const display = tool.display?.kind === "file_io" ? tool.display : undefined;
      const path = tool.fileChange?.destinationPath ?? tool.fileChange?.path ?? display?.destinationPath ?? display?.path;
      if (!operation || !path || !tool.fileChange && IGNORED_STATUSES.has(tool.status)) continue;
      const diff = typeof tool.diff === "string" ? tool.diff : "";
      const stats = countToolDiffStats(tool);
      const existing = changes.get(path);
      if (existing) {
        changes.delete(path);
        changes.set(path, {
          path,
          sourcePath: operation === "move" ? tool.fileChange?.path ?? display?.path : undefined,
          operation,
          changeCount: existing.changeCount + 1,
          diff: existing.diff ? `${existing.diff}\n${diff}` : diff,
          add: existing.add + stats.add,
          del: existing.del + stats.del,
          status: tool.fileChange ? "completed" : "writing"
        });
      } else {
        changes.set(path, {
          path,
          sourcePath: operation === "move" ? tool.fileChange?.path ?? display?.path : undefined,
          operation,
          changeCount: 1,
          diff,
          add: stats.add,
          del: stats.del,
          status: tool.fileChange ? "completed" : "writing"
        });
      }
    }
  }
  return [...changes.values()].reverse();
}

export interface SessionChangeTotals {
  files: number;
  writes: number;
  edits: number;
  add: number;
  del: number;
}

export function sessionChangeTotals(changes: SessionFileChange[]): SessionChangeTotals {
  const totals: SessionChangeTotals = { files: changes.length, writes: 0, edits: 0, add: 0, del: 0 };
  for (const change of changes) {
    if (change.operation === "create") totals.writes += 1;
    else totals.edits += 1;
    totals.add += change.add;
    totals.del += change.del;
  }
  return totals;
}
