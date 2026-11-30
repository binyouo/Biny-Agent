import { constants as fsConstants } from "node:fs";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { agentDir, ensureAgentDirs } from "./store.js";
import { redactSecrets, redactSensitiveValue, type SensitiveValueRedactionOptions } from "../utils/secrets.js";

const archiveVersion = 1;
const previewCharacters = 8_192;
const maxArchiveFileBytes = 64 * 1024 * 1024;
const maxRetainedArchives = 512;
const nonBlockingReadFlag = process.platform === "win32" || typeof fsConstants.O_NONBLOCK !== "number" ? 0 : fsConstants.O_NONBLOCK;
const archiveDirectory = path.posix.join(".biny", "tool-results");
const archiveNamePattern = /^tool-result-[0-9a-f]{64}\.json$/;

export interface ArchivedToolResult {
  archivePath: string;
  resultBytes: number;
}

export interface ArchiveToolResultOptions {
  workspaceRoot: string;
  sessionId: string;
  toolCallId: string;
  sequence: number;
  tool: string;
  result: unknown;
  output?: string;
}

export interface ToolResultArchiveEnvelope {
  version: number;
  archivedAt: string;
  sessionId: string;
  toolCallId: string;
  sequence: number;
  tool: string;
  output: string;
}

export function serializeToolResult(result: unknown, options: SensitiveValueRedactionOptions = {}): string {
  if (typeof result === "string") return options.context === "mcp-result" ? result : redactSecrets(result);
  try {
    return JSON.stringify(redactSensitiveValue(result, options), jsonReplacer) ?? "null";
  } catch {
    return options.context === "mcp-result" ? String(result) : redactSecrets(String(result));
  }
}

export async function archiveToolResult(options: ArchiveToolResultOptions): Promise<ArchivedToolResult> {
  const output = options.output ?? serializeToolResult(options.result);
  const archiveName = `tool-result-${archiveId(options)}.json`;
  const archivePath = path.posix.join(archiveDirectory, archiveName);
  await ensureAgentDirs(options.workspaceRoot);
  const targetPath = path.join(agentDir(options.workspaceRoot), "tool-results", archiveName);
  const payload = `${JSON.stringify({
    version: archiveVersion,
    archivedAt: new Date().toISOString(),
    sessionId: options.sessionId,
    toolCallId: options.toolCallId,
    sequence: options.sequence,
    tool: options.tool,
    output
  } satisfies ToolResultArchiveEnvelope)}\n`;
  const payloadBytes = Buffer.byteLength(payload, "utf8");
  if (payloadBytes > maxArchiveFileBytes) {
    throw new Error(`Archived tool result is ${String(payloadBytes)} bytes, exceeding the ${String(maxArchiveFileBytes)}-byte read limit.`);
  }
  try {
    await fs.writeFile(targetPath, payload, { encoding: "utf8", mode: 0o600, flag: "wx" });
  } catch (error) {
    if (!isExistingPathError(error)) throw error;
    const existing = await readToolResultArchive(options.workspaceRoot, archivePath);
    if (existing.version !== archiveVersion
      || existing.sessionId !== options.sessionId
      || existing.toolCallId !== options.toolCallId
      || existing.sequence !== options.sequence
      || existing.tool !== options.tool
      || existing.output !== output) {
      throw new Error("Existing tool result archive does not match the requested call and output.");
    }
  }
  await pruneToolResultArchives(options.workspaceRoot, maxRetainedArchives, archiveName);
  return { archivePath, resultBytes: Buffer.byteLength(output, "utf8") };
}

export function toolResultPreview(value: string, maxCharacters = previewCharacters): string {
  if (maxCharacters <= 0) return "";
  if (value.length <= maxCharacters) return value;
  const headLength = Math.floor(maxCharacters / 2);
  const tailLength = maxCharacters - headLength;
  const head = safePrefix(value, headLength);
  const tail = safeSuffix(value, tailLength);
  const omitted = Buffer.byteLength(value.slice(head.length, value.length - tail.length), "utf8");
  return `${head}\n… [${String(omitted)} bytes omitted] …\n${tail}`;
}

export function isToolResultArchiveReference(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const normalized = value.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  return normalized.startsWith(`${archiveDirectory}/`) && archiveNamePattern.test(normalized.slice(archiveDirectory.length + 1));
}

export function resolveToolResultArchivePath(workspaceRoot: string, archivePath: string): string {
  const normalized = archivePath.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  const relative = normalized.startsWith(`${archiveDirectory}/`) ? normalized : path.posix.join(archiveDirectory, normalized);
  const archiveName = path.posix.basename(relative);
  if (relative !== path.posix.join(archiveDirectory, archiveName) || !archiveNamePattern.test(archiveName)) {
    throw new Error(`Not an archived tool result reference: ${archivePath}`);
  }
  return path.join(agentDir(workspaceRoot), "tool-results", archiveName);
}

