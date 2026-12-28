import assert from "node:assert/strict";
import test from "node:test";
import { canContinueTurn, describeModelFailure, turnOutcome } from "../src/desktop/renderer/src/chatModel.js";
import { buildSessionTimeline, type TimelineTurn } from "../src/desktop/renderer/src/sessionTimeline.js";
import type { SessionEvent } from "../src/session/recorder.js";
import { replaySessionEvents } from "../src/session/replay.js";

const run = (runId: string, eventSeq: number) => ({ eventId: `e${String(eventSeq)}`, eventSeq, runId, turnId: `turn-${runId}` });
const question: SessionEvent = { type: "user_message", content: "问题", messageId: "u1", slotId: "u1", runtime: run("r1", 1) };
const partial = (runId: string, seq: number, content = "写到一半"): SessionEvent => ({
  type: "assistant_message", content, metadata: { partial: true }, replyToMessageId: "u1", runtime: run(runId, seq)
});
const texts = (events: SessionEvent[]): string[] => buildSessionTimeline(events, [])
  .flatMap((turn) => turn.steps).flatMap((step) => step.kind === "assistant" ? [step.content] : []);

test("半截回答显示在时间线里，但不进入模型上下文", () => {
  const events = [question, partial("r1", 2)];
  assert.deepEqual(texts(events), ["写到一半"]);
  assert.equal(JSON.stringify(replaySessionEvents(events).messages).includes("写到一半"), false);
});

test("两次停止留下相同文字时都保留", () => {
  assert.deepEqual(texts([question, partial("r1", 2), partial("r2", 3)]), ["写到一半", "写到一半"]);
});

test("重新生成给出新回答后不再显示半截内容，新回答与它相同也能显示", () => {
  const reply = (content: string): SessionEvent => ({
    type: "assistant_message", content, messageId: "a1", slotId: "s1", parentMessageId: "u1", replyToMessageId: "u1", retryOfMessageId: "u1", runtime: run("r2", 3)
  });
  assert.deepEqual(texts([question, partial("r1", 2), reply("完整回答")]), ["完整回答"]);
  assert.deepEqual(texts([question, partial("r1", 2), reply("写到一半")]), ["写到一半"]);
});

test("模型报错换成能处理的说法，并保留原文", () => {
  const cases: [string, RegExp, boolean][] = [
    ["Incorrect API key provided", /^API Key 无效/u, true],
    ["You exceeded your current quota: insufficient_quota", /^模型账户额度不足/u, true],
    ["The model `x` does not exist", /^服务商没有找到这个模型/u, true],
    ["Rate limit reached", /^请求太频繁/u, false],
    ["overloaded", /^模型服务暂时不可用/u, false],
    ["terminated", /连接断开了/u, false]
  ];
  for (const [error, expected, settings] of cases) {
    const failure = describeModelFailure(error);
    assert.match(failure.text, expected, error);
    assert.ok(failure.text.endsWith(error), "原文要留下供排查");
    assert.equal(failure.settings === true, settings, error);
  }
  assert.equal(describeModelFailure("少见的错误").text, "少见的错误");
});

test("没写完的回合显示真正的原因，而不是笼统的中断提示", () => {
  const turn = { status: "incomplete", assistant: "一半", tools: [], error: "达到长度上限" } as unknown as TimelineTurn;
  assert.equal(turnOutcome(turn, "上次任务已中断")?.text, "达到长度上限");
  assert.equal(turnOutcome(turn, undefined), undefined);
  assert.equal(canContinueTurn({ ...turn, status: "failed" }), false);
  assert.equal(canContinueTurn(turn), true);
});
