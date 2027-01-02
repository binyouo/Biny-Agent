/** 项目对话派出的事：隐藏会话、排队、补充要求回到原会话、重启后接着做、合并、先问你的步骤，以及给项目对话看的清单。 */
import assert from "node:assert/strict";
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { readSessionCatalogRecord } from "../src/session/catalog.js";
import { ensureAgentDirs, sessionFilePath } from "../src/session/store.js";
import type { AgentRuntimeUpdate } from "../src/runtime/agentEvents.js";
import { WorktreeDirtyError } from "../src/runtime/host/worktree.js";
import type { InteractiveRuntimeHandle } from "../src/runtime/InteractiveAgentRuntime.js";
import { projectInstructionsPrompt, projectPreferenceRules, readProjectPreferences, writeProjectPreferences } from "../src/runtime/projectPreferences.js";
import { readProjectMainPointer, writeProjectMainPointer } from "../src/runtime/projectMain.js";
import { attentionKey, conversationAsks, listProjectWork, projectFileRules, projectWorkGate, projectWorkerGate, projectWorkNextInput, projectWorkSummaryInput, projectWorkRules, ProjectWorkService, type ProjectWork, type ProjectWorkServiceOptions } from "../src/runtime/projectWork.js";

/** 只记录调用、由测试推动回合的会话；事件和真实 Host 一样交给 service.handle。 */
class FakeSession {
  readonly submitted: Array<{ input: string; source?: string; context?: string; files: string[]; runId: string }> = [];
  readonly steered: string[] = [];
  readonly cancelled: string[] = [];
  service?: ProjectWorkService;
  waiting = false;
  current: string | undefined;
  private count = 0;
  private finish?: (outcome: unknown) => void;

  constructor(readonly sessionId: string) {}

  readonly runtime = {
    getSnapshot: () => this.snapshot(),
    submitPrompt: (input: string, attachments: Array<{ name: string }> = [], ids?: { runId?: string; continuationSource?: string }, context?: string) => {
      const runId = this.start(ids?.runId);
      this.submitted.push({ input, source: ids?.continuationSource, context, files: attachments.map(({ name }) => name), runId });
      return { runId, completion: new Promise(resolve => { this.finish = resolve; }) };
    },
    steer: async (input: string) => { if (!this.current) throw new Error("There is no active run to receive a queued message."); this.steered.push(input); },
    cancelRun: (runId: string) => { this.cancelled.push(runId); this.end("cancelled"); return true; }
  } as unknown as InteractiveRuntimeHandle;

  start(runId?: string): string {
    this.current = runId ?? `${this.sessionId}-run-${++this.count}`;
    this.emit({ type: "run.started" });
    return this.current;
  }

  emit(event: Record<string, unknown>, runId = this.current): void {
    this.service?.handle({ event: { sessionId: this.sessionId, runId, timestamp: new Date().toISOString(), ...event }, snapshot: this.snapshot() } as unknown as AgentRuntimeUpdate);
  }

  end(status: "completed" | "failed" | "cancelled", output?: string): void {
    const runId = this.current;
    if (output !== undefined) this.emit({ type: "assistant.completed", content: output });
    this.current = undefined;
    this.waiting = false;
    this.emit(status === "completed" ? { type: "run.completed" } : status === "failed" ? { type: "run.failed", error: "model unavailable" } : { type: "run.cancelled", reason: "cancelled" }, runId);
    this.finish?.({ status });
  }

  private snapshot(): ReturnType<InteractiveRuntimeHandle["getSnapshot"]> {
    const state = this.current
      ? { kind: "runs", activeRun: { runId: this.current }, pendingPermission: this.waiting ? { requestId: "p1", request: { tool: "Bash", reason: "要推送代码或开 PR，先问你。" } } : undefined }
      : { kind: "idle" };
    return { info: { sessionId: this.sessionId }, state, queuedMessages: [] } as unknown as ReturnType<InteractiveRuntimeHandle["getSnapshot"]>;
  }
}

interface Fixture { root: string; sessions: FakeSession[]; service: ProjectWorkService; restart(): ProjectWorkService; merged: string[] }

