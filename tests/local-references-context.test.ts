import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { projectSessionsDir } from "../src/config/paths.js";
import { LocalReferenceService, localReferenceContext } from "../src/session/localReferences.js";

const root = await mkdtemp(path.join(os.tmpdir(), "biny-ref-context-"));
const workspace = path.join(root, "project");
try {
  await mkdir(workspace);
  const directory = projectSessionsDir(workspace, { env: { BINY_AGENT_DIR: root } });
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, "thread-1.jsonl"), JSON.stringify({ type: "user_message", messageId: "m1", content: "真实需求正文" }) + "\n");
  const service = new LocalReferenceService({ root, projects: [{ id: "p1", path: workspace, name: "项目" }] });
  const context = await localReferenceContext("请看 @[需求](biny://thread/thread-1/message/m1)", service, "p1", 100);
  assert.match(context, /真实需求正文/u);
  assert.equal((await localReferenceContext("@[伪造](biny://thread/other/message/m1)", service, "p1", 100)).includes("真实需求正文"), false);
  assert.ok(context.length <= 100);
  assert.equal(await localReferenceContext("没有引用", service, "p1", 100), "");

  // 长文件只附开头并说明被截断，后面的引用仍有自己的篇幅。
  await writeFile(path.join(workspace, "long.md"), "长".repeat(60_000));
  await writeFile(path.join(workspace, "short.md"), "简短的说明");
  const both = await localReferenceContext("对比 @[长](biny://file/long.md) 和 @[短](biny://file/short.md)，再看 @[长](biny://file/long.md)", service, "p1", 1_000);
  assert.match(both, /\[file\] biny:\/\/file\/long\.md\n长+\n\[Truncated: only the beginning is included\.\]\n\[file\] biny:\/\/file\/short\.md\n简短的说明$/u);
  assert.ok(both.length <= 1_000);
  const reversed = await localReferenceContext("@[短](biny://file/short.md) @[长](biny://file/long.md)", service, "p1", 1_000);
  assert.ok(reversed.length > 950, "前面用不完的篇幅留给后面的长文件");
  assert.doesNotMatch(reversed, /简短的说明\n\[Truncated/u);
  console.log("local reference context tests passed");
} finally { await rm(root, { recursive: true, force: true }); }
