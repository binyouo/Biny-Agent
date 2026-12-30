import { removeTestRoot as rm } from "./helpers/memoryOwnerCleanup.js";
import { testModel } from "./helpers/model.js";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { AgentSession } from "../src/agent/AgentSession.js";
import { defaultConfig } from "../src/config/schema.js";
import { BINY_AGENT_DIR_ENV } from "../src/config/paths.js";
import { PermissionManager } from "../src/permission/PermissionManager.js";
import { SessionRecorder } from "../src/session/recorder.js";
import { readSessionEvents } from "../src/session/events.js";
import { replaySession } from "../src/session/replay.js";
import { ensureAgentDirs, sessionFilePath } from "../src/session/store.js";
import { ToolRegistry } from "../src/tools/registry.js";
import { personalStateDir, writePersonalMainPointer } from "../src/runtime/personalMain.js";
import { personalCheckInAutomationId, personalCheckInContext } from "../src/runtime/personalCheckIn.js";
import { personalCheckInAutomationId as desktopCheckInId } from "../src/desktop/protocol.js";
import {
  enqueuePersonalNotice, isQuietNotice, releaseDeferredNotices, listPersonalNotices, PersonalNoticeDeliverer, personalNoticeRunId
} from "../src/runtime/personalNotices.js";
import type { AgentRunOutcome, InteractiveRuntimeHandle, SubmittedAgentRun } from "../src/runtime/InteractiveAgentRuntime.js";
import type { AssistantNotice } from "../src/agent/types.js";

async function temporaryRoot(t: { after(fn: () => Promise<void>): void }): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-personal-notices-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  // 主对话指针和通知队列是全局的；每个用例从空的个人助手状态开始。
  await rm(personalStateDir(), { recursive: true, force: true });
  await ensureAgentDirs(root);
  return root;
}

async function createMain(root: string, sessionId = "main-chat"): Promise<string> {
  const file = sessionFilePath(root, sessionId);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, "");
  await writePersonalMainPointer(root, sessionId, root);
  return sessionId;
}

test("results are queued once, quiet ones are only recorded, and the notification block and secrets are removed", async (t) => {
  await temporaryRoot(t);
  const secret = "sk-proj-noticequeue1234567890abcdefgh";
  assert.equal(await enqueuePersonalNotice({ key: "task:a", kind: "task", title: "整理报税材料",
    content: `整理好了，放在 tax-2026。token ${secret}\n<biny_notification>整理好了</biny_notification>` }), "queued");
  assert.equal(await enqueuePersonalNotice({ key: "task:a", kind: "task", title: "整理报税材料", content: "again" }), "duplicate");
  for (const [key, content] of [["routine:1", "(no output)"], ["routine:2", "HEARTBEAT_OK"], ["routine:3", "  "]] as const) {
    assert.equal(await enqueuePersonalNotice({ key, kind: "routine", title: "主动问候", content }), "skipped");
  }
  const notices = await listPersonalNotices();
  assert.deepEqual(notices.map(notice => [notice.key, notice.status]), [["task:a", "pending"], ["routine:1", "skipped"], ["routine:2", "skipped"], ["routine:3", "skipped"]]);
  assert.equal(notices[0]!.content.includes(secret), false);
  assert.equal(notices[0]!.content.includes("biny_notification"), false);
  assert.match(notices[0]!.content, /^整理好了，放在 tax-2026。/u);
  assert.equal(isQuietNotice("Nothing needs attention. HEARTBEAT_OK"), true);
  assert.equal(isQuietNotice("周五记得回房东"), false);
  assert.equal(personalCheckInAutomationId, desktopCheckInId, "the Host and Desktop agree on the check-in id");
});

interface FakeMain { runtime: InteractiveRuntimeHandle; posted: Array<{ notice: AssistantNotice; runId: string | undefined }>; setBusy(busy: boolean): void }

function fakeMain(): FakeMain {
  let busy = false;
  const posted: FakeMain["posted"] = [];
  const runtime = {
    getSnapshot: () => ({ state: busy ? { kind: "runs" } : { kind: "idle" }, queuedMessages: [] }),
    submitNoticeTurn: (notice: AssistantNotice, ids: { runId?: string }): SubmittedAgentRun => {
      posted.push({ notice, runId: ids.runId });
      const outcome = { runId: ids.runId!, durationMs: 1, status: "completed", stopReason: "model_stop", steps: 0, output: notice.content } as AgentRunOutcome;
      return { runId: ids.runId!, completion: Promise.resolve(outcome) } as SubmittedAgentRun;
    }
  } as unknown as InteractiveRuntimeHandle;
  return { runtime, posted, setBusy: (value) => { busy = value; } };
}