async function fixture(t: { after(fn: () => Promise<void>): void }, overrides: Partial<ProjectWorkServiceOptions> = {}): Promise<Fixture> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-project-work-"));
  await ensureAgentDirs(root);
  const sessions: FakeSession[] = [];
  const merged: string[] = [];
  const create = (): ProjectWorkService => {
    const service = new ProjectWorkService({
      persistenceRoot: () => root,
      createRuntime: async (isolated) => {
        const session = new FakeSession(`item-${sessions.length + 1}`);
        session.service = service;
        sessions.push(session);
        return { runtime: session.runtime, branch: isolated ? `biny/${session.sessionId}` : undefined };
      },
      resolveRuntime: async (sessionId) => {
        const session = sessions.find(entry => entry.sessionId === sessionId)!;
        session.service = service;
        return { runtime: session.runtime, branch: `biny/${sessionId}` };
      },
      merge: async (sessionId) => { merged.push(sessionId); },
      canStart: () => true,
      progressIntervalMs: 1,
      ...overrides
    });
    return service;
  };
  const service = create();
  service.start();
  const all = [service];
  t.after(async () => {
    for (const entry of all) entry.stop();
    await tick(20);
    await rm(root, { recursive: true, force: true });
  });
  return { root, sessions, service, merged, restart: () => { const next = create(); all.push(next); next.start(); return next; } };
}

const tick = async (ms = 5): Promise<void> => { await new Promise(resolve => setTimeout(resolve, ms)); };
async function until(check: () => boolean | Promise<boolean>, label: string): Promise<void> {
  for (let index = 0; index < 400; index += 1) {
    if (await check()) return;
    await tick();
  }
  assert.fail(label);
}
const find = async (root: string, workId: string): Promise<ProjectWork> => (await listProjectWork(root)).find(work => work.workId === workId)!;
const start = async (service: ProjectWorkService, title: string, mode: "isolated" | "read" | "in_place" = "isolated"): Promise<ProjectWork> =>
  await service.dispatch({ title, task: `${title}，做完跑测试。`, mode, parentSessionId: "main" });

test("two things said in one sentence become two hidden conversations, each on its own branch", async (t) => {
  const { root, sessions, service } = await fixture(t);
  await writeFile(sessionFilePath(root, "main"), `${JSON.stringify({ type: "user_message", content: "把按钮改成蓝色，再修一下导出", time: new Date().toISOString(), sessionId: "main" })}\n`);
  const [button, exporting] = [await start(service, "把按钮改成蓝色"), await start(service, "修好导出")];
  await until(() => sessions.length === 2 && sessions.every(session => session.submitted.length === 1), "both pieces of work start");
  assert.deepEqual((await readSessionCatalogRecord(root, "item-1"))?.background, { kind: "work", sourceId: button.workId });
  assert.equal((await readSessionCatalogRecord(root, "item-2"))?.title, "修好导出");
  assert.equal(sessions[0]!.submitted[0]!.input, "把按钮改成蓝色，做完跑测试。");
  assert.match(sessions[0]!.submitted[0]!.context ?? "", /own Git worktree on branch biny\/item-1/u);
  await until(async () => (await find(root, exporting.workId)).sessionId === "item-2", "the record names its conversation");
  assert.equal((await find(root, button.workId)).branch, "biny/item-1");

  sessions[0]!.emit({ type: "tool.started", tool: "Bash", description: "跑测试" });
  await until(async () => (await find(root, button.workId)).progress === "跑测试", "the card follows the current step");
  sessions[0]!.end("completed", "改好了。");
  await until(() => sessions[0]!.submitted.length === 2, "work that changed something is checked before the user sees it");
  sessions[0]!.end("completed", "按钮改成蓝色了，测试通过。");
  await until(async () => (await find(root, button.workId)).status === "review", "finished work waits for the user to look");
  assert.equal((await find(root, button.workId)).result, "按钮改成蓝色了，测试通过。");
  assert.equal((await find(root, exporting.workId)).status, "running");
});

