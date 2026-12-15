/**
 * 全局用量扫描基准。
 *
 * 对比三条路径：旧口径（串行读每个 session、完整 Zod 校验后取用量）、新的冷启动扫描（并行读取 +
 * 字节级筛选 + 建立派生缓存）、以及缓存命中后的重复运行。三者必须给出同一份汇总。
 *
 * Run with `node --import tsx benchmarks/global-usage-scan.ts [files] [eventsPerFile]`.
 * No network or model access; all data is generated in a temporary agent directory.
 */
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { readSessionEvents } from "../src/session/events.js";
import { readGlobalUsage } from "../src/session/inspection.js";
import { sessionUsage } from "../src/session/replay.js";
import { listAllSessionFiles } from "../src/session/store.js";
import { summarizeUsage } from "../src/observability/usage.js";

const fileCount = Number(process.argv[2] ?? 600);
const eventsPerFile = Number(process.argv[3] ?? 30);
/** 每个文件里大块的无关内容，用来模拟真实历史中消息正文和工具结果占绝大多数字节的分布。 */
const filler = "tool output line ".repeat(180);

function sessionEvents(index: number): unknown[] {
  const events: unknown[] = [];
  for (let step = 0; step < eventsPerFile; step += 1) {
    const eventSeq = step + 1;
    const eventId = `file-${String(index)}-event-${String(eventSeq)}`;
    if (step % 7 === 3) {
      events.push({ type: "assistant_message", content: filler, eventSeq,
        usage: { inputTokens: 1000 + step, outputTokens: 200, totalTokens: 1200 + step, time: `2026-01-01T00:00:${String(index % 60).padStart(2, "0")}.000Z` },
        runtime: { eventId, eventSeq } });
    } else if (step % 11 === 5) {
      events.push({ type: "user_message", content: filler, eventSeq,
        preparationUsage: [{ inputTokens: 50, outputTokens: 5, totalTokens: 55 }], runtime: { eventId, eventSeq } });
    } else {
      events.push({ type: "tool_result", tool: "Bash", result: filler, runtime: { eventId, eventSeq } });
    }
  }
  return events;
}

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "biny-usage-benchmark-"));
const root = await fs.realpath(directory);
process.env.BINY_AGENT_DIR = root;
try {
  let totalBytes = 0;
  for (let index = 0; index < fileCount; index += 1) {
    const workspace = path.join(root, "sessions", `workspace-${String(index).padStart(4, "0")}`);
    await fs.mkdir(workspace, { recursive: true });
    const body = `${sessionEvents(index).map((event) => JSON.stringify(event)).join("\n")}\n`;
    totalBytes += Buffer.byteLength(body, "utf8");
    await fs.writeFile(path.join(workspace, `session-${String(index)}.jsonl`), body);
  }

  const files = await listAllSessionFiles();
  const legacy = async () => {
    const records = [];
    const seen = new Set<string>();
    for (const file of files) {
      const events = (await readSessionEvents(file)).filter((event) => {
        if (!event.runtime) return true;
        if (seen.has(event.runtime.eventId)) return false;
        seen.add(event.runtime.eventId);
        return true;
      });
      records.push(...sessionUsage(events));
    }
    return records.sort((left, right) => (left.time ?? "").localeCompare(right.time ?? ""));
  };

  const time = async <T>(run: () => Promise<T>): Promise<{ milliseconds: number; value: T }> => {
    const started = performance.now();
    const value = await run();
    return { milliseconds: performance.now() - started, value };
  };

  const legacyRuns: number[] = [];
  let expected: ReturnType<typeof summarizeUsage> | undefined;
  for (let sample = 0; sample < 3; sample += 1) {
    const measured = await time(legacy);
    legacyRuns.push(measured.milliseconds);
    expected ??= summarizeUsage(measured.value);
  }

  // 冷启动：派生缓存还不存在。
  await fs.rm(path.join(root, ".usage-v2.sqlite"), { force: true });
  const cold = await time(readGlobalUsage);
  assert.deepEqual(cold.value.summary, expected, "cold scan must match the full-parse result");

  const warmRuns: number[] = [];
  for (let sample = 0; sample < 5; sample += 1) {
    const measured = await time(readGlobalUsage);
    assert.deepEqual(measured.value.summary, expected, "warm scan must match the full-parse result");
    warmRuns.push(measured.milliseconds);
  }

  const median = (values: number[]): number => [...values].sort((left, right) => left - right)[Math.floor(values.length / 2)] ?? Number.NaN;
  const legacyMedian = median(legacyRuns);
  const warmMedian = median(warmRuns);
  console.log(JSON.stringify({
    node: process.version,
    files: files.length,
    megabytes: Number((totalBytes / (1024 * 1024)).toFixed(1)),
    calls: expected?.calls,
    legacyMs: Number(legacyMedian.toFixed(1)),
    coldMs: Number(cold.milliseconds.toFixed(1)),
    warmMs: Number(warmMedian.toFixed(1)),
    coldSpeedup: Number((legacyMedian / cold.milliseconds).toFixed(2)),
    warmSpeedup: Number((legacyMedian / warmMedian).toFixed(2))
  }, null, 2));
} finally {
  await fs.rm(root, { recursive: true, force: true });
}
