import { lstat, open, readFile, readdir, rename, writeFile, rm } from "node:fs/promises";
import { constants } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { globalAgentDir } from "../config/paths.js";
import { parseSessionEvents } from "./events.js";
import { listAllSessionFiles, sessionIdFromFile } from "./store.js";
import { withLocalFileWriteLock } from "../utils/localFileLock.js";
import { maxSessionFileBytes } from "./limits.js";
import { publicAssistantMessage } from "./publicMessage.js";
import { isQueuedMessageReceipt } from "./queuedMessages.js";
import { usageFingerprintKey } from "./usageProjection.js";

const generatedMarker = "<!-- biny:conversation-markdown -->\n";
export const conversationMirrorIntervalMs = 30 * 60 * 1_000;
/** 记录每个会话上次处理后的文件指纹，未变化的历史不再重读。只是派生缓存，缺失或损坏时全量重扫。 */
const mirrorStateFile = ".mirror-state.json";
/** 会话解析或 Markdown 渲染规则变化时递增，让已有副本重新生成。 */
const mirrorStateVersion = 1;
/** 会话 id 对应源文件与副本的指纹。副本为 null 表示没有可导出的消息，也没有副本文件。 */
type MirrorState = Map<string, readonly [source: string, target: string | null]>;

export interface MarkdownArchiveResult {
  directory: string;
  exported: number;
  removed: number;
  failed: Array<{ sessionId: string; error: string }>;
}

export async function archiveConversationMarkdown(agentDir = globalAgentDir()): Promise<MarkdownArchiveResult> {
  const directory = path.join(agentDir, "threads");
  return await withLocalFileWriteLock(directory, ".mirror.lock", async () => {
    const result: MarkdownArchiveResult = { directory, exported: 0, removed: 0, failed: [] };
    const statePath = path.join(directory, mirrorStateFile);
    const previous = await readMirrorState(statePath);
    const state: MirrorState = new Map();
    let stateChanged = false;
    const files = await listAllSessionFiles(agentDir);
    const ids = new Set<string>();
    const duplicates = new Set<string>();
    for (const file of files) {
      const id = sessionIdFromFile(file);
      if (ids.has(id)) duplicates.add(id);
      ids.add(id);
    }
    for (const file of files) {
      const id = sessionIdFromFile(file);
      try {
        if (duplicates.has(id)) throw new Error("Duplicate session id; refusing to overwrite another conversation.");
        const target = path.join(directory, `${id}.md`);
        const known = previous.get(id);
        if (known && await fileFingerprint(file) === known[0] && await fileFingerprint(target) === known[1]) {
          state.set(id, known);
          continue;
        }
        const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
        let text: string;
        let sourceFingerprint: string;
        try {
          const source = await handle.stat();
          if (!source.isFile() || source.nlink !== 1 || source.size > maxSessionFileBytes) throw new Error("Unsafe or oversized session file.");
          // 指纹取自读取之前。读取期间追加的内容会让下一次比对不一致，从而重新导出。
          sourceFingerprint = usageFingerprintKey(source);
          const bytes = Buffer.alloc(source.size);
          let offset = 0;
          while (offset < bytes.length) {
            const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
            if (!bytesRead) break;
            offset += bytesRead;
          }
          text = bytes.subarray(0, offset).toString("utf8");
        } finally { await handle.close(); }
        const events = parseSessionEvents(text.slice(0, text.lastIndexOf("\n") + 1));
        const messages = events.filter((event) => event.type === "user_message" || event.type === "assistant_message").filter((event) => !isQueuedMessageReceipt(event));
        const remember = async (): Promise<void> => {
          const targetFingerprint = await fileFingerprint(target);
          if (targetFingerprint === undefined) return;
          state.set(id, [sourceFingerprint, targetFingerprint]);
          stateChanged = true;
        };
        if (!messages.length) {
          if (await removeGeneratedFile(target)) result.removed += 1;
          await remember();
          continue;
        }
        const content = generatedMarker + [`# Conversation ${id}`, ...messages.map((event) => `## ${event.type === "user_message" ? "User" : "Assistant"} · ${event.time}\n\n${event.type === "assistant_message" ? publicAssistantMessage(event.content) : event.content}`)].join("\n\n") + "\n";
        const existing = await readExistingFile(target);
        if (existing !== undefined && !existing.startsWith(generatedMarker)) {
          throw new Error("Markdown target is not a generated conversation mirror; move the existing file before exporting.");
        }
        if (existing !== content) {
          await writeSnapshot(target, content);
          result.exported += 1;
        }
        await remember();
      } catch (error) {
        result.failed.push({ sessionId: id, error: error instanceof Error ? error.message : String(error) });
      }
    }
    for (const name of await readdir(directory)) {
      if (!name.endsWith(".md") || ids.has(name.slice(0, -3))) continue;
      try {
        if (await removeGeneratedFile(path.join(directory, name))) result.removed += 1;
      } catch (error) {
        result.failed.push({ sessionId: name.slice(0, -3), error: error instanceof Error ? error.message : String(error) });
      }
    }
    if (stateChanged || state.size !== previous.size) {
      await writeSnapshot(statePath, JSON.stringify({ version: mirrorStateVersion, sessions: [...state] }) + "\n");
    }
    await writeSnapshot(path.join(directory, ".mirror-status.json"), JSON.stringify({ ...result, updatedAt: new Date().toISOString() }) + "\n");
    return result;
  });
}

export class ConversationMarkdownMirror {
  private timer: ReturnType<typeof setInterval> | undefined;
  private pending: Promise<MarkdownArchiveResult> | undefined;
  private closed = false;
  private closing: Promise<void> | undefined;

  constructor(private readonly agentDir = globalAgentDir()) {}

  async start(): Promise<void> {
    if (this.closed || this.timer) return;
    this.timer = setInterval(() => { void this.refresh().catch(() => undefined); }, conversationMirrorIntervalMs);
    this.timer.unref();
    await this.refresh();
  }

  refresh(): Promise<MarkdownArchiveResult> {
    if (this.pending) return this.pending;
    const pending = archiveConversationMarkdown(this.agentDir).finally(() => { this.pending = undefined; });
    this.pending = pending;
    return pending;
  }

  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    const started = this.timer !== undefined;
    clearInterval(this.timer);
    this.timer = undefined;
    this.closing = (async () => {
      await this.pending?.catch(() => undefined);
      if (started) await this.refresh();
    })();
    return this.closing;
  }
}

async function readMirrorState(file: string): Promise<MirrorState> {
  try {
    const value = JSON.parse(await readExistingFile(file) ?? "") as { version?: unknown; sessions?: unknown };
    return value.version === mirrorStateVersion ? new Map(value.sessions as MirrorState) : new Map();
  } catch {
    return new Map();
  }
}

/** 不存在时返回 null，不是单链接普通文件时返回 undefined，后者不会与任何记录相等。 */
async function fileFingerprint(file: string): Promise<string | null | undefined> {
  try {
    const info = await lstat(file);
    return info.isFile() && info.nlink === 1 ? usageFingerprintKey(info) : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function readExistingFile(file: string): Promise<string | undefined> {
  try {
    const info = await lstat(file);
    if (!info.isFile() || info.nlink !== 1) throw new Error("Markdown target must be a single-link regular file.");
    return await readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function removeGeneratedFile(file: string): Promise<boolean> {
  if (!(await readExistingFile(file))?.startsWith(generatedMarker)) return false;
  await rm(file);
  return true;
}

async function writeSnapshot(target: string, content: string): Promise<void> {
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content, { mode: 0o600, flag: "wx" });
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}
