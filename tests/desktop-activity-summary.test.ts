import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { configSchema, defaultConfig } from "../src/config/schema.js";
import { DesktopActivitySummary } from "../src/desktop/electron/main/DesktopActivitySummary.js";
import { createSessionFile, ensureAgentDirs, resolveSessionFile } from "../src/session/store.js";
import { removeTestRoot } from "./helpers/memoryOwnerCleanup.js";

const events = [
  { type: "user_message", content: "检查界面宽度", messageId: "u1", time: "2026-12-20T10:00:00.000Z" },
  { type: "tool_call", tool: "Read", toolCallId: "t1", args: { path: "src/chat.css" }, reasoningContent: "先核对样式约束", time: "2026-12-20T10:00:01.000Z" },
  { type: "tool_result", tool: "Read", toolCallId: "t1", result: { content: "ok" }, time: "2026-12-20T10:00:02.000Z" },
  { type: "tool_call", tool: "Read", toolCallId: "t2", args: { path: "src/composer.css" }, time: "2026-12-20T10:00:03.000Z" },
  { type: "tool_result", tool: "Read", toolCallId: "t2", result: { content: "ok" }, time: "2026-12-20T10:00:04.000Z" },
  { type: "assistant_message", content: "检查完成。", messageId: "a1", time: "2026-12-20T10:00:05.000Z" },
  { type: "user_message", content: "确认一个文件", messageId: "u2", time: "2026-12-20T10:01:00.000Z" },
  { type: "tool_call", tool: "Read", toolCallId: "t3", args: { path: "src/chat.css" }, time: "2026-12-20T10:01:01.000Z" },
  { type: "tool_result", tool: "Read", toolCallId: "t3", result: { content: "ok" }, time: "2026-12-20T10:01:02.000Z" },
  { type: "assistant_message", content: "确认完成。", messageId: "a2", time: "2026-12-20T10:01:03.000Z" }
];

function config(toolModel = true) {
  return configSchema.parse({
    ...defaultConfig,
    defaultModel: "summary-fixture",
    toolModel: toolModel ? "summary-fixture" : undefined,
    providers: { summary: { type: "openai-compatible", baseUrl: "https://activity-summary.invalid/v1", requiresApiKey: false, retry: { maxAttempts: 1 } } },
    models: { "summary-fixture": { provider: "summary", model: "summary-fixture", capabilities: { tools: true, reasoning: false, streaming: true } } },
    thinking: { ...defaultConfig.thinking, enabled: false },
    activity: { ...defaultConfig.activity, enabled: false },
    checkpoints: { enabled: false }
  });
}

function completion(text: string): Response {
  return new Response([
    "data: " + JSON.stringify({ choices: [{ index: 0, delta: { content: text }, finish_reason: null }] }),
    "data: " + JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
    "data: [DONE]", ""
  ].join("\n\n"), { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

const credentials = { write: () => { throw new Error("API key 连接不续期。"); } };

test("工具组摘要按相邻批生成并持久化缓存", { timeout: 30_000 }, async context => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-activity-summary-"));
  const previousAgentDir = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = path.join(root, "agent");
  const workspace = path.join(root, "workspace");
  let requests = 0;
  try {
    await mkdir(workspace, { recursive: true });
    await ensureAgentDirs(workspace);
    const file = await createSessionFile(workspace, "s1", Buffer.from(events.map(event => JSON.stringify(event)).join("\n") + "\n"));
    context.mock.method(globalThis, "fetch", async (input: unknown, init?: RequestInit) => {
      assert.equal(input instanceof Request ? input.url : String(input), "https://activity-summary.invalid/v1/chat/completions");
      const body = JSON.parse(String(init?.body ?? (input instanceof Request ? await input.text() : "{}"))) as { messages?: Array<{ content?: unknown }> };
      assert.match(JSON.stringify(body.messages), /src\/chat\.css/u, "摘要请求只包含工具动作摘要");
      requests += 1;
      return completion(JSON.stringify(["排查输入框宽度"]));
    });
    const summary = new DesktopActivitySummary();
    const first = await summary.read(workspace, file, "t1", config(), credentials);
    assert.deepEqual({ ...first }, { t1: "排查输入框宽度" });
    assert.equal(requests, 1);
    const cacheDir = path.join(workspace, ".activity-summaries");
    const files = await readdir(cacheDir);
    assert.equal(files.length, 1);
    assert.deepEqual(Object.keys(JSON.parse(await readFile(path.join(cacheDir, files[0]!), "utf8")) as object), ["t1"]);

    const second = await new DesktopActivitySummary().read(workspace, file, "t1", config(), credentials);
    assert.deepEqual({ ...second }, { t1: "排查输入框宽度" });
    assert.equal(requests, 1, "再次读取复用已落盘摘要");

    const single = await summary.read(workspace, file, "t3", config(), credentials);
    assert.deepEqual({ ...single }, {}, "单个工具调用组不生成模型摘要");
    assert.equal(requests, 1);
  } finally {
    process.env.BINY_AGENT_DIR = previousAgentDir;
    await removeTestRoot(root, { recursive: true, force: true });
  }
});

test("未配置工具模型时不发起摘要请求", { timeout: 30_000 }, async context => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-activity-summary-off-"));
  const previousAgentDir = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = path.join(root, "agent");
  const workspace = path.join(root, "workspace");
  let requests = 0;
  try {
    await mkdir(workspace, { recursive: true });
    await ensureAgentDirs(workspace);
    const file = await createSessionFile(workspace, "s1", Buffer.from(events.map(event => JSON.stringify(event)).join("\n") + "\n"));
    context.mock.method(globalThis, "fetch", async () => {
      requests += 1;
      return completion("[]");
    });
    const titles = await new DesktopActivitySummary().read(await realpath(workspace), file, "t1", config(false), credentials);
    assert.equal(await resolveSessionFile(workspace, "s1"), file);
    assert.deepEqual({ ...titles }, {});
    assert.equal(requests, 0);
  } finally {
    process.env.BINY_AGENT_DIR = previousAgentDir;
    await removeTestRoot(root, { recursive: true, force: true });
  }
});
