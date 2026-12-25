import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { moveIntoPlace } from "../utils/fs.js";
import { isRetryCommit, isRetryWindow, type RetryCommit, type RetryWindow } from "./retryCommit.js";
import { isRetryOrigin, type RetryOrigin } from "./retryOrigin.js";
import type { RuntimeHighWater } from "./runtimeEvent.js";
import { agentDir, ensureAgentDirs } from "./store.js";

const turnStateVersion = 6;
const retryOriginVersion = 5;

export interface InterruptedTurn {
  sessionId: string;
  turnId?: string;
  prompt: string;
  systemPrompt?: string;
  completedSteps: number;
  facts?: unknown;
  terminal?: InterruptedTurnTerminal;
  previousTerminals?: InterruptedTurnTerminal[];
  runtimeHighWater?: RuntimeHighWater;
  retryOrigin?: RetryOrigin;
  retryWindow?: RetryWindow;
  retryCommit?: RetryCommit;
  updatedAt: string;
}

export interface InterruptedTurnTerminal {
  status: "blocked" | "incomplete";
  stopReason: string;
  summary: string;
  blockedReason?: string;
  requiredAction?: string;
}

export class TurnStore {
  private dirEnsured = false;

  constructor(private readonly persistenceRoot: string, private readonly sessionId: string) {}

  async save(
    prompt: string,
    systemPrompt: string | undefined,
    completedSteps: number,
    facts?: unknown,
    terminal?: InterruptedTurnTerminal,
    previousTerminals?: readonly InterruptedTurnTerminal[],
    runtimeHighWater?: RuntimeHighWater,
    turnId = runtimeHighWater?.turnId,
    retryOrigin?: RetryOrigin,
    retryWindow?: RetryWindow,
    retryCommit?: RetryCommit
  ): Promise<void> {
    if (retryOrigin !== undefined && (!isRetryOrigin(retryOrigin) || retryOrigin.ownerTurnId !== turnId
      || retryOrigin.sessionId !== this.sessionId)) throw new Error("Invalid retry checkpoint identity.");
    if (retryWindow !== undefined && (!retryOrigin || !isRetryWindow(retryWindow))) throw new Error("Invalid retry window.");
    if (retryCommit !== undefined && (!retryWindow || !isRetryCommit(retryCommit)
      || retryCommit.replyMessageId !== retryWindow.replyMessageId)) throw new Error("Invalid retry commit phase.");
    if (!this.dirEnsured) {
      await ensureAgentDirs(this.persistenceRoot);
      this.dirEnsured = true;
    }
    const payload: InterruptedTurn = {
      sessionId: this.sessionId,
      turnId,
      prompt,
      systemPrompt,
      completedSteps,
      facts,
      terminal,
      previousTerminals: previousTerminals ? [...previousTerminals] : undefined,
      runtimeHighWater,
      retryOrigin: retryOrigin === undefined ? undefined : structuredClone(retryOrigin),
      retryWindow: retryWindow === undefined ? undefined : structuredClone(retryWindow),
      retryCommit: retryCommit === undefined ? undefined : structuredClone(retryCommit),
      updatedAt: new Date().toISOString()
    };
    const serialized = `${JSON.stringify({ version: turnStateVersion, turn: payload })}\n`;
    const target = this.filePath();
    // 终态保留和重试提交屏障需要完整断电落盘；在途普通进度断点使用临时文件 + 原子 rename，
    // 兼顾进程崩溃原子性与步骤写入耗时。
    const requiresFsync = retryCommit !== undefined || terminal !== undefined;
    const writeOnce = async (): Promise<void> => {
      // 临时名带随机成分：并发 save 共用固定名会互相截断对方的临时文件。
      const temporary = `${target}.${randomUUID()}.tmp`;
      let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
      let renamed = false;
      try {
        handle = await fs.open(temporary, "wx", 0o600);
        await handle.writeFile(serialized, "utf8");
        if (requiresFsync) await handle.sync();
        await handle.close();
        handle = undefined;
        await moveIntoPlace(temporary, target);
        renamed = true;
        if (requiresFsync && process.platform !== "win32") {
          const directory = await fs.open(path.dirname(target), "r");
          try {
            await directory.sync();
          } finally {
            await directory.close();
          }
        }
      } finally {
        await handle?.close().catch(() => undefined);
        if (!renamed) await fs.rm(temporary, { force: true }).catch(() => undefined);
      }
    };
    try {
      await writeOnce();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      this.dirEnsured = false;
      await ensureAgentDirs(this.persistenceRoot);
      this.dirEnsured = true;
      await writeOnce();
    }
  }

