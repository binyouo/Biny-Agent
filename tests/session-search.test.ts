import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { SessionSearchStore as SessionSearchIndex } from "../src/session/searchIndexStore.js";
import { archiveConversationMarkdown } from "../src/session/markdownArchive.js";

const persistenceRoot = await mkdtemp(path.join(os.tmpdir(), "biny-session-search-"));
process.env.BINY_AGENT_DIR = mkdtempSync(path.join(os.tmpdir(), "biny-session-search-agent-"));
try {
  const index = new SessionSearchIndex();
  const sessionFile = path.join(persistenceRoot, "s-1.jsonl");
  const line = (event: Record<string, unknown>): string => `${JSON.stringify(event)}\n`;
  await writeFile(sessionFile, [
    line({ type: "user_message", content: "帮我修复 login 页面的空指针异常", messageId: "m1", time: "2026-09-17T10:00:00.000Z" }),
    line({ type: "assistant_message", content: "已定位到 LoginController 的空指针，补上了判空。", messageId: "m2", time: "2026-09-17T10:00:05.000Z" }),
    line({ type: "tool_result", tool: "read_file", content: "工具输出不进入检索索引" })
  ].join(""), "utf8");

  const first = await index.indexSessionFile("s-1", sessionFile);
  assert.equal(first, 2, "first indexing should store both messages");
  const again = await index.indexSessionFile("s-1", sessionFile);
  assert.equal(again, 0, "re-indexing an unchanged file is a no-op");

  const cjkHits = index.search("空指针");
  assert.equal(cjkHits.length, 2, "both messages mentioning the bug are recalled");
  assert.ok(cjkHits.every((hit) => hit.sessionId === "s-1"));
  assert.deepEqual(cjkHits.map((hit) => hit.role).sort(), ["assistant", "user"]);

  const asciiHits = index.search("LoginController");
  assert.equal(asciiHits.length, 1);
  assert.equal(asciiHits[0].role, "assistant");
  assert.ok(asciiHits[0].excerpt.includes("LoginController"));

  assert.equal(index.search("完全不相关的内容").length, 0);

  await appendFile(sessionFile, line({
    type: "user_message",
    content: "顺便把 deploy 脚本也检查一下",
    messageId: "m3",
    time: "2026-09-17T10:05:00.000Z"
  }), "utf8");
  const incremental = await index.indexSessionFile("s-1", sessionFile);
  assert.equal(incremental, 1, "only the appended message is indexed");
  assert.equal(index.search("deploy").length, 1);

  const partial = line({ type: "user_message", content: "半行消息", messageId: "m4" });
  await appendFile(sessionFile, partial.slice(0, 10), "utf8");
  assert.equal(await index.indexSessionFile("s-1", sessionFile), 0, "partial trailing line is not indexed");
  await appendFile(sessionFile, partial.slice(10), "utf8");
  assert.equal(await index.indexSessionFile("s-1", sessionFile), 1, "completed line is indexed after flush");
  assert.equal(index.search("半行消息").length, 1);

  const current = await readFile(sessionFile, "utf8");
  const rewritten = current.split("\n").filter(Boolean).slice(-1).join("\n") + "\n";
  await writeFile(sessionFile, rewritten, "utf8");
  assert.equal(await index.indexSessionFile("s-1", sessionFile), 1, "rebuild after truncation re-indexes the surviving row");
  const status = index.status();
  assert.equal(status.indexedSessions, 1);
  assert.equal(status.indexedMessages, 1, "stale rows from before the truncation are dropped");

  await index.forgetSession("s-1", { sourcePath: await realpath(sessionFile) });
  assert.equal(index.search("deploy").length, 0);
  assert.equal(index.status().indexedMessages, 0);
  const oldRoot = path.join(process.env.BINY_AGENT_DIR, "sessions", "old-project");
  await mkdir(oldRoot, { recursive: true });
  await writeFile(path.join(oldRoot, "old-session.jsonl"), line({ type: "user_message", content: "价格是 $5.00，文件 a[b].ts", time: "2026-09-17T10:00:00.000Z" }));
  await Promise.all([index.refreshAll(), index.refreshAll()]);
  assert.equal(index.grep("a[b].ts").length, 1, "并发刷新不重复收录，grep 使用字面值");
  assert.equal(index.grep("价格")[0]?.sessionId, "old-session");
  const archive = await archiveConversationMarkdown();
  assert.equal(archive.exported, 1);
  assert.match(await readFile(path.join(archive.directory, "old-session.md"), "utf8"), /价格是 \$5\.00，文件 a\[b\]\.ts/u);
  index.close();

  console.log("session search index tests passed");
} finally {
  await rm(persistenceRoot, { recursive: true, force: true });
  await rm(process.env.BINY_AGENT_DIR, { recursive: true, force: true }).catch(() => undefined);
}
