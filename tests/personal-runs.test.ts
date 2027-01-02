/** 个人助手的后台运行：隐藏会话、追加指令、停止、等授权超时、重启后中断，以及结论贴回主对话。 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { readSessionCatalogRecord } from "../src/session/catalog.js";
import { ensureAgentDirs } from "../src/session/store.js";
import type { AgentRuntimeUpdate } from "../src/runtime/agentEvents.js";
import type { InteractiveRuntimeHandle } from "../src/runtime/InteractiveAgentRuntime.js";
import { personalStateDir, writePersonalMainPointer } from "../src/runtime/personalMain.js";
import { listPersonalNotices } from "../src/runtime/personalNotices.js";
import { listPersonalRuns, PersonalRunService, type PersonalRun } from "../src/runtime/personalRuns.js";

async function temporaryRoot(t: { after(fn: () => Promise<void>): void }): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-personal-runs-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  // 运行记录和通知队列是全局的；每个用例从空的个人助手状态开始。
  await rm(personalStateDir(), { recursive: true, force: true });
  await ensureAgentDirs(root);
  await writePersonalMainPointer(root, "main-chat");
  return root;
}

/** 一个只记录调用、由测试驱动回合结束的会话 runtime。 */
class FakeSession {
  readonly submitted: Array<{ input: string; source?: string; context?: string; runId: string }> = [];
  readonly steered: string[] = [];
  readonly cancelled: string[] = [];
  waiting = false;
  queued = 0;
  private current: string | undefined;
  private count = 0;
  private readonly listeners = new Set<(update: AgentRuntimeUpdate) => void>();

  constructor(readonly sessionId: string) {}

  readonly runtime = {
    getSnapshot: () => this.snapshot(),
    subscribe: (listener: (update: AgentRuntimeUpdate) => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); },
    submitPrompt: (input: string, _attachments: unknown, ids?: { continuationSource?: string }, context?: string) => {
      const runId = `run-${++this.count}`;
      this.submitted.push({ input, source: ids?.continuationSource, context, runId });
      this.start(runId);
      return { runId, completion: new Promise(() => undefined) };
    },
    steer: async (input: string) => { if (!this.current) throw new Error("There is no active run to receive a queued message."); this.steered.push(input); },
    cancelRun: (runId: string) => { this.cancelled.push(runId); this.end(runId, "cancelled"); return true; }
  } as unknown as InteractiveRuntimeHandle;

  start(runId: string): void {
    this.current = runId;
    this.emit({ type: "run.started", runId });
  }

  /** 结束当前一轮：先回到空闲，再发结束事件，与真实 runtime 的顺序一致。 */
  end(runId: string, status: "completed" | "failed" | "cancelled", output?: string): void {
    if (output !== undefined) this.emit({ type: "assistant.completed", runId, content: output });
    this.current = undefined;
    this.waiting = false;
    if (status === "completed") this.emit({ type: "run.completed", runId, durationMs: 1 });
    else if (status === "failed") this.emit({ type: "run.failed", runId, durationMs: 1, error: "model unavailable" });
    else this.emit({ type: "run.cancelled", runId, durationMs: 1, reason: "cancelled" });
  }

  /** 停在授权请求上，或你批准后接着做。 */
  hold(waiting: boolean): void {
    this.waiting = waiting;
    this.emit({ type: "permission.requested", runId: this.current });
  }

  finishCurrent(output: string): void { this.end(this.current!, "completed", output); }

  private snapshot(): ReturnType<InteractiveRuntimeHandle["getSnapshot"]> {
    const state = this.current
      ? { kind: "runs", activeRun: { runId: this.current }, pendingPermission: this.waiting ? { requestId: "p1" } : undefined }
      : { kind: "idle" };
    return { info: { sessionId: this.sessionId }, state, queuedMessages: Array.from({ length: this.queued }, () => ({})) } as unknown as ReturnType<InteractiveRuntimeHandle["getSnapshot"]>;
  }

  private emit(event: Record<string, unknown>): void {
    const update = { event: { sessionId: this.sessionId, timestamp: new Date().toISOString(), ...event }, snapshot: this.snapshot() } as unknown as AgentRuntimeUpdate;
    for (const listener of [...this.listeners]) listener(update);
  }
}

function service(root: string, sessions: FakeSession[], overrides: { now?: () => number; intervalMs?: number } = {}): { runs: PersonalRunService; notices: number[] } {
  const notices: number[] = [];
  let next = 0;
  const runs = new PersonalRunService({
    persistenceRoot: () => root,
    createRuntime: async () => sessions[next++]!.runtime,
    canStart: () => true,
    onNotice: () => notices.push(Date.now()),
    intervalMs: overrides.intervalMs ?? 60_000,
    now: overrides.now
  });
  return { runs, notices };
}

