/** 主对话忙时先回一句：闲聊当场答完、本轮结束后写进会话；要动手的事应一声再插进本轮；写不出来就直接插进本轮。 */
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { AgentSession } from "../src/agent/AgentSession.js";
import type { ModelStreamEvent } from "../src/agent/core/types.js";
import { BINY_AGENT_DIR_ENV } from "../src/config/paths.js";
import { defaultConfig } from "../src/config/schema.js";
import { buildSessionTimeline } from "../src/presentation/sessionTimeline.js";
import { PermissionManager } from "../src/permission/PermissionManager.js";
import type { AgentHostEvent } from "../src/runtime/agentEvents.js";
import { InteractiveAgentRuntime } from "../src/runtime/InteractiveAgentRuntime.js";
import { writePersonalSideReply } from "../src/runtime/personalAsides.js";
import { writePersonalMainPointer } from "../src/runtime/personalMain.js";
import { parsePersonalSideReply, PersonalSideReplies } from "../src/runtime/personalSideReply.js";
import { readSessionEvents } from "../src/session/events.js";
import { SessionRecorder } from "../src/session/recorder.js";
import { ensureAgentDirs } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { testModel } from "./helpers/model.js";

async function busy(t: TestContext, side: string) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "biny-side-reply-")));
  const previous = process.env[BINY_AGENT_DIR_ENV];
  process.env[BINY_AGENT_DIR_ENV] = path.join(root, "state");
  t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected network call"); });
  const config = structuredClone(defaultConfig);
  Object.assign(config.context.memory, { enabled: false, useMemories: false, generateMemories: false });
  config.context.identity.enabled = false;
  config.activity.enabled = false;
  config.heartbeat.enabled = false;
  config.diagnostics.enabled = false;
  config.chat.skillExtraction.enabled = false;
  await ensureAgentDirs(root);
  const recorder = new SessionRecorder(root);
  const sessionId = recorder.sessionId;
  await writePersonalMainPointer(root, sessionId);
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  const turns: string[] = [], asides: string[] = [];
  const agent = new AgentSession({
    workspaceRoot: root, persistenceRoot: root, config, recorder, toolRegistry: new ToolRegistry(), permissionManager: new PermissionManager(config.permission),
    model: testModel({
      provider: "fixture", modelId: "side-reply", runtime: "builtin-llama.cpp", dataResidency: "local",
      stream: async (request, options) => {
        const aside = options?.requestContext?.operation !== "agent";
        const text = JSON.stringify(request.messages);
        (aside ? asides : turns).push(text);
        const first = !aside && turns.length === 1;
        return (async function* (): AsyncGenerator<ModelStreamEvent> {
          if (first) {
            yield { type: "text-delta", text: "机票我在看，" };
            entered();
            await gate;
          }
          yield { type: "text-delta", text: aside ? side : first ? "最便宜 800。" : "接着弄好了。" };
          yield { type: "finish", reason: "stop" };
        })();
      }
    })
  });
  await agent.initialize();
  const runtime = new InteractiveAgentRuntime({ agent, persistenceRoot: root, refreshSkills: async () => {}, setSubagentParentRunId: () => {},
    close: async () => await agent.close() } as unknown as ConstructorParameters<typeof InteractiveAgentRuntime>[0]);
  const live: AgentHostEvent[] = [];
  runtime.subscribe(update => { if (update.event) live.push(update.event); });
  t.after(async () => {
    release();
    await runtime.waitForIdle();
    await runtime.close();
    if (previous === undefined) delete process.env[BINY_AGENT_DIR_ENV];
    else process.env[BINY_AGENT_DIR_ENV] = previous;
    await rm(root, { recursive: true, force: true });
  });
  const replies = new PersonalSideReplies({ persistenceRoot: () => root, write: async (_session, message) => await writePersonalSideReply(agent, message) });
  const run = runtime.submitPrompt("帮我看看机票");
  await started;
  const send = async (text: string): Promise<string> => {
    assert.equal(await replies.applies(sessionId, { input: text, attachments: [] }), true);
    const { messageId } = await runtime.enqueue(text);
    replies.answer(runtime, sessionId, messageId, text);
    for (let attempt = 0; attempt < 400 && replies.hasActiveWork(); attempt += 1) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(replies.hasActiveWork(), false);
    return messageId;
  };
  const outline = (events: Parameters<typeof buildSessionTimeline>[0], liveEvents: AgentHostEvent[]): string[] => buildSessionTimeline(events, liveEvents).flatMap(turn =>
    [...(turn.user ? [`你:${turn.user}`] : []), ...turn.steps.flatMap(step => step.kind === "user" ? [`你:${step.content}`] : step.kind === "assistant" ? [step.content] : [])]);
  return { runtime, run, release, send, turns, asides, live, outline,
    saved: async () => await readSessionEvents(agent.getInfo().sessionFile) };
}

