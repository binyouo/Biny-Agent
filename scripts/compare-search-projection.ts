/**
 * 核对 search.project：对会话 JSONL 文件分批算出 TypeScript 和 Go 两份搜索索引内容并比较。
 * 只比较，不写入：不打开任何数据库，不修改会话文件，输出里只有数量和错误码，没有会话内容和文件名。
 *
 *   node --import tsx scripts/compare-search-projection.ts [--binary <biny-server>] <文件或目录>...
 *
 * 目录会递归查找 *.jsonl。没有 --binary 时用 BINY_GO_SERVER，再没有就用 out/native/biny-server。
 * 有不一致的批时退出码为 1。
 */
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { GoBackendClient } from "../src/runtime/goBackend/client.js";
import { GoBackendError } from "../src/runtime/goBackend/protocol.js";
import { sessionSearchBatchBytes, sessionSearchBatchEvents } from "../src/session/searchIndexStore.js";
import { projectSessionSearchBatch } from "../src/session/searchProjection.js";

/** 超过这个大小的批不发给 Go，与索引接入时的上限相同。 */
const maxGoBatchBytes = 4 * 1024 * 1024;

const args = process.argv.slice(2);
let binaryPath = process.env.BINY_GO_SERVER ?? fileURLToPath(new URL(`../out/native/biny-server${process.platform === "win32" ? ".exe" : ""}`, import.meta.url));
const targets: string[] = [];
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === "--binary" && args[index + 1]) binaryPath = args[index += 1]!;
  else if (args[index]!.startsWith("--")) throw new Error(`Unknown option: ${args[index]!}`);
  else targets.push(args[index]!);
}
if (!targets.length) throw new Error("Usage: node --import tsx scripts/compare-search-projection.ts [--binary <biny-server>] <file-or-directory>...");

async function sessionFiles(target: string): Promise<string[]> {
  if (!(await stat(target)).isDirectory()) return [target];
  const files: string[] = [];
  for (const entry of (await readdir(target, { withFileTypes: true })).sort((left, right) => left.name < right.name ? -1 : 1)) {
    const child = path.join(target, entry.name);
    if (entry.isDirectory()) files.push(...await sessionFiles(child));
    else if (entry.isFile() && entry.name.endsWith(".jsonl")) files.push(child);
  }
  return files;
}

/** 与索引相同的分批：只取完整的行，满 128 行或 256 KiB 结束一批。 */
function* batchesOf(bytes: Buffer): Generator<{ bytes: Buffer; lines: number }> {
  let start = 0;
  let end = 0;
  let lines = 0;
  for (let newline = bytes.indexOf(0x0a); newline !== -1; newline = bytes.indexOf(0x0a, end)) {
    lines += 1;
    end = newline + 1;
    if (lines >= sessionSearchBatchEvents || end - start >= sessionSearchBatchBytes) {
      yield { bytes: bytes.subarray(start, end), lines };
      start = end;
      lines = 0;
    }
  }
  if (lines) yield { bytes: bytes.subarray(start, end), lines };
}

/** 键排序后的 JSON 文字。两份结果的文字相同，才算每个字段的值和有无都相同。 */
const canonical = (value: unknown) => JSON.stringify(value, (_key, item: unknown) => typeof item === "object" && item !== null && !Array.isArray(item)
  ? Object.fromEntries(Object.entries(item).sort(([left], [right]) => left < right ? -1 : 1)) : item);

const summary = { files: 0, batches: 0, lines: 0, rows: 0, notSentOverLimit: 0, goAccepted: 0, goRefused: 0, goRefusedByReason: {} as Record<string, number>, mismatched: 0 };
const client = new GoBackendClient({ binaryPath: path.resolve(binaryPath), clientVersion: "compare-search-projection" });
try {
  for (const target of targets) {
    for (const file of await sessionFiles(path.resolve(target))) {
      summary.files += 1;
      for (const batch of batchesOf(await readFile(file))) {
        summary.batches += 1;
        summary.lines += batch.lines;
        const expected = projectSessionSearchBatch(batch.bytes);
        summary.rows += expected.rows.length;
        if (batch.bytes.length > maxGoBatchBytes) { summary.notSentOverLimit += 1; continue; }
        try {
          const actual = await client.request("search.project", { contentBase64: batch.bytes.toString("base64") }, { timeoutMs: 30_000 });
          summary.goAccepted += 1;
          if (canonical(actual) !== canonical(expected)) summary.mismatched += 1;
        } catch (error) {
          // 拒绝这一批的错误码逐个计数；连接本身的失败不是比较结果，直接报错退出。
          if (!(error instanceof GoBackendError) || !(error.reason.startsWith("unsupported_") || error.reason === "frame_too_large")) throw error;
          summary.goRefused += 1;
          summary.goRefusedByReason[error.reason] = (summary.goRefusedByReason[error.reason] ?? 0) + 1;
        }
      }
    }
  }
} catch (error) {
  // 错误文字里可能有路径或内容，只打印错误码。
  console.error(`Comparison stopped: ${error instanceof GoBackendError ? error.reason : error instanceof Error ? error.name : "error"}${error instanceof Error && "code" in error ? ` ${String(error.code)}` : ""}`);
  process.exitCode = 2;
} finally {
  await client.close().catch(() => undefined);
}
console.log(JSON.stringify(summary, null, 2));
if (summary.mismatched && !process.exitCode) process.exitCode = 1;