  async load(): Promise<InterruptedTurn | undefined> {
    try {
      const parsed: unknown = JSON.parse(await fs.readFile(this.filePath(), "utf8"));
      const version = (parsed as { version?: unknown }).version;
      if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 2 || version > turnStateVersion) throw new Error("Unsupported checkpoint version.");
      const turn = (parsed as { turn?: unknown }).turn;
      if (!isInterruptedTurn(turn) || turn.sessionId !== this.sessionId) throw new Error("Invalid checkpoint contents or session identity.");
      if (turn.retryOrigin !== undefined && version < retryOriginVersion) throw new Error("Retry origin requires a checkpoint version with retry intent.");
      const { messages: _legacyMessages, ...current } = turn as InterruptedTurn & { messages?: unknown };
      return current;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw new Error(`无法读取回合检查点 ${this.sessionId}：${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  }

  async readReplacementWitness(): Promise<Buffer | undefined> {
    try { return await fs.readFile(this.filePath()); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  async clear(): Promise<void> {
    await fs.rm(this.filePath(), { force: true });
  }

  private filePath(): string {
    return path.join(agentDir(this.persistenceRoot), "turns", `${this.sessionId}.json`);
  }
}

export async function deleteInterruptedTurn(persistenceRoot: string, sessionId: string): Promise<void> {
  await new TurnStore(persistenceRoot, sessionId).clear();
}

function isInterruptedTurn(value: unknown): value is InterruptedTurn {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<InterruptedTurn>;
  return typeof candidate.sessionId === "string"
    && (candidate.turnId === undefined || typeof candidate.turnId === "string" && candidate.turnId.length > 0)
    && typeof candidate.prompt === "string"
    && (candidate.systemPrompt === undefined || typeof candidate.systemPrompt === "string")
    && Number.isSafeInteger(candidate.completedSteps)
    && (candidate.completedSteps ?? -1) >= 0
    && (candidate.terminal === undefined || isInterruptedTurnTerminal(candidate.terminal))
    && (candidate.previousTerminals === undefined
      || Array.isArray(candidate.previousTerminals)
      && candidate.previousTerminals.every(isInterruptedTurnTerminal))
    && (candidate.runtimeHighWater === undefined || isRuntimeHighWater(candidate.runtimeHighWater))
    && (candidate.retryOrigin === undefined || isRetryOrigin(candidate.retryOrigin)
      && candidate.retryOrigin.ownerTurnId === candidate.turnId && candidate.retryOrigin.sessionId === candidate.sessionId)
    && (candidate.retryWindow === undefined || candidate.retryOrigin !== undefined && isRetryWindow(candidate.retryWindow))
    && (candidate.retryCommit === undefined || candidate.retryWindow !== undefined && isRetryCommit(candidate.retryCommit)
      && candidate.retryCommit.replyMessageId === candidate.retryWindow.replyMessageId)
    && typeof candidate.updatedAt === "string";
}

function isRuntimeHighWater(value: unknown): value is RuntimeHighWater {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const candidate = value as Partial<RuntimeHighWater>;
  return typeof candidate.eventId === "string"
    && candidate.eventId.length > 0
    && Number.isSafeInteger(candidate.eventSeq)
    && (candidate.eventSeq ?? 0) > 0
    && (candidate.runId === undefined || typeof candidate.runId === "string" && candidate.runId.length > 0)
    && (candidate.turnId === undefined || typeof candidate.turnId === "string" && candidate.turnId.length > 0);
}

function isInterruptedTurnTerminal(value: unknown): value is InterruptedTurnTerminal {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<InterruptedTurnTerminal>;
  return (candidate.status === "blocked" || candidate.status === "incomplete")
    && typeof candidate.stopReason === "string"
    && Boolean(candidate.stopReason)
    && typeof candidate.summary === "string"
    && Boolean(candidate.summary)
    && (candidate.blockedReason === undefined || typeof candidate.blockedReason === "string")
    && (candidate.requiredAction === undefined || typeof candidate.requiredAction === "string");
}
