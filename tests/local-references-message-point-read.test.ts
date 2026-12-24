import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { projectSessionsDir } from "../src/config/paths.js";
import { LocalReferenceGraph, LocalReferenceService } from "../src/session/localReferences.js";

test("message reference creation reads only its requested session and keeps current visibility", async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "reference-message-point-")));
  const workspace = path.join(root, "project");
  const originalRead = fs.readFile;
  try {
    await fs.mkdir(workspace);
    const directory = projectSessionsDir(workspace, { env: { BINY_AGENT_DIR: root } });
    await fs.mkdir(directory, { recursive: true });
    const file = (id: string) => path.join(directory, `${id}.jsonl`);
    const write = async (id: string, events: unknown[]) => fs.writeFile(file(id), events.map(event => JSON.stringify(event)).join("\n") + "\n");
    for (let i = 0; i < 64; i++) await write(`thread-${i}`, [
      { type: "user_message", messageId: "shared", slotId: "slot", content: `thread ${i}` }
    ]);
    const service = new LocalReferenceService({ root, projects: [{ id: "project", path: workspace, name: "Project" }] });
    const reads: string[] = [];
    fs.readFile = (async (...args: Parameters<typeof fs.readFile>) => {
      if (String(args[0]).startsWith(directory) && String(args[0]).endsWith(".jsonl")) reads.push(String(args[0]));
      return originalRead(...args);
    }) as typeof fs.readFile;
    syncBuiltinESMExports();
    const result = await service.referenceForMessage("thread-63", "shared", "project");
    assert.equal(result.content, "thread 63");
    assert.equal(result.uri, "biny://thread/thread-63/message/slot");
    assert.deepEqual(reads, [file("thread-63")]);

    reads.length = 0;
    assert.equal((await service.search("", "project", "thread", 1))[0]?.threadId, "thread-0");
    assert.deepEqual(reads, []);
    assert.deepEqual((await service.search("", "project", "message", 3)).map(item => item.threadId),
      ["thread-0", "thread-1", "thread-10"]);
    assert.deepEqual(reads, [file("thread-0"), file("thread-1"), file("thread-10")]);
    reads.length = 0;
    assert.deepEqual(await service.search("no matches", "project", "message", 1), []);
    assert.equal(reads.length, 64);
    const target = "biny://thread/thread-2";
    const source = "biny://thread/thread-0/message/shared";
    await write("thread-0", [
      { type: "user_message", messageId: "shared", content: `@[t](${target}) @[t](${target})` },
      { type: "tool_call", tool: "Read", toolCallId: "call", args: {} }
    ]);
    reads.length = 0;
    assert.equal((await service.search("", "project", "tool-call", 1))[0]?.threadId, "thread-0");
    assert.deepEqual(reads, [file("thread-0")]);
    const graph = new LocalReferenceGraph(root, service);
    try {
      reads.length = 0;
      const edge = { sourceUri: source, targetUri: target, kind: "automatic" };
      assert.deepEqual(await graph.outlinks(source, "project"), [edge]);
      assert.deepEqual([...new Set(reads)], [file("thread-0")]);
      reads.length = 0;
      assert.deepEqual(await graph.graph(target, "project"), { nodes: [target, source], links: [edge] });
      assert.equal(reads.filter(name => name === file("thread-1")).length, 1);
      await write("thread-0", [{ type: "user_message", messageId: "shared", content: "edited" }]);
      assert.deepEqual(await graph.outlinks(source, "project"), []);
      assert.deepEqual(await graph.related(target, "project"), []);
    } finally { graph.close(); }

    await write("thread-63", [
      { type: "user_message", messageId: "shared", slotId: "slot", content: "old" },
      { type: "user_message", messageId: "new", slotId: "slot", content: "new" },
      { type: "message_version_selected", slotId: "slot", messageId: "new" }
    ]);
    await assert.rejects(service.referenceForMessage("thread-63", "shared", "project"), /not available/);
    assert.equal((await service.referenceForMessage("thread-63", "new", "project")).content, "new");
    reads.length = 0;
    await assert.rejects(service.referenceForMessage("missing", "shared", "project"), /not available/);
    assert.deepEqual(reads, []);
    await assert.rejects(service.referenceForMessage("thread-63", "new", "foreign"));
    await fs.rm(file("thread-63"));
    await assert.rejects(service.referenceForMessage("thread-63", "new", "project"), /not available/);
    assert.equal((await service.allMessages("project")).length, 63);
  } finally {
    fs.readFile = originalRead;
    syncBuiltinESMExports();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("同槽提问和回复保留各自的链接，只能解析当前分支和明确的回复关系", async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "reference-turn-")));
  try {
    const workspace = path.join(root, "project");
    const storage = path.join(root, "storage");
    const directory = projectSessionsDir(storage, { env: { BINY_AGENT_DIR: root } });
    await fs.mkdir(directory, { recursive: true });
    await fs.mkdir(workspace);
    await fs.writeFile(path.join(workspace, "note.txt"), "项目文件");
    const service = new LocalReferenceService({ root, projects: [{ id: "p", path: workspace, name: "项目" }], sessionRoot: () => storage });
    const write = (...events: unknown[]) => fs.writeFile(path.join(directory, "thread.jsonl"), events.map(event => JSON.stringify(event)).join("\n"));
    const question = { type: "user_message", messageId: "u", slotId: "u", content: "问题" };
    const answer = (messageId: string) => ({ type: "agent_message", messageId, parentMessageId: "u", slotId: "u",
      replyToMessageId: "u", message: { role: "assistant", content: [{ type: "text", text: messageId }] } });
    await write(question, answer("first"), answer("second"));
    const user = await service.referenceForMessage("thread", "u", "p");
    const reply = await service.referenceForMessage("thread", "second", "p");
    assert.notEqual(user.uri, reply.uri);
    assert.equal((await service.resolve(user.uri, "p")).content, "问题");
    assert.equal((await service.resolve(reply.uri, "p")).content, "second");
    assert.equal((await service.resolve("biny://file/note.txt", "p")).content, "项目文件");
    await assert.rejects(service.referenceForMessage("thread", "first", "p"), /not available/);
    await write(question, answer("first"), answer("second"), { type: "message_version_selected", slotId: "u", messageId: "first" });
    assert.equal((await service.resolve(reply.uri, "p")).content, "first");
    await assert.rejects(service.referenceForMessage("thread", "second", "p"), /not available/);
    await write(question, { ...answer("first"), replyToMessageId: "unrelated" });
    await assert.rejects(service.resolve(user.uri, "p"), /not available/);
    await assert.rejects(service.resolve(reply.uri, "p"), /not available/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
