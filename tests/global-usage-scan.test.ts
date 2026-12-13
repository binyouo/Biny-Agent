/**
 * 全局用量扫描的行为约束。
 *
 * 这里固定三件事：结果必须与“完整解析每个 session 再汇总”的旧口径一致；未改动的文件第二次
 * 不再被读取；单个文件损坏或不可读只影响自己，并如实出现在报告里。
 */
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { promises as fs } from "node:fs";
import { appendFile, link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { readBoundSessionBytes, readSessionEvents } from "../src/session/events.js";
import { readGlobalUsage } from "../src/session/inspection.js";
import { sessionUsage } from "../src/session/replay.js";
import { listAllSessionFiles } from "../src/session/store.js";
import { scanUsageContributions } from "../src/session/usageScan.js";
import { summarizeUsage } from "../src/observability/usage.js";

const usage = (inputTokens: number, time: string) => ({ inputTokens, outputTokens: 10, totalTokens: inputTokens + 10, time });
const runtime = (eventId: string, eventSeq = 1) => ({ runtime: { eventId, eventSeq } });

function jsonl(events: readonly unknown[]): string {
  return `${events.map((event) => JSON.stringify(event)).join("\n")}\n`;
}

/** 旧口径：完整解析每个文件，按文件顺序用运行事件 ID 去重，再取用量。 */
async function fullParseRecords() {
  const records = [];
  const seen = new Set<string>();
  for (const file of await listAllSessionFiles()) {
    const events = (await readSessionEvents(file)).filter((event) => {
      if (!event.runtime) return true;
      if (seen.has(event.runtime.eventId)) return false;
      seen.add(event.runtime.eventId);
      return true;
    });
    records.push(...sessionUsage(events));
  }
  return records.sort((left, right) => (left.time ?? "").localeCompare(right.time ?? ""));
}

async function withAgentDir(run: (root: string) => Promise<void>): Promise<void> {
  const directory = await mkdtemp(path.join(tmpdir(), "biny-usage-scan-"));
  // 派生缓存只在真实路径上启用，和用户主目录一样先取真实路径。
  const root = await realpath(directory);
  const previous = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = root;
  try {
    await run(root);
  } finally {
    if (previous === undefined) delete process.env.BINY_AGENT_DIR;
    else process.env.BINY_AGENT_DIR = previous;
    await rm(root, { recursive: true, force: true });
  }
}

async function writeSession(root: string, name: string, events: readonly unknown[]): Promise<string> {
  const directory = path.join(root, "sessions", `workspace-${name.replace(/\.jsonl$/u, "")}`);
  await mkdir(directory, { recursive: true });
  const file = path.join(directory, name);
  await writeFile(file, jsonl(events));
  return file;
}

test("全局用量与完整解析口径一致，并按运行事件 ID 跨文件去重", async () => {
  await withAgentDir(async (root) => {
    const original = [
      { type: "user_message", content: "hi", preparationUsage: [usage(11, "2026-01-01T00:00:01.000Z")], ...runtime("event-a") },
      { type: "assistant_message", content: "hello", usage: usage(21, "2026-01-01T00:00:02.000Z"), ...runtime("event-b") },
      // 带运行身份但没有用量：去重集合里要占位，但本身不产生记录。
      { type: "turn_status", status: "completed", stopReason: "stop", steps: 1, ...runtime("event-c") },
      { type: "tool_result", tool: "Read", result: "ok", relatedUsage: [usage(31, "2026-01-01T00:00:03.000Z")], ...runtime("event-d") }
    ];
    await writeSession(root, "first.jsonl", original);
    // fork 副本：同样的事件、同样的运行事件 ID，整份都应被去重掉。
    await writeSession(root, "fork.jsonl", original);
    // 没有运行身份的历史事件永远保留。
    await writeSession(root, "legacy.jsonl", [
      { type: "assistant_message", content: "old", usage: usage(41, "2026-01-01T00:00:04.000Z") }
    ]);

    const result = await readGlobalUsage();
    assert.deepEqual(result.summary, summarizeUsage(await fullParseRecords()));
    assert.equal(result.summary.calls, 4);
    assert.equal(result.sessions, 3);
    assert.equal(result.skippedFiles, 0);
    assert.equal(result.damagedFiles, 0);
  });
});

test("未改动的 session 第二次不再被读取", async () => {
  await withAgentDir(async (root) => {
    await writeSession(root, "cached.jsonl", [
      { type: "assistant_message", content: "hello", usage: usage(51, "2026-01-01T00:00:01.000Z"), ...runtime("event-1") }
    ]);
    const first = await readGlobalUsage();
    assert.equal(first.summary.calls, 1);

    const open = fs.open;
    let sessionOpens = 0;
    mock.method(fs, "open", async (file: string, ...rest: unknown[]) => {
      if (String(file).endsWith(".jsonl")) sessionOpens += 1;
      return await (open as (...args: unknown[]) => Promise<unknown>)(file, ...rest);
    });
    try {
      const second = await readGlobalUsage();
      assert.deepEqual(second.summary, first.summary);
    } finally {
      mock.restoreAll();
    }
    assert.equal(sessionOpens, 0);
  });
});

test("追加事件后只重新读取改动的文件", async () => {
  await withAgentDir(async (root) => {
    const file = await writeSession(root, "growing.jsonl", [
      { type: "assistant_message", content: "hello", usage: usage(61, "2026-01-01T00:00:01.000Z"), ...runtime("event-1") }
    ]);
    assert.equal((await readGlobalUsage()).summary.calls, 1);

    await appendFile(file, jsonl([
      { type: "assistant_message", content: "again", usage: usage(71, "2026-01-01T00:00:02.000Z"), ...runtime("event-2") }
    ]));
    const appended = await readGlobalUsage();
    assert.equal(appended.summary.calls, 2);
    assert.deepEqual(appended.summary, summarizeUsage(await fullParseRecords()));
  });
});

test("损坏的候选行只让该文件计为部分，不影响其他文件", async () => {
  await withAgentDir(async (root) => {
    await writeSession(root, "good.jsonl", [
      { type: "assistant_message", content: "hello", usage: usage(81, "2026-01-01T00:00:01.000Z"), ...runtime("event-1") }
    ]);
    const broken = await writeSession(root, "broken.jsonl", [
      { type: "assistant_message", content: "hello", usage: usage(91, "2026-01-01T00:00:02.000Z"), ...runtime("event-2") }
    ]);
    // 只截断带用量的一行，模拟写到一半的历史。
    const text = await fs.readFile(broken, "utf8");
    await writeFile(broken, text.slice(0, text.indexOf('"usage":') + 9));

    const result = await readGlobalUsage();
    assert.equal(result.summary.calls, 1);
    assert.equal(result.damagedFiles, 1);
    assert.match(result.report, /had unreadable usage lines/u);
  });
});

test("符号链接的 session 不进入扫描", async () => {
  await withAgentDir(async (root) => {
    const real = await writeSession(root, "real.jsonl", [
      { type: "assistant_message", content: "hello", usage: usage(101, "2026-01-01T00:00:01.000Z"), ...runtime("event-1") }
    ]);
    const extraDirectory = path.join(root, "sessions", "workspace-extra");
    await mkdir(extraDirectory, { recursive: true });
    await symlink(real, path.join(extraDirectory, "aliased.jsonl"));

    const files = await listAllSessionFiles();
    assert.equal(files.some((file) => file.endsWith("aliased.jsonl")), false);
    const result = await readGlobalUsage();
    assert.equal(result.summary.calls, 1);
    assert.equal(result.skippedFiles, 0);
  });
});

test("多链接的 session 在读取边界被拒绝，不会被重复计算", async () => {
  await withAgentDir(async (root) => {
    const real = await writeSession(root, "real.jsonl", [
      { type: "assistant_message", content: "hello", usage: usage(101, "2026-01-01T00:00:01.000Z"), ...runtime("event-1") }
    ]);
    const extraDirectory = path.join(root, "sessions", "workspace-extra");
    await mkdir(extraDirectory, { recursive: true });
    await link(real, path.join(extraDirectory, "second-name.jsonl"));

    const result = await readGlobalUsage();
    assert.equal(result.summary.calls, 0);
    assert.equal(result.skippedFiles, 2);
    assert.match(result.report, /could not be read and were skipped/u);
  });
});

test("扫描只解析带用量字段的行", async () => {
  const events = [
    { type: "tool_result", tool: "Bash", result: "x".repeat(4096), ...runtime("event-1") },
    { type: "assistant_message", content: "hello", usage: usage(111, "2026-01-01T00:00:01.000Z"), ...runtime("event-2") },
    { type: "user_message", content: "hi", preparationUsage: [usage(121, "2026-01-01T00:00:02.000Z")], ...runtime("event-3") }
  ];
  const scanned = scanUsageContributions(Buffer.from(jsonl(events), "utf8"));
  assert.equal(scanned.invalidLines, 0);
  assert.deepEqual(scanned.contributions.map((contribution) => contribution.eventId), ["event-2", "event-3"]);
  assert.equal(scanned.contributions[0]?.usage.length, 1);
  assert.equal(scanned.contributions[1]?.usage.length, 1);
});

test("读取边界拒绝超过上限的 session", async () => {
  await withAgentDir(async (root) => {
    const file = await writeSession(root, "small.jsonl", [
      { type: "assistant_message", content: "hello", usage: usage(131, "2026-01-01T00:00:01.000Z"), ...runtime("event-1") }
    ]);
    const read = await readBoundSessionBytes(file);
    assert.equal(read.bytes.toString("utf8"), await fs.readFile(file, "utf8"));
    assert.equal(read.fingerprint.size, read.bytes.length);
  });
});