export async function readToolResultArchive(
  workspaceRoot: string,
  archivePath: string,
  signal?: AbortSignal
): Promise<ToolResultArchiveEnvelope> {
  signal?.throwIfAborted();
  const targetPath = resolveToolResultArchivePath(workspaceRoot, archivePath);
  const handle = await fs.open(targetPath, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | nonBlockingReadFlag);
  let content: string;
  try {
    const stats = await handle.stat({ bigint: false });
    if (!stats.isFile()) throw new Error(`Archived tool result is not a regular file: ${archivePath}`);
    assertArchiveFileSize(stats.size);
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    const readLimit = maxArchiveFileBytes + 1;
    while (totalBytes < readLimit) {
      signal?.throwIfAborted();
      const chunk = Buffer.allocUnsafe(Math.min(64 * 1024, readLimit - totalBytes));
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, totalBytes);
      signal?.throwIfAborted();
      if (bytesRead === 0) break;
      totalBytes += bytesRead;
      assertArchiveFileSize(totalBytes);
      chunks.push(bytesRead === chunk.length ? chunk : Buffer.from(chunk.subarray(0, bytesRead)));
    }
    assertArchiveFileSize((await handle.stat()).size);
    signal?.throwIfAborted();
    content = Buffer.concat(chunks, totalBytes).toString("utf8");
  } finally {
    await handle.close();
  }
  signal?.throwIfAborted();
  const parsed: unknown = JSON.parse(content);
  if (!isArchiveEnvelope(parsed)) throw new Error(`Archived tool result is malformed: ${archivePath}`);
  return parsed;
}

function assertArchiveFileSize(bytes: number): void {
  if (bytes > maxArchiveFileBytes) {
    throw new Error(`Archived tool result is ${String(bytes)} bytes, exceeding the ${String(maxArchiveFileBytes)}-byte read limit.`);
  }
}

export async function pruneToolResultArchives(workspaceRoot: string, retain = maxRetainedArchives, protectedArchiveName?: string): Promise<void> {
  const directory = path.join(agentDir(workspaceRoot), "tool-results");
  let entries: string[];
  try {
    entries = (await fs.readdir(directory, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && archiveNamePattern.test(entry.name))
      .map((entry) => entry.name);
  } catch {
    return;
  }
  if (entries.length <= retain) return;
  const aged = (await Promise.all(entries.map(async (name) => {
    try {
      return { name, modifiedMs: (await fs.stat(path.join(directory, name))).mtimeMs };
    } catch {
      return undefined;
    }
  }))).filter((entry): entry is { name: string; modifiedMs: number } => entry !== undefined);
  aged.sort((left, right) => right.modifiedMs - left.modifiedMs);
  const candidates = aged.filter((entry) => entry.name !== protectedArchiveName);
  const retainCandidates = candidates.length === aged.length ? retain : Math.max(0, retain - 1);
  await Promise.all(candidates.slice(retainCandidates).map(async (entry) => {
    await fs.rm(path.join(directory, entry.name), { force: true });
  }));
}

function archiveId(options: ArchiveToolResultOptions): string {
  return createHash("sha256")
    .update(options.sessionId)
    .update("\0")
    .update(options.toolCallId)
    .update("\0")
    .update(String(options.sequence))
    .digest("hex");
}

function isArchiveEnvelope(value: unknown): value is ToolResultArchiveEnvelope {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<ToolResultArchiveEnvelope>;
  return typeof candidate.output === "string" && typeof candidate.tool === "string" && typeof candidate.archivedAt === "string";
}

function isExistingPathError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST";
}

function jsonReplacer(_key: string, value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Error) return { name: value.name, message: value.message };
  return value;
}

function safePrefix(value: string, length: number): string {
  let end = Math.min(value.length, Math.max(0, length));
  if (end > 0 && isHighSurrogate(value.charCodeAt(end - 1))) end -= 1;
  return value.slice(0, end);
}

function safeSuffix(value: string, length: number): string {
  let start = Math.max(0, value.length - Math.max(0, length));
  if (start < value.length && isLowSurrogate(value.charCodeAt(start))) start += 1;
  return value.slice(start);
}

function isHighSurrogate(value: number): boolean {
  return value >= 0xd800 && value <= 0xdbff;
}

function isLowSurrogate(value: number): boolean {
  return value >= 0xdc00 && value <= 0xdfff;
}
