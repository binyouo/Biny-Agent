import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { configSchema, defaultConfig } from "../src/config/schema.js";
import { DesktopReplySuggestions, groundedSuggestions } from "../src/desktop/electron/main/DesktopReplySuggestions.js";
import { createSessionFile, ensureAgentDirs } from "../src/session/store.js";
import { removeTestRoot } from "./helpers/memoryOwnerCleanup.js";

const reply = "我可以帮你写东西、改代码、跑项目、查资料、搜网页、读文档。想先做哪一个？";
const events = [
  { type: "user_message", content: "你好", messageId: "u1", time: "2026-12-20T10:00:00.000Z" },
  { type: "assistant_message", content: "你好，今天想从哪件事开始？可以聊聊，也可以直接动手。", messageId: "a1", time: "2026-12-20T10:00:05.000Z" },
  { type: "user_message", content: "你能做什么", messageId: "u2", time: "2026-12-20T10:01:00.000Z" },
  { type: "assistant_message", content: reply, messageId: "a2", time: "2026-12-20T10:01:03.000Z" }
];

function config(toolModel = true) {
  return configSchema.parse({
    ...defaultConfig,
    defaultModel: "reply-fixture",
    toolModel: toolModel ? "reply-fixture" : undefined,
    providers: { reply: { type: "openai-compatible", baseUrl: "https://reply-suggestions.invalid/v1", requiresApiKey: false, retry: { maxAttempts: 1 } } },
    models: { "reply-fixture": { provider: "reply", model: "reply-fixture", capabilities: { tools: true, reasoning: false, streaming: true } } },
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

async function withSession(context: TestContext, answer: string, run: (file: string, requests: () => number) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-reply-suggestions-"));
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
      return completion(answer);
    });
    await run(file, () => requests);
  } finally {
    if (previousAgentDir === undefined) delete process.env.BINY_AGENT_DIR;
    else process.env.BINY_AGENT_DIR = previousAgentDir;
    await removeTestRoot(root, { recursive: true, force: true });
  }
}

test("从最后一条回复里抽取选项，同一条回复只请求一次", { timeout: 30_000 }, async context => {
  await withSession(context, JSON.stringify(["写东西", "改代码", "跑项目", "查资料", "搜网页", "读文档"]), async (file, requests) => {
    const service = new DesktopReplySuggestions();
    const expected = ["写东西", "改代码", "跑项目", "查资料", "搜网页"];
    const both = await Promise.all([
      service.read(file, "a2", config(), credentials),
      service.read(file, "a2", config(), credentials)
    ]);
    assert.deepEqual(both, [expected, expected]);
    assert.deepEqual(await service.read(file, "a2", config(), credentials), expected);
    assert.equal(requests(), 1);
  });
});

test("已经不是最后一条的回复不再给建议", { timeout: 30_000 }, async context => {
  await withSession(context, "[]", async (file, requests) => {
    assert.deepEqual(await new DesktopReplySuggestions().read(file, "a1", config(), credentials), []);
    assert.equal(requests(), 0);
  });
});

test("回复还没写入会话时不缓存空结果", { timeout: 30_000 }, async context => {
  await withSession(context, JSON.stringify(["重构", "补测试"]), async (file, requests) => {
    const service = new DesktopReplySuggestions();
    assert.deepEqual(await service.read(file, "a3", config(), credentials), []);
    assert.equal(requests(), 0);
    await appendFile(file, [
      { type: "user_message", content: "改代码", messageId: "u3", time: "2026-12-20T10:02:00.000Z" },
      { type: "assistant_message", content: "可以先重构，也可以先补测试，你选哪个？", messageId: "a3", time: "2026-12-20T10:02:03.000Z" }
    ].map(event => JSON.stringify(event) + "\n").join(""));
    assert.deepEqual(await service.read(file, "a3", config(), credentials), ["重构", "补测试"]);
  });
});

test("没有配置工具模型时不发请求", { timeout: 30_000 }, async context => {
  await withSession(context, "[]", async (file, requests) => {
    assert.deepEqual(await new DesktopReplySuggestions().read(file, "a2", config(false), credentials), []);
    assert.equal(requests(), 0);
  });
});

test("模型返回无法解析的内容时不给建议，也不抛错", { timeout: 30_000 }, async context => {
  await withSession(context, "抱歉", async (file) => {
    assert.deepEqual(await new DesktopReplySuggestions().read(file, "a2", config(), credentials), []);
  });
});

test("只保留原文里有的短选项", () => {
  assert.deepEqual(groundedSuggestions(reply, [" 写东西 ", "写东西", "订机票", 3, "改代码"]), ["写东西", "改代码"]);
  assert.deepEqual(groundedSuggestions(reply, ["写东西", "订机票"]), [], "不足两条不显示");
  assert.deepEqual(groundedSuggestions("选 **方案 A** 还是 方案 B？", ["方案A", "方案 B"]), ["方案A", "方案 B"], "忽略空白和标点差异");
  const long = "长".repeat(81);
  assert.deepEqual(groundedSuggestions(`${long} 或 甲 或 乙`, [long, "甲", "乙"]), ["甲", "乙"]);
  assert.deepEqual(groundedSuggestions("运行 `npm test` 或 git push，或者先看看，或者算了", ["`npm test`", "git push", "先看看", "算了"]), ["先看看", "算了"], "命令不做成一点就发的气泡");
  assert.deepEqual(groundedSuggestions(reply, { 0: "写东西" }), []);
});
