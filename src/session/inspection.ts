import { promises as fs } from "node:fs";
import path from "node:path";
import { listSessionCatalog, querySessionCatalogItems, type SessionCatalogQuery } from "./catalog.js";
import { readBoundSessionBytes, readSessionEvents } from "./events.js";
import { replaySessionEvents } from "./replay.js";
import { listAllSessionFiles, listSessionFileSnapshots, resolveSessionFile, sessionIdFromFile } from "./store.js";
import { openGlobalUsageProjection, usageFingerprintKey, type UsageProjection } from "./usageProjection.js";
import { scanUsageContributions, type UsageContribution } from "./usageScan.js";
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

export async function readSessionMessages(workspaceRoot: string, session: string, options: { offset: number; limit: number; full?: boolean; fromEnd?: boolean }) {
  const events = await readSessionEvents(await resolveSessionFile(workspaceRoot, session));
  const replay = replaySessionEvents(events, { includeCompactedMessages: true });
  const start = options.fromEnd ? Math.max(0, replay.messages.length - options.limit) : options.offset;
  const messages = replay.messages.slice(start, start + options.limit).map((message, offset) => ({
    id: replay.messageReferences[start + offset]!.id,
    index: start + offset,
    role: message.role,
    content: options.full ? redactSecrets(messageText(message)) : redactSecrets(messageText(message)).slice(0, 80),
    parts: options.full ? message.content : undefined
  }));
  const page = { sessionId: session, total: replay.messages.length, offset: start, messages,
    nextOffset: start + messages.length < replay.messages.length ? start + messages.length : null };
  return redactSensitiveValue(page) as typeof page;
}

const unicodeEscapeBytes = Buffer.from("\\u", "ascii");
const dottedCapitalIUtf8 = Buffer.from([0xc4, 0xb0]); // İ -> i + combining dot
const kelvinSignUtf8 = Buffer.from([0xe2, 0x84, 0xaa]); // K -> k

/** 仅当查询词不含 JSON 转义边界字符时，才能直接基于原始 JSONL 字节做零漏报预筛。 */
function isRawPreFilterSafeNeedle(needle: string): boolean {
  for (let i = 0; i < needle.length; i++) {
    const code = needle.charCodeAt(i);
    if (code < 0x20 || code === 0x22 || code === 0x2f || code === 0x5c) return false;
  }
  return true;
}

function isPureAscii(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) >= 0x80) return false;
  }
  return true;
}

function bufferContainsAsciiCaseInsensitive(haystack: Buffer, lowerNeedle: Buffer): boolean {
  const needleLen = lowerNeedle.length;
  const limit = haystack.length - needleLen;
  if (needleLen === 0) return true;
  if (limit < 0) return false;
  const firstLower = lowerNeedle[0]!;
  const firstUpper = firstLower >= 0x61 && firstLower <= 0x7a ? firstLower - 0x20 : firstLower;
  for (let i = 0; i <= limit; i++) {
    const b = haystack[i]!;
    if (b !== firstLower && b !== firstUpper) continue;
    let matched = true;
    for (let j = 1; j < needleLen; j++) {
      let c = haystack[i + j]!;
      if (c >= 0x41 && c <= 0x5a) c += 0x20;
      if (c !== lowerNeedle[j]) { matched = false; break; }
    }
    if (matched) return true;
  }
  return false;
}

function rawSessionBytesMayContainNeedle(bytes: Buffer, needle: string, asciiNeedleBytes?: Buffer): boolean {
  if (bytes.indexOf(unicodeEscapeBytes) !== -1) return true;
  if (asciiNeedleBytes) {
    if (bufferContainsAsciiCaseInsensitive(bytes, asciiNeedleBytes)) return true;
    // 罕见非 ASCII 大写字符折叠到 ASCII i/k 时保守放行到完整回放。
    if (needle.includes("i") && bytes.indexOf(dottedCapitalIUtf8) !== -1) return true;
    if (needle.includes("k") && bytes.indexOf(kelvinSignUtf8) !== -1) return true;
    return false;
  }
  return bytes.toString("utf8").toLocaleLowerCase().includes(needle);
}

