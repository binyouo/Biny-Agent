import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { moveIntoPlace } from "../utils/fs.js";
import { agentDir, ensureAgentDirs } from "./store.js";

export type TodoStatus = "pending" | "in_progress" | "completed";

export interface TodoItem {
  content: string;
  status: TodoStatus;
}

export const maxTodoItems = 50;
export const maxTodoContentLength = 500;

export class TodoStore {
  private items: TodoItem[] = [];
  private loaded = false;
  private projectionRevision = 0;
  private commitQueue: Promise<void> = Promise.resolve();

  constructor(private readonly workspaceRoot: string, private sessionId: string) {}

  async initialize(): Promise<void> {
    if (this.loaded) return;
    await this.loadCurrentSession();
  }

  async refresh(): Promise<void> {
    await this.loadCurrentSession();
  }

  async useSession(sessionId: string): Promise<void> {
    if (this.loaded && this.sessionId === sessionId) return;
    this.sessionId = sessionId;
    this.loaded = false;
    this.items = [];
    await this.loadCurrentSession();
  }

  private async loadCurrentSession(): Promise<void> {
    this.loaded = true;
    const revision = ++this.projectionRevision;
    let items: TodoItem[];
    try {
      const raw = await fs.readFile(this.filePath(), "utf8");
      const parsed: unknown = JSON.parse(raw);
      items = normalizeItems(parsed);
    } catch {
      items = [];
    }
    if (revision === this.projectionRevision) this.items = items;
  }

  list(): TodoItem[] {
    return this.items.map((item) => ({ ...item }));
  }

  async replace(items: readonly unknown[]): Promise<TodoItem[]> {
    const nextItems = validateTodoItems(items);
    await this.persist(nextItems);
    return nextItems.map((item) => ({ ...item }));
  }

  promptSection(): string | undefined {
    if (!this.items.length) return undefined;
    const lines = this.items.map((item, index) => `${String(index + 1)}. [${statusMark(item.status)}] ${item.content}`);
    return [
      "<!-- biny-todos:start -->",
      "## Current plan",
      "",
      "You maintain this list with `biny todo replace --todos <json> --json`. Keep it current: mark an item in_progress when you start it and completed when it is actually done, and add items you discover along the way. Never report work as finished while items remain pending.",
      "",
      ...lines,
      "<!-- biny-todos:end -->"
    ].join("\n");
  }

  private filePath(): string {
    return path.join(agentDir(this.workspaceRoot), "todos", `${this.sessionId}.json`);
  }

  private async persist(items: TodoItem[]): Promise<void> {
    await ensureAgentDirs(this.workspaceRoot);
    const target = this.filePath();
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporary, `${JSON.stringify({ version: 1, items })}\n`, { encoding: "utf8", mode: 0o600 });
      const commit = this.commitQueue.then(async () => {
        await moveIntoPlace(temporary, target);
        this.projectionRevision++;
        this.items = items;
      });
      this.commitQueue = commit.catch(() => undefined);
      await commit;
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => undefined);
    }
  }
}

function statusMark(status: TodoStatus): string {
  if (status === "completed") return "x";
  return status === "in_progress" ? ">" : " ";
}

function normalizeItems(value: unknown): TodoItem[] {
  if (typeof value !== "object" || value === null) return [];
  const items = (value as { items?: unknown }).items;
  if (!Array.isArray(items)) return [];
  return items.flatMap((entry) => {
    if (typeof entry !== "object" || entry === null) return [];
    const candidate = entry as { content?: unknown; status?: unknown };
    if (typeof candidate.content !== "string" || !candidate.content.trim()) return [];
    const status: unknown = candidate.status;
    if (status !== "pending" && status !== "in_progress" && status !== "completed") return [];
    const item: TodoItem = { content: candidate.content.slice(0, maxTodoContentLength), status };
    return [item];
  }).slice(0, maxTodoItems);
}

export function validateTodoItems(items: readonly unknown[]): TodoItem[] {
  if (!Array.isArray(items)) throw new TypeError("A plan must be an array of items.");
  if (items.length > maxTodoItems) {
    throw new RangeError(`A plan may hold at most ${String(maxTodoItems)} items; received ${String(items.length)}.`);
  }
  const nextItems = Array.from(items, (item: unknown): TodoItem => {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      throw new TypeError("Plan items must be objects with content and status.");
    }
    const { content, status } = item as { content?: unknown; status?: unknown };
    if (typeof content !== "string" || !content.trim()) throw new RangeError("Plan items must have non-empty content.");
    if (content.length > maxTodoContentLength) {
      throw new RangeError(`Plan item content must be at most ${String(maxTodoContentLength)} characters.`);
    }
    if (status !== "pending" && status !== "in_progress" && status !== "completed") {
      throw new RangeError("Plan item status must be pending, in_progress, or completed.");
    }
    return { content: content.trim(), status };
  });
  const inProgress = nextItems.filter((item) => item.status === "in_progress");
  if (inProgress.length > 1) {
    throw new RangeError("At most one plan item may be in_progress at a time; finish or re-queue the others.");
  }
  return nextItems;
}
