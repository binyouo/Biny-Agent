import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { readSessionEvents, type SessionEvent } from "../src/session/events.js";
import { SessionRecorder } from "../src/session/recorder.js";
import { replaySessionEvents } from "../src/session/replay.js";
import { ensureAgentDirs } from "../src/session/store.js";
import { redactSecrets, redactSensitiveValue } from "../src/utils/secrets.js";

// base64 里随机出现的片段看起来像密钥。前两段来自标准 base64，后一段来自 URL 安全的变体。
const opaque = [
  "Zm9v".repeat(80) + "/skABCDEFGHIJKLMN/AKIAABCDEFGHIJKLMNOP+" + "YmFy".repeat(20) + "==",
  "Zm9v".repeat(80) + "-sk-ABCDEFGHIJKLMN-AIzaABCDEFGHIJKLMN_" + "YmFy".repeat(20)
];

test("普通单词和标识符不会被当成密钥", () => {
  for (const text of ['"skipLibCheck": true', "skill-creator", "skeletonLoader", "skyscraper", "pkg-config --libs", "pkce_challenge",
    "git update-index --skip-worktree a", "CONSTRAINT pk_order_items PRIMARY KEY", "struct sk_buff_head *list"]) assert.equal(redactSecrets(text), text);
});

test("代码里的比较、类型、字面量和模板变量保持原样", () => {
  for (const text of ["if (token === expected) return;", "tokens.map(token => token.id)", "password == null", "Token::new(value)",
    "function login(user: string, password: string): void {", "def login(password: str) -> None:", "{ token: string; secret: boolean }",
    "const token = await read();", "const secret = process.env.SECRET;", "Authorization: `Bearer ${token}`", "url + `?token=${token}`"]) assert.equal(redactSecrets(text), text);
});

test("真正的密钥仍然被抹掉", () => {
  for (const key of ["sk-proj-abcdefgh12345678", "sk-ABCDEFGHIJKLMN", "sk_live_abcdefgh12345678", "rk_test_abcdefgh12345678", "pk-lf-12345678-abcd",
    "ghp_abcdefghijklmnopqrstuvwxyz0123456789", "github_pat_11ABCDEFG0abcdefghijkl", "AIzaSyA1234567890abcdefghijklmnopqrstuv", "AKIAIOSFODNN7EXAMPLE"]) {
    assert.equal(redactSecrets(`使用 ${key}，不要外传`), "使用 [redacted]，不要外传");
  }
  assert.deepEqual(["PASSWORD=hunter2", "password: hunter2", "TOKEN := abc123", "secret=new-york-2024", "token=true-love", "Bearer abc.def"].map(redactSecrets),
    ["PASSWORD=[redacted]", "password: [redacted]", "TOKEN := [redacted]", "secret=[redacted]", "token=[redacted]", "Bearer [redacted]"]);
});

test("图片和其他 base64 数据整串保留，混在文字里的密钥照常抹掉", () => {
  for (const data of opaque) {
    const image = { mimeType: "image/png", data, url: "https://example.org/?token=abc123" };
    assert.deepEqual(redactSensitiveValue(image), { ...image, url: "https://example.org/?token=[redacted]" });
  }
  const large = "Zm9v".repeat(4 * 1024 * 1024);
  assert.equal(redactSecrets(large), large);
  assert.equal(redactSecrets(`${opaque[0]} sk-ABCDEFGHIJKLMN`).endsWith(" [redacted]"), true);
});

const reasoning = { anthropic: { signature: opaque[0] } };
const toolCall = { google: { thoughtSignature: opaque[0] } };
const encrypted = { openai: { itemId: "rs", reasoningEncryptedContent: opaque[1] } };
const turns: Array<{ name: string; events: SessionEvent[]; expected: unknown[] }> = [
  { name: "逐步保存的消息", expected: [reasoning, toolCall], events: [
    { type: "agent_message", message: { role: "assistant", stopReason: "tool-calls", content: [
      { type: "reasoning", text: "先看入口", providerMetadata: reasoning },
      { type: "toolCall", id: "call", name: "Read", arguments: { path: "a.ts" }, providerMetadata: toolCall }
    ] } },
    { type: "agent_message", message: { role: "toolResult", toolCallId: "call", toolName: "Read", isError: false, content: [{ type: "text", text: "完成" }], timestamp: 0 } }
  ] },
  { name: "整条保存的回答", expected: [encrypted], events: [{ type: "assistant_message", content: "看完了", reasoningBlocks: [{ text: "已经看过入口", providerOptions: encrypted }] }] }
];
for (const { name, events, expected } of turns) test(`推理签名和加密内容重新打开会话后原样交还：${name}`, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-opaque-reasoning-"));
  const previous = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = path.join(root, "state");
  let recorder: SessionRecorder | undefined;
  try {
    await ensureAgentDirs(root);
    recorder = new SessionRecorder(root);
    for (const event of [{ type: "user_message", content: "检查签名" } as const, ...events]) await recorder.recordAndFlush(event);
    const file = recorder.filePath;
    await recorder.close();
    recorder = undefined;
    const parts = replaySessionEvents(await readSessionEvents(file)).messages.flatMap((message) => message.role === "assistant" ? message.content : []);
    assert.deepEqual(parts.flatMap((part) => part.type !== "text" && part.providerMetadata ? [part.providerMetadata] : []), expected);
  } finally {
    await recorder?.close();
    if (previous === undefined) delete process.env.BINY_AGENT_DIR; else process.env.BINY_AGENT_DIR = previous;
    await rm(root, { recursive: true, force: true });
  }
});