async function settled(runs: PersonalRunService): Promise<void> {
  for (let index = 0; index < 100 && runs.hasActiveWork(); index += 1) await new Promise(resolve => setTimeout(resolve, 5));
}

async function record(runId: string): Promise<PersonalRun | undefined> {
  return (await listPersonalRuns()).find(run => run.runId === runId);
}

test("a background run gets its own hidden conversation and its final reply is posted to the main conversation", async (t) => {
  const root = await temporaryRoot(t);
  const session = new FakeSession("bg-session-1");
  const { runs, notices } = service(root, [session]);
  runs.start();
  t.after(() => runs.stop());
  const started = await runs.dispatch({ title: "订周五东京的酒店", task: "比较银座附近三家酒店，预算每晚 2 万日元，选好后预订。", parentSessionId: "main-chat" });
  assert.equal(started.status, "running");
  assert.equal(started.sessionId, "bg-session-1");
  assert.deepEqual((await readSessionCatalogRecord(root, "bg-session-1"))?.background, { kind: "run", sourceId: started.runId }, "hidden from the sidebar and the phone");
  assert.equal(session.submitted[0]!.input, "比较银座附近三家酒店，预算每晚 2 万日元，选好后预订。");
  assert.equal(session.submitted[0]!.source, `personal-run:${started.runId}`, "runs as an unattended turn under the personal rules");
  assert.match(session.submitted[0]!.context ?? "", /BACKGROUND RUN[\s\S]*main-chat/u);

  session.finishCurrent("订好了：银座 Hotel A，周五一晚 1.8 万日元，确认号 AB123。");
  await settled(runs);
  assert.equal((await record(started.runId))?.status, "completed");
  const [notice] = await listPersonalNotices();
  assert.deepEqual([notice?.key, notice?.kind, notice?.title, notice?.content], [`run:${started.runId}`, "task", "订周五东京的酒店", "订好了：银座 Hotel A，周五一晚 1.8 万日元，确认号 AB123。"]);
  assert.equal(notices.length, 1, "the main conversation's Host is asked to post it");
});

test("a correction during the run is steered in; one that lands as the run ends runs next, and that result is the one posted", async (t) => {
  const root = await temporaryRoot(t);
  const session = new FakeSession("bg-session-2");
  const { runs } = service(root, [session]);
  runs.start();
  t.after(() => runs.stop());
  const started = await runs.dispatch({ title: "整理报税材料", task: "整理 2026 年的报税材料。", parentSessionId: "main-chat" });
  await runs.message(started.runId, "医疗费的收据也放进去");
  assert.deepEqual(session.steered, ["医疗费的收据也放进去"]);

  // 运行时把来不及插进去的指令排成下一轮：会话先空闲但有排队消息，再自己开下一轮。
  session.queued = 1;
  session.finishCurrent("第一版整理好了。");
  assert.equal(runs.hasActiveWork(), true, "it waits for the queued round");
  session.queued = 0;
  session.start("run-queued");
  session.finishCurrent("整理好了，医疗费收据也在里面，放在 tax-2026。");
  await settled(runs);
  assert.equal((await listPersonalNotices())[0]?.content, "整理好了，医疗费收据也在里面，放在 tax-2026。");
  await assert.rejects(runs.message(started.runId, "再加一点"), /not running/u);
});

test("stopping a run cancels it without posting anything; a failed run says it did not finish", async (t) => {
  const root = await temporaryRoot(t);
  const stopped = new FakeSession("bg-session-3");
  const failed = new FakeSession("bg-session-4");
  const { runs } = service(root, [stopped, failed]);
  runs.start();
  t.after(() => runs.stop());
  const first = await runs.dispatch({ title: "查机票", task: "查下周去大阪的机票。", parentSessionId: "main-chat" });
  await runs.stopRun(first.runId);
  await settled(runs);
  assert.deepEqual(stopped.cancelled, ["run-1"]);
  assert.equal((await record(first.runId))?.status, "cancelled");
  assert.deepEqual(await listPersonalNotices(), [], "the main conversation asked for it, so nothing is posted");
  await assert.rejects(runs.stopRun("../../config"), /Unknown background run/u, "run ids never become file paths");

  const second = await runs.dispatch({ title: "比价", task: "比较三家店的价格。", parentSessionId: "main-chat" });
  failed.end("run-1", "failed");
  await settled(runs);
  assert.equal((await record(second.runId))?.status, "failed");
  assert.match((await listPersonalNotices())[0]?.content ?? "", /^「比价」没做完：model unavailable/u);
});