/** 按真实顺序把结论写进会话文件；可以在写之前或写完之后失败。 */
function sessionMain(root: string, sessionId: string, outcomes: Array<"completed" | "failed" | "written-but-failed"> = []): { runtime: InteractiveRuntimeHandle; runIds: string[] } {
  const runIds: string[] = [];
  const runtime = {
    getSnapshot: () => ({ state: { kind: "idle" }, queuedMessages: [] }),
    submitNoticeTurn: (notice: AssistantNotice, ids: { runId?: string }): SubmittedAgentRun => {
      runIds.push(ids.runId!);
      const result = outcomes.shift() ?? "completed";
      const completion = (async (): Promise<AgentRunOutcome> => {
        if (result !== "failed") {
          const recorder = new SessionRecorder(root, sessionId);
          await recorder.recordAndFlush({ type: "assistant_message", content: notice.content, metadata: notice.metadata });
          await recorder.close();
        }
        return { runId: ids.runId!, durationMs: 1, status: result === "completed" ? "completed" : "failed", stopReason: "model_stop", steps: 0, output: "" } as AgentRunOutcome;
      })();
      return { runId: ids.runId!, completion } as SubmittedAgentRun;
    }
  } as unknown as InteractiveRuntimeHandle;
  return { runtime, runIds };
}

async function postedIn(root: string, sessionId: string): Promise<string[]> {
  return (await readSessionEvents(sessionFilePath(root, sessionId))).flatMap(event => event.type === "assistant_message" ? [event.content] : []);
}

async function settle(deliverer: PersonalNoticeDeliverer): Promise<void> {
  for (let index = 0; index < 50 && deliverer.hasActiveWork(); index += 1) await new Promise(resolve => setTimeout(resolve, 10));
}

test("pending results are posted to the main conversation only while it is idle, in order, without a model turn", async (t) => {
  const root = await temporaryRoot(t);
  const main = fakeMain();
  const resolved: string[] = [];
  const deliverer = new PersonalNoticeDeliverer({
    persistenceRoot: () => root,
    resolveRuntime: async (sessionId) => { resolved.push(sessionId); return main.runtime; },
    canStart: () => true,
    admit: async (_sessionId, execute) => await execute(),
    intervalMs: 60_000
  });
  t.after(() => deliverer.stop());
  await enqueuePersonalNotice({ key: "task:a", kind: "task", title: "整理报税材料", content: "整理好了。" });
  await enqueuePersonalNotice({ key: "routine:1", kind: "routine", title: "主动问候", content: "周五前记得回房东的续租邮件。" });
  deliverer.start();
  await settle(deliverer);
  assert.deepEqual(main.posted, [], "nothing is posted before there is a main conversation");

  await createMain(root);
  main.setBusy(true);
  deliverer.requestTick();
  await settle(deliverer);
  assert.deepEqual(main.posted, [], "a reply in progress is not interrupted");

  main.setBusy(false);
  deliverer.requestTick();
  await settle(deliverer);
  assert.deepEqual(main.posted.map(item => item.notice.content), ["整理好了。", "周五前记得回房东的续租邮件。"]);
  assert.deepEqual(main.posted.map(item => item.runId), [personalNoticeRunId("task:a"), personalNoticeRunId("routine:1")]);
  assert.deepEqual(main.posted[0]!.notice.metadata, { notice: { key: "task:a", kind: "task", title: "整理报税材料", sourceId: undefined, replyTo: undefined, createdAt: (await listPersonalNotices())[0]!.createdAt } });
  assert.ok(resolved.every(sessionId => sessionId === "main-chat"));
  const notices = await listPersonalNotices();
  assert.deepEqual(notices.map(notice => [notice.status, notice.sessionId]), [["delivered", "main-chat"], ["delivered", "main-chat"]]);

  deliverer.requestTick();
  await settle(deliverer);
  assert.equal(main.posted.length, 2, "delivered results are not posted again");

  // 结论可能出自别的项目的 Host：它们只入队，由主对话所在的 Host 贴出。
  const elsewhere = new PersonalNoticeDeliverer({
    persistenceRoot: () => path.join(root, "other-project"),
    resolveRuntime: async () => { throw new Error("a project without the main conversation must not post"); },
    canStart: () => true, admit: async (_sessionId, execute) => await execute(), intervalMs: 60_000
  });
  t.after(() => elsewhere.stop());
  await enqueuePersonalNotice({ key: "task:b", kind: "task", title: "比较酒店", content: "银座那家最划算。" });
  elsewhere.start();
  await settle(elsewhere);
  deliverer.requestTick();
  await settle(deliverer);
  assert.deepEqual(main.posted.map(item => item.notice.content).at(-1), "银座那家最划算。");
});