test("follow-ups go back to the same conversation while it runs, after it finished and after it failed", async (t) => {
  const { root, sessions, service } = await fixture(t);
  const { workId } = await start(service, "加导出按钮");
  await until(() => sessions[0]?.submitted.length === 1, "it starts");
  await service.message(workId, "放在右上角");
  assert.deepEqual(sessions[0]!.steered, ["放在右上角"]);

  sessions[0]!.end("completed", "加好了。");
  await until(async () => (await find(root, workId)).status === "review", "it finishes");
  await service.message(workId, "刚才那个改成蓝色");
  await until(() => sessions[0]!.submitted.length === 2, "it continues");
  assert.equal(sessions.length, 1, "no new conversation is created");
  assert.equal(sessions[0]!.submitted[1]!.input, "刚才那个改成蓝色");
  assert.equal((await find(root, workId)).status, "running");

  sessions[0]!.end("failed");
  await until(async () => (await find(root, workId)).status === "failed", "the failure shows");
  assert.equal((await find(root, workId)).reason, "model unavailable");
  await service.message(workId, "再试一次");
  await until(() => sessions[0]!.submitted.length === 3, "failed work can be continued");
  assert.deepEqual((await find(root, workId)).requests.map(({ text }) => text).slice(1), ["放在右上角", "刚才那个改成蓝色", "再试一次"]);

  // 失败的事也可以不要了：不再等你处理，之后仍能接着说。
  sessions[0]!.end("failed");
  await until(async () => (await find(root, workId)).status === "failed", "it fails again");
  await service.stopWork(workId);
  assert.equal((await find(root, workId)).status, "cancelled");
});

test("at most three run at once, follow-ups do not wait for a slot, and in-place work runs one at a time", async (t) => {
  const { root, sessions, service } = await fixture(t);
  const works: ProjectWork[] = [];
  for (const title of ["一", "二", "三", "四"]) { works.push(await start(service, title)); await tick(2); }
  await until(() => sessions.length === 3 && sessions.every(session => session.submitted.length === 1), "three start");
  await tick(20);
  assert.equal(sessions.length, 3);
  assert.equal((await find(root, works[3]!.workId)).status, "queued");

  sessions[0]!.end("completed", "好了。");
  await until(() => sessions.length === 4, "the queued one starts when a slot frees");
  await service.message(works[0]!.workId, "再改一下");
  await until(() => sessions[0]!.submitted.length === 2, "a follow-up does not wait");

  const other = await fixture(t);
  await start(other.service, "直接改甲", "in_place");
  await tick(2);
  await start(other.service, "直接改乙", "in_place");
  await start(other.service, "看一眼", "read");
  await until(() => other.sessions.length === 2 && other.sessions.every(session => session.submitted.length === 1), "one in-place job and the look-only job run");
  await tick(20);
  assert.equal(other.sessions.length, 2);
  other.sessions[0]!.end("completed", "好了。");
  await until(() => other.sessions.length === 3, "the second in-place job follows");
});

test("the project's settings decide how many run at once and which model new work uses", async (t) => {
  const models = [{ alias: "fast", displayName: "快的模型" }, { alias: "strong", displayName: "强的模型" }];
  const used: Array<string | undefined> = [];
  const { root, sessions, service } = await fixture(t, { models: () => models, pullRequestTickMs: 20, createRuntime: async (_isolated, model) => {
    used.push(model);
    const session = new FakeSession(`item-${sessions.length + 1}`);
    session.service = service;
    sessions.push(session);
    return { runtime: session.runtime };
  } });
  await service.configure({ concurrency: 1, model: "强的模型", instruction: "界面文字都用中文。" });
  await service.configure({ instruction: "改完跑测试。" });
  assert.deepEqual(readProjectPreferences(root), { instructions: "界面文字都用中文。\n改完跑测试。", concurrency: 1, model: "strong" });
  assert.match(projectInstructionsPrompt(readProjectPreferences(root))!, /改完跑测试。/u);
  assert.match(projectPreferenceRules(readProjectPreferences(root), models), /up to 1 .*model strong.*\n.*fast \(快的模型\)/u);

  const first = await start(service, "一");
  await service.dispatch({ title: "二", task: "二", mode: "isolated", parentSessionId: "main", model: "FAST" });
  await until(() => sessions.length === 1, "one starts");
  await tick(20);
  assert.equal(sessions.length, 1);
  // 在界面里改的只写文件，排队的不用等前一件做完。
  await writeProjectPreferences(root, { instructions: "", concurrency: 2, model: "gone" });
  await until(() => sessions.length === 2, "raising the limit starts the queued one");
  await start(service, "三");
  assert.deepEqual(used, ["strong", "fast"]);
  await until(async () => await service.modelOf("item-1") === "strong", "the conversation keeps the model it started with");
  assert.equal((await find(root, first.workId)).model, "strong");
  assert.equal((await listProjectWork(root)).find(({ title }) => title === "三")?.model, undefined, "a model that no longer exists is ignored");
  await assert.rejects(service.dispatch({ title: "四", task: "四", mode: "isolated", parentSessionId: "main", model: "nope" }), /Unknown model "nope"\. Models: fast, strong/u);
  await assert.rejects(service.configure({ instruction: "长".repeat(8_001) }), /8000/u);
});

