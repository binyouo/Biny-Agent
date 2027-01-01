import { promises as fs } from "node:fs";
import path from "node:path";
import { listSessionCatalog, querySessionCatalogItems, type SessionCatalogQuery } from "./catalog.js";
import { readBoundSessionBytes, readSessionEvents, type SessionFileRequest } from "./events.js";
import type { SessionMessageSlice } from "./locatedMessages.js";
import { replaySessionEvents } from "./replay.js";
import { listAllSessionFiles, readSessionFileOrCached, resolveSessionFile } from "./store.js";
import { openGlobalUsageProjection, usageFingerprintKey, type UsageProjection } from "./usageProjection.js";
import { scanUsageContributions, type UsageContribution, type UsageScanResult } from "./usageScan.js";
import { maxSessionFileBytes } from "./limits.js";
import { createConcurrencyLimiter, mapConcurrent } from "../utils/concurrency.js";
import { formatUsageSummary, summarizeUsage } from "../observability/usage.js";
import type { AgentMessage } from "../agent/core/types.js";
import type { SessionUsage } from "./recorder.js";
import { redactSecrets, redactSensitiveValue } from "../utils/secrets.js";

/** 本地磁盘 8 路已经能跑满顺序读带宽，再高只是抢描述符。 */
const globalUsageScanConcurrency = 8;

function messageText(message: AgentMessage): string {
  return typeof message.content === "string" ? message.content : message.content.flatMap(part => part.type === "text" ? [part.text] : []).join("\n");
}

export interface SessionMessagesOptions { offset: number; limit: number; full?: boolean; fromEnd?: boolean }

/** 由上层注入的另一种取页实现，必须与完整回放得到的页相同。返回 undefined 表示没有结果。 */
export type SessionMessagesReader = (request: SessionFileRequest & { page: SessionMessagesOptions }) => Promise<SessionMessageSlice | undefined>;

export async function readSessionMessages(workspaceRoot: string, session: string, options: SessionMessagesOptions, readPage?: SessionMessagesReader) {
  // 最多问一次 readPage，不占下面逐行读取的重试次数。没有结果、出错或者期间文件变了，都重新打开文件从头读，报错也只来自那里。
  const read = readPage && await readSessionFileOrCached(workspaceRoot, session, () => undefined,
    async (handle, filePath, { size }, storage) => ({ slice: await readPage({ handle, filePath, size, storage, page: options }) }), 1).catch(() => undefined);
  if (read?.value.slice) return sessionMessagesPage(session, options, read.value.slice);
  const events = await readSessionEvents(await resolveSessionFile(workspaceRoot, session));
  const replay = replaySessionEvents(events, { includeCompactedMessages: true });
  const start = pageStart(replay.messages.length, options);
  return sessionMessagesPage(session, options, { total: replay.messages.length,
    messages: replay.messages.slice(start, start + options.limit).map((message, offset) => ({ id: replay.messageReferences[start + offset]!.id, message })) });
}

export function pageStart(total: number, options: Pick<SessionMessagesOptions, "offset" | "limit" | "fromEnd">): number {
  return options.fromEnd ? Math.max(0, total - options.limit) : options.offset;
}

/** 由页内的消息得到输出：取文字、脱敏、截断。 */
export function sessionMessagesPage(session: string, options: SessionMessagesOptions, { total, messages: paged }: SessionMessageSlice) {
  const start = pageStart(total, options);
  const messages = paged.map(({ id, message }, offset) => ({
    id,
    index: start + offset,
    role: message.role,
    content: options.full ? redactSecrets(messageText(message)) : redactSecrets(messageText(message)).slice(0, 80),
    parts: options.full ? message.content : undefined
  }));
  const page = { sessionId: session, total, offset: start, messages,
    nextOffset: start + messages.length < total ? start + messages.length : null };
  return redactSensitiveValue(page) as typeof page;
}

export async function searchSessions(workspaceRoot: string, query: string, options: SessionCatalogQuery = {}) {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) throw new Error("Session search requires a query.");
  const matches = [];
  for (const item of await listSessionCatalog(workspaceRoot)) {
    const metadata = [item.id, item.title ?? "", ...(item.labels ?? [])].join("\n").toLocaleLowerCase();
    if (metadata.includes(needle)) { matches.push(item); continue; }
    const events = await readSessionEvents(await resolveSessionFile(workspaceRoot, item.id));
    const replay = replaySessionEvents(events, { includeCompactedMessages: true });
    if (replay.messages.some(message => (message.role === "user" || message.role === "assistant") && messageText(message).toLocaleLowerCase().includes(needle))) matches.push(item);
  }
  return redactSensitiveValue({ workspace: workspaceRoot, query, ...querySessionCatalogItems(matches, options) });
}