test("a run waiting for approval is marked waiting and is cancelled after a day without an answer", async (t) => {
  const root = await temporaryRoot(t);
  const session = new FakeSession("bg-session-5");
  let now = Date.parse("2026-12-11T08:00:00.000Z");
  const { runs } = service(root, [session], { now: () => now, intervalMs: 5 });
  runs.start();
  t.after(() => runs.stop());
  const started = await runs.dispatch({ title: "订酒店", task: "订周五的酒店。", parentSessionId: "main-chat" });
  session.waiting = true;
  for (let index = 0; index < 100 && (await record(started.runId))?.status !== "waiting"; index += 1) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal((await record(started.runId))?.waitingSince, "2026-12-11T08:00:00.000Z");
  now += 23 * 60 * 60_000;
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual(session.cancelled, [], "still within a day");
  now += 2 * 60 * 60_000;
  await settled(runs);
  assert.deepEqual(session.cancelled, ["run-1"]);
  assert.equal((await record(started.runId))?.status, "cancelled");
  assert.match((await listPersonalNotices())[0]?.content ?? "", /「订酒店」在等你确认，等了一天没等到/u);
});

test("a run shows that it waits for you as soon as it asks, not at the next check", async (t) => {
  const root = await temporaryRoot(t);
  const session = new FakeSession("bg-session-6");
  const { runs } = service(root, [session]);
  runs.start();
  t.after(() => runs.stop());
  const { runId } = await runs.dispatch({ title: "订酒店", task: "订周五的酒店。", parentSessionId: "main-chat" });
  const becomes = async (status: string): Promise<void> => {
    for (let index = 0; index < 100 && (await record(runId))?.status !== status; index += 1) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal((await record(runId))?.status, status);
  };
  session.hold(true);
  await becomes("waiting");
  session.hold(false);
  await becomes("running");
  session.finishCurrent("订好了。");
  await settled(runs);
  assert.equal((await record(runId))?.status, "completed");
});

test("runs left unfinished by a previous Host are reported as interrupted, only by their own project", async (t) => {
  const root = await temporaryRoot(t);
  const other = await mkdtemp(path.join(os.tmpdir(), "biny-personal-runs-other-"));
  t.after(async () => { await rm(other, { recursive: true, force: true }); });
  const base = { title: "订酒店", status: "waiting", sessionId: "s", parentSessionId: "main-chat", createdAt: "2026-12-11T08:00:00.000Z", updatedAt: "2026-12-11T08:00:00.000Z" };
  await mkdir(path.join(personalStateDir(), "runs"), { recursive: true });
  await writeFile(path.join(personalStateDir(), "runs", "bg-aaaaaaaaaaaa.json"), JSON.stringify({ ...base, runId: "bg-aaaaaaaaaaaa", persistenceRoot: root }));
  await writeFile(path.join(personalStateDir(), "runs", "bg-bbbbbbbbbbbb.json"), JSON.stringify({ ...base, runId: "bg-bbbbbbbbbbbb", persistenceRoot: other }));
  const { runs } = service(root, []);
  runs.start();
  t.after(() => runs.stop());
  for (let index = 0; index < 100 && (await listPersonalNotices()).length === 0; index += 1) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal((await record("bg-aaaaaaaaaaaa"))?.status, "failed");
  assert.equal((await record("bg-bbbbbbbbbbbb"))?.status, "waiting", "another project's Host owns that one");
  assert.match((await listPersonalNotices())[0]?.content ?? "", /做到一半 Biny 重启了/u);
});

test("background runs and messages queued behind an unattended turn stay unattended; ordinary turns do not", async () => {
  const { isUnattendedContinuation } = await import("../src/runtime/InteractiveAgentRuntime.js");
  for (const source of ["personal-run:bg-aaaaaaaaaaaa", "personal-followup:original", "auto:message_queue", "automation:personal-check-in", "task-report:x"]) assert.equal(isUnattendedContinuation(source), true, source);
  for (const source of [undefined, "message_queue", "notice:task"]) assert.equal(isUnattendedContinuation(source), false, String(source));
});

test("a background marker is kept on the session record and survives later metadata changes", async (t) => {
  const root = await temporaryRoot(t);
  const { markBackgroundSession } = await import("../src/runtime/personalRuns.js");
  const { updateSessionCatalogMetadata, writeSessionCatalogRecord } = await import("../src/session/catalog.js");
  await markBackgroundSession(root, "fresh-session", { kind: "check-in", sourceId: "personal-check-in" });
  assert.deepEqual((await readSessionCatalogRecord(root, "fresh-session"))?.background, { kind: "check-in", sourceId: "personal-check-in" });
  const now = new Date().toISOString();
  await writeSessionCatalogRecord(root, { version: 1, sessionId: "titled", rootSessionId: "titled", title: "比价", createdAt: now, updatedAt: now });
  await markBackgroundSession(root, "titled", { kind: "run", sourceId: "bg-aaaaaaaaaaaa" });
  await updateSessionCatalogMetadata(root, "titled", { pinned: true });
  const record = await readSessionCatalogRecord(root, "titled");
  assert.deepEqual([record?.title, record?.pinned, record?.background?.kind], ["比价", true, "run"]);
  await assert.rejects(writeSessionCatalogRecord(root, { version: 1, sessionId: "bad", rootSessionId: "bad", background: { kind: "other" } as never, createdAt: now, updatedAt: now }), /background marker/u);
});