test("work interrupted by a restart is marked and continues in its conversation; queued work starts by itself", async (t) => {
  const { root, sessions, service, restart } = await fixture(t);
  const works: ProjectWork[] = [];
  for (const title of ["一", "二", "三", "四"]) { works.push(await start(service, title)); await tick(2); }
  await until(async () => (await find(root, works[2]!.workId)).sessionId !== undefined && sessions.every(session => session.submitted.length === 1), "three run");
  // Host 退出时会中断回合；这不是用户让它停的。
  service.stop();
  sessions[0]!.end("cancelled");
  await tick(20);
  assert.equal((await find(root, works[0]!.workId)).status, "running");
  sessions[1]!.current = undefined;
  sessions[2]!.current = undefined;

  const next = restart();
  await until(() => sessions.length === 4, "the queued one starts after the restart");
  assert.equal((await find(root, works[0]!.workId)).status, "interrupted");
  assert.match((await find(root, works[0]!.workId)).reason ?? "", /重启/u);
  await next.message(works[0]!.workId, "接着做");
  await until(() => sessions[0]!.submitted.length === 2, "it continues in its conversation");
  assert.equal(sessions.length, 4);
  sessions[0]!.end("completed", "做完了。");
  await until(async () => (await find(root, works[0]!.workId)).status === "review", "and finishes");
});

/** 真正的项目对话：指针指向它，你说的话写进它的记录。 */
async function mainConversation(root: string): Promise<{ say(id: string, text: string, files?: string[]): Promise<void> }> {
  await writeFile(sessionFilePath(root, "main"), "");
  await writeProjectMainPointer(root, "main");
  return {
    say: async (id, text, files = []) => await appendFile(sessionFilePath(root, "main"), `${JSON.stringify({
      type: "user_message", messageId: id, content: text, time: new Date().toISOString(), sessionId: "main",
      attachments: files.map(name => ({ name, mimeType: "image/png", path: `.biny/attachments/${id}-${name}`, size: 3 }))
    })}\n`)
  };
}
const loadFile: ProjectWorkServiceOptions["loadFile"] = async (file) => file.name === "gone.png" ? undefined : { ...file, data: "AAAA" };

test("files sent with a message go along with the work, also after waiting in the queue across a restart", async (t) => {
  const { root, sessions, service, restart } = await fixture(t, { loadFile });
  const { say } = await mainConversation(root);
  await say("ask-1", "按这张图改首页", ["home.png", "logo.png"]);
  const read = async (title: string, files?: string[]): Promise<ProjectWork> => await service.dispatch({ title, task: title, mode: "read", parentSessionId: "main", files });
  const home = await read("改首页");
  await until(() => sessions[0]?.submitted.length === 1, "it starts");
  assert.deepEqual(sessions[0]!.submitted[0]!.files, ["home.png", "logo.png"]);
  await until(async () => (await find(root, home.workId)).pendingFiles === undefined, "handed over once");
  assert.deepEqual((await find(root, home.workId)).requests[0]!.files, ["home.png", "logo.png"]);

  // 只挑一部分、用以前的、一个都不带；没发过的不认。
  await say("ask-2", "另外两件事", ["home.png"]);
  await read("挑一张", [".biny/attachments/ask-1-logo.png"]);
  await read("不带图", []);
  await until(() => sessions.length === 3 && sessions.every(session => session.submitted.length === 1), "both start");
  assert.deepEqual(sessions.map(session => session.submitted[0]!.files), [["home.png", "logo.png"], ["logo.png"], []]);
  await assert.rejects(read("乱写的", ["/etc/passwd"]), /has not sent a file/u);

  const queued = await read("排队的");
  await until(async () => (await find(root, queued.workId))?.pendingFiles?.length === 1, "the queued one keeps its file");
  service.stop();
  for (const session of sessions) session.current = undefined;
  const next = restart();
  await until(() => sessions[3]?.submitted.length === 1, "it starts after the restart");
  assert.deepEqual(sessions[3]!.submitted[0]!.files, ["home.png"]);

  // 补充要求也带上这句话里的；文件不在了照样交代清楚。
  await say("ask-3", "换成这张", ["new.png", "gone.png"]);
  await next.relayMessage(queued.workId, { message: "换成新的图", sessionId: "main" });
  assert.deepEqual(sessions[3]!.steered, ["换成新的图\n\n（附件「gone.png」找不到了。）"]);
  assert.match(projectFileRules(await conversationAsks(root, "main")) ?? "", /ask-3-new\.png[^]*ask-2-home\.png[^]*ask-1-logo\.png/u);
  assert.equal(projectFileRules([{ id: "a", text: "没有文件", files: [] }]), undefined);
});

