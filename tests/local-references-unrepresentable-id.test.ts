/** 无法编码成引用 URI 的对象（字面量 %）不能成为候选，也不能让整次搜索或消息列表失败。 */
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { defaultConfig } from "../src/config/schema.js";
import { projectSessionsDir } from "../src/config/paths.js";
import { LocalReferenceService } from "../src/session/localReferences.js";

const root = await mkdtemp(path.join(os.tmpdir(), "biny-ref-unrepresentable-"));
const workspace = path.join(root, "project");
try {
  await mkdir(path.join(workspace, "50% 完成"), { recursive: true });
  await writeFile(path.join(workspace, "100%.md"), "百分号文件");
  await writeFile(path.join(workspace, "50% 完成", "notes.md"), "百分号目录内的文件");
  await writeFile(path.join(workspace, "notes.md"), "普通文件");
  const directory = projectSessionsDir(workspace, { env: { BINY_AGENT_DIR: root } });
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, "100%.jsonl"), JSON.stringify({ type: "user_message", messageId: "m1", content: "百分号会话" }) + "\n");
  await writeFile(path.join(directory, "thread-1.jsonl"), [
    { type: "user_message", messageId: "m2", content: "普通会话消息" },
    { type: "tool_call", tool: "Read", toolCallId: "call-1", args: { path: "notes.md" } }
  ].map((event) => JSON.stringify(event) + "\n").join(""));
  const config = structuredClone(defaultConfig);
  config.providers["100%"] = { type: "openai-compatible", baseUrl: "https://example.invalid" };
  const service = new LocalReferenceService({ root, projects: [{ id: "p1", path: workspace, name: "项目" }],
    loadConfig: async () => config, runtimeEntries: async () => [] });

  const all = await service.search("", "p1");
  assert.equal(all.some((item) => item.uri === "biny://file/notes.md"), true, "普通文件仍可被引用");
  assert.equal(all.some((item) => item.label.includes("%")), false, "含字面量 % 的对象不作为候选出现");
  assert.equal((await service.search("100%", "p1", "file")).length, 0);
  assert.equal((await service.search("100%", "p1", "provider")).length, 0);
  assert.equal((await service.search("", "p1", "thread")).some((item) => item.threadId === "thread-1"), true);
  assert.equal((await service.search("", "p1", "thread")).some((item) => item.threadId === "100%"), false);
  assert.deepEqual((await service.search("", "p1", "message")).map((item) => item.content), ["普通会话消息"]);
  assert.equal((await service.search("Read", "p1", "tool-call")).length, 1);

  const messages = await service.allMessages("p1");
  assert.deepEqual(messages.map((item) => item.content), ["普通会话消息"]);
  assert.equal(messages.some((item) => item.threadId === "100%"), false);

  await assert.rejects(service.resolve("biny://file/100%25.md", "p1"), /Invalid reference identifier/u);
  await assert.rejects(service.resolve("biny://provider/100%25", "p1"), /Invalid reference identifier/u);
} finally {
  await rm(root, { recursive: true, force: true });
}