interface ScannedUsageFile {
  contributions: readonly UsageContribution[];
  /** 文件无法读取时的原因；这类文件整体不计入用量。 */
  unreadable?: string;
  /** 候选行里解析失败的行数；该文件不进入派生缓存，下次重新扫。 */
  damaged: number;
}

export type UsageScanner = (bytes: Buffer) => UsageScanResult | Promise<UsageScanResult>;
/**
 * 全局用量汇总。
 *
 * 旧实现串行读取每个 session 并完整校验所有事件，本地 2 GB 历史实测 11 秒且期间磁盘大半时间空转。
 * 现在分三步：并行遍历目录、并行按文件取用量贡献（未改动的文件直接命中派生缓存）、
 * 最后按文件顺序线性去重。去重顺序必须保持，否则同一运行事件在不同副本里的归属会变。
 *
 * 上层可以注入另一种扫描实现。它的结果不写入派生缓存，停用后不会继续读到它算出的值。
 */
export async function readGlobalUsage(scan?: UsageScanner) {
  const files = await listAllSessionFiles();
  const projection = await openGlobalUsageProjection();
  // 大文件走单独的单槽队列，避免八个接近上限的原文缓冲区同时驻留。
  const readLarge = createConcurrencyLimiter(1);
  let scanned: ScannedUsageFile[];
  try {
    scanned = await mapConcurrent(files, globalUsageScanConcurrency, (file) => scanUsageFile(file, projection, readLarge, scan));
  } finally {
    projection?.close();
  }
  const seen = new Set<string>();
  const records: SessionUsage[] = [];
  const skipped: Array<{ file: string; reason: string }> = [];
  let damagedFiles = 0;
  for (const [index, file] of scanned.entries()) {
    if (file.unreadable !== undefined) { skipped.push({ file: path.basename(files[index] ?? ""), reason: file.unreadable }); continue; }
    if (file.damaged) damagedFiles += 1;
    for (const contribution of file.contributions) {
      if (contribution.eventId !== undefined) {
        if (seen.has(contribution.eventId)) continue;
        seen.add(contribution.eventId);
      }
      for (const usage of contribution.usage) records.push(usage);
    }
  }
  records.sort((left, right) => (left.time ?? "").localeCompare(right.time ?? ""));
  const summary = summarizeUsage(records);
  const report = records.length ? formatUsageSummary(summary) : "Usage\n\nNo model calls recorded in local workspaces.";
  return { scope: "global", sessions: files.length, summary, skippedFiles: skipped.length, damagedFiles,
    report: withScanNotices(report, skipped, damagedFiles) };
}

async function scanUsageFile(file: string, projection: UsageProjection | undefined,
  readLarge: ReturnType<typeof createConcurrencyLimiter>, scan?: UsageScanner): Promise<ScannedUsageFile> {
  try {
    // 派生缓存键取 lstat 指纹；真正的读取仍会再做一次描述符与路径绑定校验。
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.nlink !== 1) return { contributions: [], unreadable: "not a single-link regular file", damaged: 0 };
    const cached = projection?.get(file, usageFingerprintKey(stat));
    if (cached) return { contributions: cached, damaged: 0 };
    const { bytes, fingerprint } = stat.size > maxSessionFileBytes / globalUsageScanConcurrency
      ? await readLarge(() => readBoundSessionBytes(file)) : await readBoundSessionBytes(file);
    const { contributions, invalidLines } = scan ? await scan(bytes) : scanUsageContributions(bytes);
    if (!invalidLines && !scan) projection?.put(file, usageFingerprintKey(fingerprint), contributions);
    return { contributions, damaged: invalidLines };
  } catch (error) {
    return { contributions: [], unreadable: error instanceof Error ? error.message : String(error), damaged: 0 };
  }
}

/** 单个文件读不出来或只有部分行可解析时，报告要说出来，不能静默少算。 */
function withScanNotices(report: string, skipped: ReadonlyArray<{ file: string; reason: string }>, damagedFiles: number): string {
  const notices: string[] = [];
  if (skipped.length) {
    notices.push(`${String(skipped.length)} session file(s) could not be read and were skipped:`);
    // 只列前几个：完整清单对汇总没有用，用户需要的是能去核对的那几个文件名和原因。
    for (const { file, reason } of skipped.slice(0, 5)) notices.push(`  - ${file}: ${reason}`);
    if (skipped.length > 5) notices.push(`  - and ${String(skipped.length - 5)} more`);
  }
  if (damagedFiles) notices.push(`${String(damagedFiles)} session file(s) had unreadable usage lines and were counted partially.`);
  return notices.length ? `${report}\n\n${notices.join("\n")}` : report;
}