test("finished work wakes the project conversation for the next step, then once more when everything is done", async (t) => {
  const main = new FakeSession("main");
  const { root, sessions, service } = await fixture(t, { loadFile, resolveMain: async () => main.runtime, relayRetryMs: 5 });
  const conversation = await mainConversation(root);
  const read = async (title: string, options: { then?: string; runId?: string } = {}): Promise<ProjectWork> =>
    await service.dispatch({ title, task: title, mode: "read", parentSessionId: "main", ...options });

  await conversation.say("ask-1", "先查两处为什么慢，都查完再一起修", ["trace.png"]);
  const [first, second] = [await read("查列表", { then: "一起修" }), await read("查详情", { then: "一起修" })];
  await until(() => sessions.length === 2 && sessions.every(session => session.submitted.length === 1), "both start");
  sessions[0]!.end("completed", "列表没有索引。");
  await until(async () => (await find(root, first.workId)).status === "review", "one is done");
  await tick(30);
  assert.equal(main.submitted.length, 0, "the next step waits for both");

  // 你正在说话时先不打扰。
  main.start();
  sessions[1]!.end("completed", "详情查了两遍。");
  await tick(40);
  assert.equal(main.submitted.length, 0);
  assert.equal(service.hasActiveWork(), true, "the Host stays up until the next step is arranged");
  main.end("completed");
  await until(() => main.submitted.length === 1, "it is woken once it is free");
  const [relay] = main.submitted;
  assert.equal(relay!.input, projectWorkNextInput);
  assert.match(relay!.source ?? "", /^project-work-relay:/u);
  assert.match(relay!.context ?? "", /都查完再一起修[^]*列表没有索引[^]*详情查了两遍[^]*next: 一起修/u);

  const fix = await read("一起修", { runId: relay!.runId });
  assert.equal(fix.requests[0]!.text, "先查两处为什么慢，都查完再一起修", "the card still quotes the user");
  main.end("completed", "接着修了。");
  await until(() => sessions[2]?.submitted.length === 1, "the next step starts");
  assert.deepEqual(sessions[2]!.submitted[0]!.files, ["trace.png"], "with the files of the original request");
  await until(async () => (await find(root, first.workId)).then === undefined, "the step is not arranged twice");
  sessions[2]!.end("completed", "修好了。");
  await until(() => main.submitted.length === 2, "everything is done");
  assert.equal(main.submitted[1]!.input, projectWorkSummaryInput);
  assert.match(main.submitted[1]!.context ?? "", /查列表[^]*一起修/u);
  main.end("completed", "都修好了。");
  await until(async () => (await find(root, second.workId)).summarized === true, "summed up once");

  // 之后再补充、或者单独做一件，卡片已经够了。
  await service.message(fix.workId, "再快一点");
  await until(() => sessions[2]!.submitted.length === 2, "it continues");
  sessions[2]!.end("completed", "更快了。");
  await conversation.say("ask-2", "再查一下日志");
  await read("查日志");
  await until(() => sessions[3]?.submitted.length === 1, "a single one starts");
  sessions[3]!.end("completed", "没问题。");
  await tick(40);
  assert.equal(main.submitted.length, 2);
  assert.equal(service.hasActiveWork(), false);
});

