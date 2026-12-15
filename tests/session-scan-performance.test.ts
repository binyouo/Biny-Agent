import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { projectSessionsDir } from "../src/config/paths.js";
import { DateReferenceDetailService } from "../src/session/dateReferenceDetail.js";
import { readSessionEvents } from "../src/session/events.js";
import { readGlobalUsage } from "../src/session/inspection.js";
import { readSessionEventLines } from "../src/session/limits.js";
import { listAllSessionFiles } from "../src/session/store.js";
import { TemporalMemoryIndex } from "../src/session/temporalMemory.js";

const range = { startDate: "2026-10-03", endDate: "2026-10-04", timeZone: "UTC" };
const message = (content: string) => JSON.stringify({ type: "user_message", messageId: "m", content, time: "2026-10-03T00:00:00Z" }) + "\n";

test("日期详情只枚举目标项目，涵盖旧目录，编辑时只撤销对应来源的事实", async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "biny-scoped-date-")));
  const projects = ["a", "b", "alias"].map(id => ({ id, path: path.join(root, id) }));
  const directories = projects.map(project => projectSessionsDir(project.path, { env: { BINY_AGENT_DIR: root } }));
  const index = new TemporalMemoryIndex(root, { extractFacts: async source => [{
    title: "meeting", quote: source.text, state: "planned", eventDate: range.startDate, dueDate: null, completedDate: null
  }] });
  const service = new DateReferenceDetailService(root);
  try {
    const first = path.join(directories[0]!, "2026", "10", "03", "shared.jsonl");
    const other = path.join(directories[1]!, "shared.jsonl");
    for (const file of [first, other]) await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(first, message("first"));
    await fs.writeFile(other, message("other"));
    await fs.symlink(directories[1]!, directories[2]!, "dir");
    await fs.symlink(directories[1]!, path.join(directories[0]!, "link"), "dir");
    await index.refreshAll();
    const readdir = fs.readdir;
    const reads = new Set<string>();
    t.mock.method(fs, "readdir", (...args: Parameters<typeof fs.readdir>) => {
      reads.add(String(args[0]));
      return Reflect.apply(readdir, fs, args);
    });
    const selected = [projects[0]!, projects[2]!];
    const firstResult = await service.query(range, selected);
    assert.deepEqual(firstResult.conversations.map(hit => hit.quote), ["first"]);
    assert.deepEqual(firstResult.facts.map(hit => hit.quote), ["first"]);
    await fs.writeFile(first, message("updated"));
    assert.deepEqual((await service.query(range, selected)).facts, []);
    assert.deepEqual(index.queryFacts(range).facts.map(hit => hit.quote), ["other"]);
    assert.ok(reads.has(path.dirname(first)));
    assert.ok(!reads.has(path.join(root, "sessions")) && !reads.has(directories[1]!));
  } finally {
    t.mock.restoreAll();
    service.close();
    index.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("多层目录共享同一并发窗口，取消后等待在途读取", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "biny-walk-limit-"));
  const controller = new AbortController();
  const readdir = fs.readdir;
  let active = 0;
  let peak = 0;
  try {
    for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) {
      await fs.mkdir(path.join(root, "sessions", String(i), String(j)), { recursive: true });
    }
    t.mock.method(fs, "readdir", async (...args: Parameters<typeof fs.readdir>) => {
      active++;
      peak = Math.max(peak, active);
      try {
        if (path.relative(root, String(args[0])).split(path.sep).length === 3) {
          await new Promise<void>(resolve => setImmediate(resolve));
          controller.abort();
        }
        return await Reflect.apply(readdir, fs, args);
      } finally { active--; }
    });
    await assert.rejects(listAllSessionFiles(root, controller.signal), { name: "AbortError" });
    assert.equal(active, 0);
    assert.ok(peak <= 8);
  } finally {
    t.mock.restoreAll();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("普通会话定长读取不额外探测 EOF，读取中追加仍重试", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "biny-read-size-"));
  const file = path.join(root, "one.jsonl");
  const open = fs.open;
  let reads = 0;
  try {
    await fs.writeFile(file, message("a".repeat(256 * 1024)));
    t.mock.method(fs, "open", async (...args: Parameters<typeof fs.open>) => {
      const handle = await open(...args);
      if (args[0] === file) handle.read = new Proxy(handle.read, {
        async apply(target, receiver, parameters: unknown[]) {
          const result = await Reflect.apply(target, receiver, parameters);
          if (++reads === 1) await fs.appendFile(file, message("appended"));
          return result;
        }
      });
      return handle;
    });
    assert.equal((await readSessionEvents(file)).length, 2);
    assert.equal(reads, 2);
  } finally {
    t.mock.restoreAll();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("用量缓存损坏时从原文恢复，删除会话后回收记录", async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "biny-cache-repair-")));
  const previous = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = root;
  try {
    const directory = path.join(root, "sessions");
    await fs.mkdir(directory);
    const file = path.join(directory, "one.jsonl");
    await fs.writeFile(file, JSON.stringify({ type: "assistant_message", content: "x", usage: { totalTokens: 42 } }) + "\n");
    const initial = await readGlobalUsage();
    assert.equal(initial.summary.totalTokens, 42);
    const db = new DatabaseSync(path.join(root, ".usage-v2.sqlite"));
    try {
      db.prepare("UPDATE usage SET contributions = ?").run('[{"usage":[null]}]');
      assert.deepEqual(await readGlobalUsage(), initial);
      await fs.unlink(file);
      assert.equal((await readGlobalUsage()).summary.calls, 0);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM usage").get()?.n, 0);
    } finally { db.close(); }
  } finally {
    if (previous === undefined) delete process.env.BINY_AGENT_DIR;
    else process.env.BINY_AGENT_DIR = previous;
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("逐行读取保留跨块 UTF-8、空行、CRLF 和无换行结尾", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "biny-stream-lines-"));
  const file = path.join(root, "lines.jsonl");
  try {
    const lines = ["a".repeat(64 * 1024 - 2) + "🌏\n", "\n", "中文\r\n", "tail"];
    await fs.writeFile(file, lines.join(""));
    const handle = await fs.open(file, "r");
    try {
      const actual: string[] = [];
      for await (const line of readSessionEventLines(handle, (await handle.stat()).size)) actual.push(line);
      assert.deepEqual(actual, lines);
    } finally { await handle.close(); }
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