test("a project that is neither the personal project nor the main conversation's cannot dispatch background runs", async (t) => {
  const root = await temporaryRoot(t);
  const other = await mkdtemp(path.join(os.tmpdir(), "biny-personal-runs-elsewhere-"));
  t.after(async () => { await rm(other, { recursive: true, force: true }); });
  const session = new FakeSession("bg-elsewhere");
  const { runs } = service(other, [session]);
  runs.start();
  t.after(() => runs.stop());
  await assert.rejects(runs.dispatch({ title: "订酒店", task: "订周五的酒店。", parentSessionId: "main-chat" }), /personal assistant/u);
  assert.deepEqual(session.submitted, []);
  assert.deepEqual(await listPersonalRuns(), []);
  assert.ok(root);
});

test("关闭主动汇报后，派发结果保留到下次用户发言", async t => {
  const root = await temporaryRoot(t);
  const { writePersonalRunSettings, defaultPersonalRunSettings } = await import("../src/runtime/personalPolicy.js");
  await writePersonalRunSettings({ ...defaultPersonalRunSettings, reportResults: false });
  const session = new FakeSession("bg-deferred");
  const { runs, notices } = service(root, [session]);
  runs.start();
  t.after(() => runs.stop());
  await runs.dispatch({ title: "价格", task: "查价格", parentSessionId: "main-chat" });
  session.finishCurrent("已降价");
  await settled(runs);
  assert.equal(notices.length, 0);
  assert.equal((await listPersonalNotices())[0]?.status, "deferred");
});

test("a result that could not be queued is sent after a restart without running the task again", async (t) => {
  const root = await temporaryRoot(t);
  const session = new FakeSession("bg-unsent");
  const first = service(root, [session]);
  first.runs.start();
  const started = await first.runs.dispatch({ title: "比价", task: "比较三家店。", parentSessionId: "main-chat" });
  // 只有通知队列写不进去；运行记录照常落盘。
  const queue = path.join(personalStateDir(), "notices");
  await writeFile(queue, "not a directory");
  session.finishCurrent("第二家最便宜。");
  await settled(first.runs);
  first.runs.stop();
  assert.equal((await record(started.runId))?.status, "completed");
  assert.equal((await record(started.runId))?.unsentResult, "第二家最便宜。");

  await rm(queue);
  const second = service(root, []);
  second.runs.start();
  t.after(() => second.runs.stop());
  for (let index = 0; index < 100 && (await record(started.runId))?.unsentResult !== undefined; index += 1) await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual((await listPersonalNotices()).map(notice => [notice.key, notice.content, notice.status]), [[`run:${started.runId}`, "第二家最便宜。", "pending"]]);
  assert.equal(second.notices.length, 1);
  assert.equal(session.submitted.length, 1, "the task itself does not run again");
  assert.equal((await record(started.runId))?.unsentResult, undefined);
});

test("a result that could not be queued is retried while the Host keeps running", async (t) => {
  const root = await temporaryRoot(t);
  const session = new FakeSession("bg-unsent-live");
  const { runs } = service(root, [session], { intervalMs: 5 });
  runs.start();
  t.after(() => runs.stop());
  await runs.dispatch({ title: "比价", task: "比较三家店。", parentSessionId: "main-chat" });
  const queue = path.join(personalStateDir(), "notices");
  await writeFile(queue, "not a directory");
  session.finishCurrent("第二家最便宜。");
  await settled(runs);
  await rm(queue);
  for (let index = 0; index < 200 && (await listPersonalNotices()).length === 0; index += 1) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal((await listPersonalNotices())[0]?.content, "第二家最便宜。");
});

test("shortening a long result keeps the reason and quick replies written at its end", async (t) => {
  const root = await temporaryRoot(t);
  const session = new FakeSession("bg-long");
  const { runs } = service(root, [session]);
  runs.start();
  t.after(() => runs.stop());
  await runs.dispatch({ title: "调研", task: "写一份调研。", parentSessionId: "main-chat" });
  session.finishCurrent(`${"长".repeat(9_000)}\n[[why: 你昨天让我查的]]\n[[replies: 好 | 再细一点]]`);
  await settled(runs);
  const [notice] = await listPersonalNotices();
  assert.equal(notice?.content, `${"长".repeat(8_000)}…`);
  assert.equal(notice?.why, "你昨天让我查的");
  assert.deepEqual(notice?.replies, ["好", "再细一点"]);
});