test("the next step survives a restart, waits for failed work, and is dropped with stopped work", async (t) => {
  const main = new FakeSession("main");
  const { root, sessions, service, restart } = await fixture(t, { resolveMain: async () => main.runtime, relayRetryMs: 5 });
  const conversation = await mainConversation(root);
  await conversation.say("ask-1", "查完再改");
  const check = await service.dispatch({ title: "查", task: "查", mode: "read", parentSessionId: "main", then: "按结论改" });
  await until(() => sessions[0]?.submitted.length === 1, "it starts");
  sessions[0]!.end("failed");
  await until(async () => (await find(root, check.workId)).status === "failed", "it fails");
  await tick(30);
  assert.equal(main.submitted.length, 0, "the card already shows the failure");
  await service.message(check.workId, "接着做");
  await until(() => sessions[0]!.submitted.length === 2, "it continues");
  sessions[0]!.end("completed", "找到了。");
  await until(() => main.submitted.length === 1, "then the next step is arranged");

  // 安排到一半 Host 退出：下次启动再安排。
  service.stop();
  main.end("cancelled");
  await tick(20);
  assert.equal((await find(root, check.workId)).then, "按结论改");
  const next = restart();
  await until(() => main.submitted.length === 2, "it is arranged again");
  // 下一步就是让原来那件接着做：旧的下一步到此为止，不会绕回来。
  await next.relayMessage(check.workId, { message: "按结论改", sessionId: "main", runId: main.submitted[1]!.runId });
  main.end("completed");
  await until(() => sessions[0]!.submitted.length === 3, "the same work continues");
  sessions[0]!.end("completed", "改好了。");
  await until(async () => (await find(root, check.workId)).status === "review", "it finishes");
  await tick(30);
  assert.equal(main.submitted.length, 2);

  await conversation.say("ask-2", "再查一处，查完再改");
  const dropped = await next.dispatch({ title: "再查", task: "再查", mode: "read", parentSessionId: "main", then: "再改" });
  await until(() => sessions[1]?.submitted.length === 1, "it starts");
  await next.stopWork(dropped.workId);
  await until(async () => (await find(root, dropped.workId)).status === "cancelled", "it is stopped");
  await tick(30);
  assert.equal(main.submitted.length, 2, "nothing follows work the user stopped");
});

test("approvals, stopping, and turns the user starts inside the conversation all show on the card", async (t) => {
  const { root, sessions, service } = await fixture(t);
  const { workId } = await start(service, "发布前检查");
  await until(() => sessions[0]?.submitted.length === 1, "it starts");
  sessions[0]!.waiting = true;
  sessions[0]!.emit({ type: "permission.requested" });
  await until(async () => (await find(root, workId)).status === "waiting", "the card waits for the user");
  assert.match((await find(root, workId)).progress ?? "", /先问你/u);
  const first = attentionKey(await find(root, workId));
  assert.ok(first);
  sessions[0]!.waiting = false;
  sessions[0]!.emit({ type: "permission.answered" });
  await until(async () => (await find(root, workId)).status === "running", "and goes on");
  assert.equal(attentionKey(await find(root, workId)), undefined);

  await service.stopWork(workId);
  assert.equal(sessions[0]!.cancelled.length, 1);
  assert.equal((await find(root, workId)).status, "cancelled");

  sessions[0]!.start();
  await until(async () => (await find(root, workId)).status === "running", "a turn started in the conversation itself counts");
  sessions[0]!.end("completed", "接着做完了。");
  await until(async () => (await find(root, workId)).status === "review", "and settles");
});

