import assert from "node:assert/strict";
import fs, { appendFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { mock, test } from "node:test";
import { archiveConversationMarkdown } from "../src/session/markdownArchive.js";

const line = (content: string): string => JSON.stringify({ type: "user_message", content, time: "2026-12-22T10:00:00Z" }) + "\n";

async function fixture(run: (paths: { root: string; sessions: string; threads: string; state: string }) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-archive-incremental-"));
  const sessions = path.join(root, "sessions", "project"), threads = path.join(root, "threads");
  try {
    await mkdir(sessions, { recursive: true });
    await run({ root, sessions, threads, state: path.join(threads, ".mirror-state.json") });
  } finally { await rm(root, { recursive: true, force: true }); }
}

/** 记录运行期间打开过的会话文件，用来确认历史没有被重读。 */
async function openedSessions(run: () => Promise<void>): Promise<string[]> {
  const spy = mock.method(fs, "open");
  syncBuiltinESMExports();
  try {
    await run();
    return spy.mock.calls.map((call) => path.basename(String(call.arguments[0]))).filter((name) => name.endsWith(".jsonl")).sort();
  } finally {
    spy.mock.restore();
    syncBuiltinESMExports();
  }
}

test("unchanged sessions are not read again, while changed ones still export", async () => {
  await fixture(async ({ root, sessions, threads }) => {
    const active = path.join(sessions, "active.jsonl");
    await writeFile(path.join(sessions, "idle.jsonl"), line("历史会话"));
    await writeFile(path.join(sessions, "empty.jsonl"), "");
    await writeFile(active, line("第一条"));
    assert.deepEqual(await openedSessions(async () => { assert.equal((await archiveConversationMarkdown(root)).exported, 2); }),
      ["active.jsonl", "empty.jsonl", "idle.jsonl"]);
    assert.deepEqual(await openedSessions(async () => { assert.equal((await archiveConversationMarkdown(root)).exported, 0); }), []);

    const before = await stat(path.join(threads, "idle.md"));
    await appendFile(active, line("第二条"));
    assert.deepEqual(await openedSessions(async () => {
      const result = await archiveConversationMarkdown(root);
      assert.equal(result.exported, 1);
      assert.deepEqual(result.failed, []);
    }), ["active.jsonl"]);
    assert.match(await readFile(path.join(threads, "active.md"), "utf8"), /第二条/u);
    assert.equal((await stat(path.join(threads, "idle.md"))).mtimeMs, before.mtimeMs);
  });
});

test("a deleted or edited mirror is restored even when its session did not change", async () => {
  await fixture(async ({ root, sessions, threads }) => {
    const target = path.join(threads, "chat.md");
    await writeFile(path.join(sessions, "chat.jsonl"), line("原文"));
    await archiveConversationMarkdown(root);
    const original = await readFile(target, "utf8");
    await rm(target);
    assert.equal((await archiveConversationMarkdown(root)).exported, 1);
    assert.equal(await readFile(target, "utf8"), original);
    await appendFile(target, "外部改动\n");
    assert.equal((await archiveConversationMarkdown(root)).exported, 1);
    assert.equal(await readFile(target, "utf8"), original);
  });
});

test("a session that lost its messages drops its mirror, and gaining one exports it", async () => {
  await fixture(async ({ root, sessions, threads }) => {
    const source = path.join(sessions, "chat.jsonl"), target = path.join(threads, "chat.md");
    await writeFile(source, "");
    await archiveConversationMarkdown(root);
    await archiveConversationMarkdown(root);
    await assert.rejects(stat(target), { code: "ENOENT" });
    await writeFile(source, line("后来才有的消息"));
    assert.equal((await archiveConversationMarkdown(root)).exported, 1);
    await writeFile(source, "");
    assert.equal((await archiveConversationMarkdown(root)).removed, 1);
    await assert.rejects(stat(target), { code: "ENOENT" });
  });
});

test("a missing, damaged or outdated state falls back to a full scan", async () => {
  await fixture(async ({ root, sessions, threads, state }) => {
    const target = path.join(threads, "chat.md");
    await writeFile(path.join(sessions, "chat.jsonl"), line("原文"));
    await archiveConversationMarkdown(root);
    const original = await readFile(target, "utf8"), saved = await readFile(state, "utf8");
    for (const damaged of [undefined, "", "{", "null", '{"version":1}', '{"version":1,"sessions":[1]}', saved.replace('"version":1', '"version":0')]) {
      if (damaged === undefined) await rm(state); else await writeFile(state, damaged);
      assert.deepEqual((await archiveConversationMarkdown(root)).failed, []);
      assert.equal(await readFile(target, "utf8"), original);
      assert.equal(await readFile(state, "utf8"), saved, `state is rebuilt from ${JSON.stringify(damaged)}`);
    }
    await rm(path.join(sessions, "chat.jsonl"));
    assert.equal((await archiveConversationMarkdown(root)).removed, 1);
    assert.deepEqual((JSON.parse(await readFile(state, "utf8")) as { sessions: unknown[] }).sessions, [], "deleted sessions leave no record");
  });
});