test("a posted result is an ordinary assistant message: on disk, in the replayed context and with its source", async (t) => {
  const root = await temporaryRoot(t);
  const previous = process.env[BINY_AGENT_DIR_ENV];
  process.env[BINY_AGENT_DIR_ENV] = path.join(root, "global");
  await ensureAgentDirs(root);
  const config = structuredClone(defaultConfig);
  config.context.memory.useMemories = false;
  config.context.memory.generateMemories = false;
  const agent = new AgentSession({ workspaceRoot: root, config,
    model: testModel({ provider: "fixture", modelId: "fixture", stream: async () => { throw new Error("Posting a result must not call the model"); } }),
    permissionManager: new PermissionManager({ ...config.permission, source: "test" }), toolRegistry: new ToolRegistry(), recorder: new SessionRecorder(root) });
  t.after(async () => {
    await agent.close();
    if (previous === undefined) delete process.env[BINY_AGENT_DIR_ENV]; else process.env[BINY_AGENT_DIR_ENV] = previous;
  });
  await agent.initialize();
  const metadata = { notice: { key: "task:a", kind: "task", title: "整理报税材料" } };
  const yielded: string[] = [];
  for await (const event of agent.postNotice({ content: "整理好了，放在 tax-2026。", metadata }, { runId: "notice-run", turnId: "notice-turn" })) yielded.push(event.type);
  assert.deepEqual(yielded, ["assistant.completed", "status", "done"]);
  const file = agent.getSessionRecorder().filePath;
  const events = await readSessionEvents(file);
  const assistant = events.find(event => event.type === "assistant_message");
  assert.ok(assistant?.type === "assistant_message");
  assert.equal(assistant.content, "整理好了，放在 tax-2026。");
  assert.deepEqual(assistant.metadata, metadata);
  assert.ok(assistant.messageId, "the message has an id the timeline can key on");
  assert.ok(events.some(event => event.type === "turn_status" && event.status === "completed"));
  assert.equal(events.some(event => event.type === "user_message"), false, "no user message is invented");
  const replay = await replaySession(file);
  assert.deepEqual(replay.messages.map(message => message.role), ["assistant"], "the next turn sees it as its own message");
});

test("the check-in gets the recent main conversation and the tasks it started, not old check-in prompts", async (t) => {
  const root = await temporaryRoot(t);
  assert.equal(await personalCheckInContext(root, { listTasks: () => [] }), undefined, "an ordinary workspace has no main conversation");
  const sessionId = await createMain(root);
  const recorder = new SessionRecorder(root, sessionId);
  await recorder.recordAndFlush({ type: "user_message", content: "房东的续租邮件周五前要回", time: "2026-12-07T02:00:00.000Z" });
  await recorder.recordAndFlush({ type: "assistant_message", content: "好，周五前提醒你。<biny_notification>记下了</biny_notification>", time: "2026-12-07T02:00:05.000Z" });
  await recorder.recordAndFlush({ type: "user_message", content: "[Scheduled check-in] old prompt", metadata: { source: "auto" }, time: "2026-12-08T01:30:00.000Z" });
  await recorder.close();
  const context = await personalCheckInContext(root, {
    listTasks: (id, limit) => {
      assert.equal(id, sessionId);
      assert.ok(limit > 0);
      return [{ taskRunId: "t1", workspaceId: "w", status: "needs_approval", task: { description: "比较银座附近的酒店" }, createdAt: "2026-12-10T01:00:00.000Z", updatedAt: "2026-12-10T02:42:00.000Z", revision: 1 }];
    }
  }, new Date("2026-12-10T05:00:00.000Z"));
  assert.ok(context);
  assert.match(context, /user: 房东的续租邮件周五前要回/u);
  assert.match(context, /you: 好，周五前提醒你。/u);
  assert.doesNotMatch(context, /biny_notification|old prompt/u);
  assert.match(context, /needs_approval: 比较银座附近的酒店/u);
  assert.match(context, new RegExp(`history search "<keywords>" --session ${sessionId}`, "u"));
});