test("finished changes are compared with what the user asked once per request, and a failed check still shows the result", async (t) => {
  const { root, sessions, service } = await fixture(t);
  const { workId } = await start(service, "登录改版");
  await until(() => sessions[0]?.submitted.length === 1, "it starts");
  const session = sessions[0]!;
  session.emit({ type: "tool.change_committed" });
  session.end("completed", "改好了。");
  await until(() => session.submitted.length === 2, "the check starts by itself");
  const check = session.submitted[1]!;
  assert.equal(check.source, `project-work-check:${workId}`);
  assert.match(check.context ?? "", /compare what they asked for/u);
  await until(async () => /对照你的要求/u.test((await find(root, workId)).progress ?? ""), "the card says it is being checked");
  const checking = await find(root, workId);
  assert.equal(checking.status, "running", "nothing is shown to the user yet");
  assert.equal(checking.requests.length, 1, "the check is not something the user said");
  session.emit({ type: "tool.change_committed" });
  session.end("completed", "两处都改好了，漏掉的提示也补上了。");
  await until(async () => (await find(root, workId)).status === "review", "then it is shown");
  assert.equal((await find(root, workId)).result, "两处都改好了，漏掉的提示也补上了。");
  assert.equal(session.submitted.length, 2, "one check per request");

  await service.message(workId, "为什么这样改？");
  await until(() => session.submitted.length === 3, "a question goes back");
  session.end("completed", "因为原来的颜色看不清。");
  await until(async () => (await find(root, workId)).status === "review", "an answer needs no check");
  assert.equal(session.submitted.length, 3);

  await service.message(workId, "换成绿色");
  await until(() => session.submitted.length === 4, "a new request goes back");
  session.emit({ type: "tool.change_committed" });
  session.end("completed", "换成绿色了。");
  await until(() => session.submitted.length === 5, "and is checked again");
  session.end("failed");
  await until(async () => (await find(root, workId)).status === "review", "the work itself did finish");
  assert.equal((await find(root, workId)).result, "换成绿色了。");
});

test("a question waits for the user; saying something else instead skips it", async (t) => {
  const skipped: string[] = [];
  const { root, sessions, service } = await fixture(t, { skipQuestion: (sessionId, runId, toolCallId) => { skipped.push(`${sessionId}/${runId}/${toolCallId}`); } });
  const { workId } = await start(service, "加深色模式");
  await until(() => sessions[0]?.submitted.length === 1, "it starts");
  const session = sessions[0]!;
  const ask = (toolCallId: string): void => session.emit({ type: "tool.started", tool: "AskUserQuestion", toolCallId, args: { questions: [{ id: "q", question: "默认用哪个？", options: [{ label: "跟随系统" }, { label: "一直深色" }] }] } });
  ask("c1");
  await until(async () => (await find(root, workId)).status === "waiting", "the card waits for an answer");
  const waiting = await find(root, workId);
  assert.equal(waiting.progress, "默认用哪个？");
  assert.equal(waiting.question?.input.questions[0]?.options.length, 2);
  const key = attentionKey(waiting);
  session.emit({ type: "tool.completed", tool: "AskUserQuestion", toolCallId: "c1", result: {} });
  await until(async () => (await find(root, workId)).status === "running", "answered, it goes on");
  assert.equal((await find(root, workId)).question, undefined);
  ask("c2");
  await until(async () => (await find(root, workId)).status === "waiting", "it asks again");
  assert.notEqual(attentionKey(await find(root, workId)), key, "a second question is a new thing to tell the user about");
  await service.message(workId, "先别做了，改成蓝色");
  assert.deepEqual(session.steered, ["先别做了，改成蓝色"]);
  assert.deepEqual(skipped, [`${session.sessionId}/${session.current}/c2`]);
  session.end("completed", "改成蓝色了。");
  await until(async () => (await find(root, workId)).status === "review", "and finishes");
  assert.equal((await find(root, workId)).question, undefined);
});

test("accepting settles work; merging brings it back and a later follow-up gets a fresh branch", async (t) => {
  let dirty = true;
  const calls: string[] = [];
  const { root, sessions, service } = await fixture(t, {
    merge: async (sessionId) => { if (dirty) throw new WorktreeDirtyError("/tmp/w"); calls.push(sessionId); }
  });
  const { workId } = await start(service, "修好导出");
  await until(() => sessions[0]?.submitted.length === 1, "it starts");
  await assert.rejects(service.merge(workId), /还在做/u);
  sessions[0]!.end("completed", "好了。");
  await until(async () => (await find(root, workId)).status === "review", "it finishes");
  await assert.rejects(service.merge(workId), /没提交的改动/u);
  assert.equal((await find(root, workId)).status, "review", "a refused merge changes nothing");
  dirty = false;
  await service.merge(workId);
  assert.deepEqual(calls, ["item-1"]);
  const merged = await find(root, workId);
  assert.equal(merged.status, "done");
  assert.ok(merged.mergedAt);
  assert.equal(merged.branch, undefined);
  await service.message(workId, "再加一个快捷键");
  await until(async () => (await find(root, workId)).branch === "biny/item-1", "the follow-up has a branch again");
});