test("small talk is answered at once, and joins the conversation after the turn in progress", async t => {
  const h = await busy(t, "CHAT\n哈哈，快了");
  await h.send("你好慢啊");
  assert.match(h.asides[0]!, /user: 帮我看看机票.*saying this right now\): 机票我在看.*你好慢啊/u, "the side reply sees what is being said");
  assert.deepEqual(h.outline([], h.live), ["你:帮我看看机票", "机票我在看，", "你:你好慢啊", "哈哈，快了"], "shown while the turn is still running");
  assert.equal(h.runtime.getSnapshot().queuedMessages?.[0]?.answered, true);

  h.release();
  await h.run.completion;
  await h.runtime.waitForIdle();
  assert.equal(h.turns.length, 1, "the answered message costs the main model nothing");
  assert.equal(h.runtime.getSnapshot().queuedMessages?.length, 0);
  assert.deepEqual(h.outline(await h.saved(), []), ["你:帮我看看机票", "机票我在看，最便宜 800。", "你:你好慢啊", "哈哈，快了"]);
  assert.deepEqual(h.outline([], h.live), ["你:帮我看看机票", "机票我在看，最便宜 800。", "你:你好慢啊", "哈哈，快了"], "the sentence it interrupted stays whole, and nothing is shown twice");

  await h.runtime.submitPrompt("刚才说到哪了").completion;
  assert.match(h.turns.at(-1)!, /你好慢啊.*哈哈，快了.*刚才说到哪了/u, "later turns remember the exchange");
});

test("work gets a word back and goes into the turn in progress", async t => {
  const h = await busy(t, "WORK\n行，我顺便看下酒店");
  await h.send("酒店也看看");
  assert.deepEqual(h.outline([], h.live).slice(-2), ["你:酒店也看看", "行，我顺便看下酒店"]);
  h.release();
  assert.equal((await h.run.completion).status, "completed");
  await h.runtime.waitForIdle();
  assert.equal(h.turns.length, 2);
  assert.match(h.turns[1]!, /already answered the message below in passing.*行，我顺便看下酒店.*酒店也看看/u);
  for (const lines of [h.outline([], h.live), h.outline(await h.saved(), [])]) {
    assert.deepEqual(lines.filter(line => /酒店/u.test(line)), ["你:酒店也看看", "行，我顺便看下酒店"]);
    assert.equal(lines.at(-1), "接着弄好了。");
  }
});

test("without a usable side reply the message still reaches the turn in progress", async t => {
  const h = await busy(t, "我觉得可以");
  await h.send("停一下");
  assert.equal(h.live.some(event => event.type === "message.aside"), false);
  h.release();
  await h.run.completion;
  assert.match(h.turns[1]!, /停一下/u);
});

test("pausing the turn keeps the answered exchange and holds the other queued messages", async t => {
  const h = await busy(t, "CHAT\n在呢");
  await h.runtime.enqueue("之后再整理一下");
  await h.send("在吗");
  h.runtime.cancelRun(h.run.runId, "paused");
  h.release();
  await h.run.completion;
  await h.runtime.waitForIdle();
  assert.deepEqual(h.runtime.getSnapshot().queuedMessages?.map(message => message.content), ["之后再整理一下"]);
  assert.deepEqual(h.outline(await h.saved(), []).slice(-2), ["你:在吗", "在呢"]);
  assert.equal(h.turns.length, 1);
});

test("reads the verdict line and rejects anything else", () => {
  assert.deepEqual(parsePersonalSideReply("**SAME**\n“好，停下”"), { kind: "same", reply: "好，停下" });
  assert.deepEqual(parsePersonalSideReply("chat: 哈哈"), { kind: "chat", reply: "哈哈" });
  for (const text of ["", "CHAT", "好的", `CHAT\n${"长".repeat(601)}`]) assert.equal(parsePersonalSideReply(text), undefined);
});