test("only a later user message in the current main conversation releases deferred results", async t => {
  const root = await temporaryRoot(t);
  const session = await createMain(root);
  const now = new Date();
  const result = { key: "task:later", kind: "task" as const, title: "资料", content: "整理好了" };
  assert.equal(await enqueuePersonalNotice(result, now, true), "deferred");
  await releaseDeferredNotices(root, "other", now.toISOString());
  await releaseDeferredNotices(root, session, new Date(now.getTime() - 1000).toISOString());
  assert.equal((await listPersonalNotices())[0]?.status, "deferred");
  await releaseDeferredNotices(root, session, now.toISOString());
  assert.equal((await listPersonalNotices())[0]?.status, "pending");
});

test("a result that fails to post is retried under a new run and does not hold back the next one", async t => {
  const root = await temporaryRoot(t);
  await createMain(root);
  const main = sessionMain(root, "main-chat", ["failed"]);
  let now = Date.now();
  const deliverer = new PersonalNoticeDeliverer({ persistenceRoot: () => root, resolveRuntime: async () => main.runtime, canStart: () => true,
    admit: async (_id, execute) => await execute(), intervalMs: 60_000, now: () => now });
  t.after(() => deliverer.stop());
  await enqueuePersonalNotice({ key: "task:a", kind: "task", title: "一", content: "第一条" });
  await enqueuePersonalNotice({ key: "task:b", kind: "task", title: "二", content: "第二条" });
  deliverer.start();
  await settle(deliverer);
  assert.deepEqual(await postedIn(root, "main-chat"), ["第二条"]);
  assert.deepEqual((await listPersonalNotices()).map(notice => notice.status), ["pending", "delivered"]);
  deliverer.requestTick();
  await settle(deliverer);
  assert.equal(main.runIds.length, 2, "the failed one waits before it is tried again");
  now += 20_000;
  deliverer.requestTick();
  await settle(deliverer);
  assert.deepEqual(await postedIn(root, "main-chat"), ["第二条", "第一条"]);
  assert.deepEqual(main.runIds, [personalNoticeRunId("task:a"), personalNoticeRunId("task:b"), personalNoticeRunId("task:a", 2)]);
});

test("a result already in the conversation only gets its receipt, also after the main conversation moved", async t => {
  const root = await temporaryRoot(t);
  await createMain(root, "old-main");
  const old = sessionMain(root, "old-main", ["written-but-failed"]);
  const start = (runtime: InteractiveRuntimeHandle, now = Date.now()): PersonalNoticeDeliverer => {
    const deliverer = new PersonalNoticeDeliverer({ persistenceRoot: () => root, resolveRuntime: async () => runtime, canStart: () => true,
      admit: async (_id, execute) => await execute(), intervalMs: 60_000, now: () => now });
    t.after(() => deliverer.stop());
    deliverer.start();
    return deliverer;
  };
  await enqueuePersonalNotice({ key: "task:a", kind: "task", title: "一", content: "只该出现一次" });
  const before = start(old.runtime);
  await settle(before);
  before.stop();
  assert.equal((await listPersonalNotices())[0]?.status, "pending");

  await createMain(root, "new-main");
  const next = sessionMain(root, "new-main");
  await settle(start(next.runtime));
  assert.deepEqual(next.runIds, []);
  assert.deepEqual(await postedIn(root, "old-main"), ["只该出现一次"]);
  assert.deepEqual((await listPersonalNotices()).map(notice => [notice.status, notice.sessionId]), [["delivered", "old-main"]]);
});

test("a result that never reached the previous main conversation is posted to the new one after a grace period", async t => {
  const root = await temporaryRoot(t);
  await createMain(root, "old-main");
  const old = sessionMain(root, "old-main", ["failed"]);
  let now = Date.now();
  let current = old.runtime;
  const deliverer = new PersonalNoticeDeliverer({ persistenceRoot: () => root, resolveRuntime: async () => current, canStart: () => true,
    admit: async (_id, execute) => await execute(), intervalMs: 60_000, now: () => now });
  t.after(() => deliverer.stop());
  await enqueuePersonalNotice({ key: "task:a", kind: "task", title: "一", content: "换了主对话也要到" });
  deliverer.start();
  await settle(deliverer);
  await createMain(root, "new-main");
  const next = sessionMain(root, "new-main");
  current = next.runtime;
  now += 60_000;
  deliverer.requestTick();
  await settle(deliverer);
  assert.deepEqual(next.runIds, [], "another Host could still be writing it");
  now += 5 * 60_000;
  deliverer.requestTick();
  await settle(deliverer);
  assert.deepEqual(await postedIn(root, "new-main"), ["换了主对话也要到"]);
});