export async function searchSessions(workspaceRoot: string, query: string, options: SessionCatalogQuery = {}) {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) throw new Error("Session search requires a query.");
  const [catalog, snapshots] = await Promise.all([
    listSessionCatalog(workspaceRoot),
    listSessionFileSnapshots(workspaceRoot)
  ]);
  const pathById = new Map<string, string>();
  for (const snapshot of snapshots) pathById.set(sessionIdFromFile(snapshot.fileName), snapshot.filePath);
  const canPreFilter = isRawPreFilterSafeNeedle(needle);
  const asciiNeedleBytes = canPreFilter && isPureAscii(needle) ? Buffer.from(needle, "ascii") : undefined;
  const results = await mapConcurrent(catalog, globalUsageScanConcurrency, async (item) => {
    const metadata = [item.id, item.title ?? "", ...(item.labels ?? [])].join("\n").toLocaleLowerCase();
    if (metadata.includes(needle)) return item;
    const filePath = pathById.get(item.id) ?? await resolveSessionFile(workspaceRoot, item.id);
    if (canPreFilter) {
      const { bytes } = await readBoundSessionBytes(filePath);
      if (!rawSessionBytesMayContainNeedle(bytes, needle, asciiNeedleBytes)) return undefined;
    }
    const events = await readSessionEvents(filePath);
    const replay = replaySessionEvents(events, { includeCompactedMessages: true });
    return replay.messages.some(message => (message.role === "user" || message.role === "assistant") && messageText(message).toLocaleLowerCase().includes(needle))
      ? item
      : undefined;
  });
  const matches = results.filter((item): item is NonNullable<typeof item> => item !== undefined);
  return redactSensitiveValue({ workspace: workspaceRoot, query, ...querySessionCatalogItems(matches, options) });
}

interface ScannedUsageFile {
  contributions: readonly UsageContribution[];
  /** 文件无法读取时的原因；这类文件整体不计入用量。 */
  unreadable?: string;
  /** 候选行里解析失败的行数；该文件不进入派生缓存，下次重新扫。 */
  damaged: number;
}
/**
 * 全局用量汇总。
 *
 * 旧实现串行读取每个 session 并完整校验所有事件，本地 2 GB 历史实测 11 秒且期间磁盘大半时间空转。
 * 现在分三步：并行遍历目录、并行按文件取用量贡献（未改动的文件直接命中派生缓存）、
 * 最后按文件顺序线性去重。去重顺序必须保持，否则同一运行事件在不同副本里的归属会变。
 */
export async function readGlobalUsage() {
  const files = await listAllSessionFiles();
  const projection = await openGlobalUsageProjection();
  // 大文件走单独的单槽队列，避免八个接近上限的原文缓冲区同时驻留。
  const readLarge = createConcurrencyLimiter(1);
  let scanned: ScannedUsageFile[];
  try {
    scanned = await mapConcurrent(files, globalUsageScanConcurrency, (file) => scanUsageFile(file, projection, readLarge));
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
  readLarge: ReturnType<typeof createConcurrencyLimiter>): Promise<ScannedUsageFile> {
  try {
    // 派生缓存键取 lstat 指纹；真正的读取仍会再做一次描述符与路径绑定校验。
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.nlink !== 1) return { contributions: [], unreadable: "not a single-link regular file", damaged: 0 };
    const cached = projection?.get(file, usageFingerprintKey(stat));
    if (cached) return { contributions: cached, damaged: 0 };
    const { bytes, fingerprint } = stat.size > maxSessionFileBytes / globalUsageScanConcurrency
      ? await readLarge(() => readBoundSessionBytes(file)) : await readBoundSessionBytes(file);
    const { contributions, invalidLines } = scanUsageContributions(bytes);
    if (!invalidLines) projection?.put(file, usageFingerprintKey(fingerprint), contributions);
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