test("the project conversation is remembered until its session is gone", async (t) => {
  const { root } = await fixture(t);
  assert.equal(await readProjectMainPointer(root), undefined);
  await writeFile(sessionFilePath(root, "main"), "");
  await writeProjectMainPointer(root, "main");
  assert.equal(await readProjectMainPointer(root), "main");
  await rm(sessionFilePath(root, "main"));
  assert.equal(await readProjectMainPointer(root), undefined);
});

test("the list shown to the project conversation names every open item and the last settled ones", () => {
  const work = (index: number, status: ProjectWork["status"], extra: Partial<ProjectWork> = {}): ProjectWork => ({
    workId: `work-0000000${index.toString(16)}`, title: `事${index}`, mode: "isolated", status, parentSessionId: "main",
    requests: [{ text: `要求${index}`, at: "2026-01-01T00:00:00.000Z" }], createdAt: "2026-01-01T00:00:00.000Z", updatedAt: `2026-01-01T00:00:${String(index).padStart(2, "0")}.000Z`, ...extra
  });
  assert.equal(projectWorkRules([]), undefined);
  const text = projectWorkRules([work(1, "running", { branch: "biny/a" }), work(2, "interrupted"), ...Array.from({ length: 10 }, (_, index) => work(index + 3, "done", { result: `结果${index + 3}` }))])!;
  assert.match(text, /work-00000001 「事1」 running.*branch biny\/a/u);
  assert.match(text, /interrupted by a restart, can be continued/u);
  assert.match(text, /result: 结果12/u);
  assert.doesNotMatch(text, /事3」/u, "older settled work is left out");
});

test("steps that reach beyond the worktree ask first, once per kind", () => {
  const ask = (command: string, grants?: Set<never>): string | undefined => {
    const decision = projectWorkGate("Bash", { command }, grants as never);
    return decision?.decision === "ask" ? decision.reason : undefined;
  };
  for (const command of ["git push -u origin HEAD", "git -C /repo push", "git add . && git commit -m x && git push", "gh pr create --fill", "gh api -X POST repos/a/b/pulls -f title=x"]) assert.match(ask(command) ?? "", /推送/u, command);
  for (const command of ["gh pr merge 12 --squash", "git -C /repo merge work", "cd /repo && git merge work"]) assert.match(ask(command) ?? "", /合并/u, command);
  assert.match(ask("npm publish") ?? "", /发布/u);
  assert.match(ask("git branch -D old") ?? "", /删除分支/u);
  assert.match(ask("git push origin --delete old") ?? "", /删除分支/u);
  for (const command of ["git commit -m 'fix push button'", "git status", "git merge main", "pnpm test", "git branch --show-current", "gh pr view 12", "gh api repos/a/b/pulls", "git log --oneline"]) assert.equal(ask(command), undefined, command);
  assert.equal(projectWorkGate("Edit", { path: "a.ts" }), undefined);

  const grants = new Set<never>();
  const decision = projectWorkGate("Bash", { command: "git push" }, grants as never);
  assert.equal(decision?.decision, "ask");
  if (decision?.decision === "ask") decision.grant?.();
  assert.equal(ask("git push", grants), undefined);
  assert.match(ask("gh pr merge 1", grants) ?? "", /合并/u);
});

test("a subtask of a piece of work cannot ask, so it stops before the same steps and hands them back", () => {
  const decision = projectWorkerGate("Bash", { command: "git push -u origin HEAD" });
  assert.equal(decision?.decision, "ask");
  assert.match(decision.reason, /推送.*派出它的会话/u);
  assert.equal(decision.grant, undefined);
  assert.equal(projectWorkerGate("Bash", { command: "git commit -m x" }), undefined);
});
