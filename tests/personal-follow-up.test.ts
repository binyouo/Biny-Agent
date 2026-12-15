/** 主对话的回执表情和回复后的承诺跟进：只看你亲自发的消息，主对话空闲才插跟进，派过后台运行的不跟进。 */
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { AgentRuntimeUpdate } from "../src/runtime/agentEvents.js";
import type { InteractiveRuntimeHandle } from "../src/runtime/InteractiveAgentRuntime.js";
import { PersonalFollowUps } from "../src/runtime/personalFollowUp.js";
import { personalStateDir, writePersonalMainPointer } from "../src/runtime/personalMain.js";
import { createSessionFile, ensureAgentDirs } from "../src/session/store.js";

interface Harness {
  followUps: PersonalFollowUps;
  reacted: Array<{ messageId: string; emoji: string; ifNone?: boolean }>;
  submitted: Array<{ input: string; source?: string }>;
  judged: string[];
  state: { busy: boolean; queued: number; emoji: string | null; promise?: string };
}

async function harness(t: { after(fn: () => Promise<void>): void }): Promise<Harness> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-personal-follow-up-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  await rm(personalStateDir(), { recursive: true, force: true });
  await ensureAgentDirs(root);
  // 主对话指针只认真实存在的会话。
  await createSessionFile(root, "main-chat", new Uint8Array());
  await writePersonalMainPointer(root, "main-chat");
  const reacted: Harness["reacted"] = [];
  const submitted: Harness["submitted"] = [];
  const judged: string[] = [];
  const state: Harness["state"] = { busy: false, queued: 0, emoji: "👀", promise: "查机票" };
  const runtime = {
    getSnapshot: () => ({
      info: { sessionId: "main-chat" },
      state: state.busy ? { kind: "runs", activeRun: { runId: "other" } } : { kind: "idle" },
      queuedMessages: Array.from({ length: state.queued }, () => ({}))
    }),
    react: async (messageId: string, change: { emoji: string; ifNone?: boolean }) => { reacted.push({ messageId, emoji: change.emoji, ifNone: change.ifNone }); },
    submitSupervisionTurn: (input: string, ids?: { continuationSource?: string }) => { submitted.push({ input, source: ids?.continuationSource }); return { runId: "follow" }; }
  } as unknown as InteractiveRuntimeHandle;
  const followUps = new PersonalFollowUps({
    persistenceRoot: () => root,
    resolveRuntime: async () => runtime,
    judge: async (_sessionId, reply) => { judged.push(reply); return state.promise; },
    receiptEmoji: async () => state.emoji,
    admit: async (_sessionId, execute) => await execute(),
    canStart: () => true
  });
  return { followUps, reacted, submitted, judged, state };
}

function send(followUps: PersonalFollowUps, event: Record<string, unknown>, sessionId = "main-chat"): void {
  followUps.handle({ event: { sessionId, timestamp: new Date().toISOString(), ...event }, snapshot: {} } as unknown as AgentRuntimeUpdate);
}

async function settled(followUps: PersonalFollowUps): Promise<void> {
  for (let attempt = 0; attempt < 100 && followUps.hasActiveWork(); attempt += 1) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(followUps.hasActiveWork(), false);
}

/** 你发一条消息，这一轮用了工具、回复后结束。 */
function turn(followUps: PersonalFollowUps, runId: string, reply: string, extra: Record<string, unknown> = {}, sessionId = "main-chat"): void {
  send(followUps, { type: "message.user", runId, messageId: `m-${runId}`, content: "帮我看看机票", ...extra }, sessionId);
  send(followUps, { type: "tool.started", runId, toolCallId: "t1", toolName: "WebSearch" }, sessionId);
  send(followUps, { type: "tool.started", runId, toolCallId: "t2", toolName: "WebSearch" }, sessionId);
  send(followUps, { type: "assistant.completed", runId, content: reply }, sessionId);
  send(followUps, { type: "run.completed", runId, durationMs: 1 }, sessionId);
}

test("开始用工具时挂一次回执表情，回复里答应了马上做就再跑一轮", async t => {
  const h = await harness(t);
  turn(h.followUps, "r1", "好的，我帮你查一下。");
  await settled(h.followUps);
  assert.deepEqual(h.reacted, [{ messageId: "m-r1", emoji: "👀", ifNone: true }]);
  assert.deepEqual(h.judged, ["好的，我帮你查一下。"]);
  assert.equal(h.submitted.length, 1);
  assert.equal(h.submitted[0]?.source, "personal-followup:r1");
  assert.match(h.submitted[0]?.input ?? "", /"查机票"/u);
});

test("回执关闭时不加表情；没答应、主对话忙或有排队消息时不跟进", async t => {
  const h = await harness(t);
  h.state.emoji = null;
  h.state.promise = undefined;
  turn(h.followUps, "r1", "这是结果。");
  await settled(h.followUps);
  assert.deepEqual(h.reacted, []);
  assert.deepEqual(h.submitted, []);
  h.state.promise = "查机票";
  h.state.busy = true;
  turn(h.followUps, "r2", "我去查。");
  await settled(h.followUps);
  h.state.busy = false;
  h.state.queued = 1;
  turn(h.followUps, "r3", "我去查。");
  await settled(h.followUps);
  assert.deepEqual(h.submitted, []);
});

test("插入、排队和不在场时的消息，以及不是主对话的会话都不管", async t => {
  const h = await harness(t);
  turn(h.followUps, "r1", "我去查。", { delivery: "queue" });
  turn(h.followUps, "r2", "我去查。", { source: "auto" });
  turn(h.followUps, "r3", "我去查。", {}, "other-chat");
  await settled(h.followUps);
  assert.deepEqual(h.reacted, []);
  assert.deepEqual(h.judged, []);
  assert.deepEqual(h.submitted, []);
  // 没有结束成 completed 的回合也不跟进。
  send(h.followUps, { type: "message.user", runId: "r4", messageId: "m-r4", content: "x" });
  send(h.followUps, { type: "assistant.completed", runId: "r4", content: "我去查。" });
  send(h.followUps, { type: "run.cancelled", runId: "r4", durationMs: 1, reason: "cancelled" });
  await settled(h.followUps);
  assert.deepEqual(h.judged, []);
});
