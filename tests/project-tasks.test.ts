/** 主对话交给项目的任务：真实项目会话、续接、插话与排队、等授权和等回答、取消、失败、查重、目录冲突和重启中断。 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { markBackgroundSession } from "../src/runtime/personalRuns.js";
import { readSessionCatalogRecord } from "../src/session/catalog.js";
import { createSessionFile, ensureAgentDirs } from "../src/session/store.js";
import type { AgentRuntimeUpdate } from "../src/runtime/agentEvents.js";
import type { InteractiveRuntimeHandle } from "../src/runtime/InteractiveAgentRuntime.js";
import { personalStateDir, writePersonalMainPointer } from "../src/runtime/personalMain.js";
import { listPersonalNotices } from "../src/runtime/personalNotices.js";
import { defaultPersonalRunSettings, personalBusyRules, writePersonalRunSettings } from "../src/runtime/personalPolicy.js";
import { readProjectRegistry, resolveRegisteredProject, writeProjectRegistry } from "../src/runtime/projectRegistry.js";
import { ProjectTaskService, type ProjectTaskOrigin } from "../src/runtime/projectTaskService.js";
import { listProjectTasks, settleInterruptedProjectTasks } from "../src/runtime/projectTasks.js";

/** 由测试驱动回合的会话 runtime。 */
class FakeSession {
  readonly submitted: Array<{ input: string; ids?: { continuationSource?: string; allowUserInput?: boolean }; context?: string }> = [];
  readonly steered: string[] = [];
  readonly answers: unknown[] = [];
  queue: Array<{ messageId: string; content: string }> = [];
  waiting = false;
  question: { question: string; options: Array<{ label: string }> } | undefined;
  private current: string | undefined;
  private count = 0;
  private readonly listeners = new Set<(update: AgentRuntimeUpdate) => void>();

  constructor(readonly sessionId: string, readonly workspaceRoot: string) {}

  readonly commands = {
    userInput: {
      list: () => this.question ? [{ sessionId: this.sessionId, runId: this.current ?? "", toolCallId: "ask-1", questions: [{ id: "q", multiSelect: false, ...this.question }] }] : [],
      answer: (_session: string, _run: string, _call: string, response: unknown) => { this.answers.push(response); this.question = undefined; return response; }
    }
  } as never;

  readonly runtime = {
    getSnapshot: () => this.snapshot(),
    subscribe: (listener: (update: AgentRuntimeUpdate) => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); },
    submitUserPrompt: (input: string, _attachments: unknown, ids?: { continuationSource?: string }, context?: string) => {
      this.submitted.push({ input, ids, context });
      return { runId: this.start(), completion: new Promise(() => undefined) };
    },
    steer: async (input: string) => { if (!this.current) throw new Error("There is no active run to receive a queued message."); this.steered.push(input); return { runId: this.current, messageId: "s", delivery: "steer" }; },
    enqueue: async (input: string) => { const messageId = `q${String(this.queue.length + 1)}`; this.queue.push({ messageId, content: input }); this.emit({}); return { runId: this.current, messageId, delivery: "queue" }; },
    removeQueuedRunMessage: async (messageId: string) => { this.queue = this.queue.filter(item => item.messageId !== messageId); this.emit({}); },
    cancelRun: (runId: string, reason: string) => { this.end("cancelled", { reason }); return runId !== ""; }
  } as unknown as InteractiveRuntimeHandle;

  /** 开始一轮；排着的消息并进这一轮。 */
  start(): string {
    this.queue = [];
    this.current = `${this.sessionId}-run-${String(++this.count)}`;
    this.emit({ type: "run.started", runId: this.current });
    return this.current;
  }

  end(status: "completed" | "failed" | "cancelled", fields: { output?: string; error?: string; reason?: string; costUsd?: number } = {}): void {
    const runId = this.current!;
    if (fields.output !== undefined) this.emit({ type: "assistant.completed", runId, content: fields.output });
    this.current = undefined;
    this.waiting = false;
    this.question = undefined;
    this.emit({ type: `run.${status}`, runId, durationMs: 1, error: fields.error, reason: fields.reason, usage: fields.costUsd === undefined ? undefined : { costUsd: fields.costUsd } });
  }

  private snapshot(): ReturnType<InteractiveRuntimeHandle["getSnapshot"]> {
    const state = this.current ? { kind: "runs", activeRun: { runId: this.current }, pendingPermission: this.waiting ? { requestId: "p1" } : undefined } : { kind: "idle" };
    return { info: { sessionId: this.sessionId, workspaceRoot: this.workspaceRoot }, state, queuedMessages: this.queue } as unknown as ReturnType<InteractiveRuntimeHandle["getSnapshot"]>;
  }

  emit(event: Record<string, unknown>): void {
    const update = { event: event.type ? { sessionId: this.sessionId, timestamp: new Date().toISOString(), ...event } : undefined, snapshot: this.snapshot() } as unknown as AgentRuntimeUpdate;
    for (const listener of [...this.listeners]) listener(update);
  }
}

async function fixture(t: TestContext) {
  const base = await mkdtemp(path.join(os.tmpdir(), "biny-project-tasks-"));
  await rm(personalStateDir(), { recursive: true, force: true });
  const home = path.join(base, "personal");
  const root = path.join(base, "alpha");
  for (const directory of [home, root]) {
    await mkdir(directory);
    await ensureAgentDirs(directory);
  }
  await createSessionFile(home, "main-chat", new Uint8Array());
  await writePersonalMainPointer(home, "main-chat", home);
  const sessions = new Map<string, FakeSession>();
  const opened: string[] = [];
  const build = (hostEpoch: string): ProjectTaskService => new ProjectTaskService({
    persistenceRoot: () => root, sharedRoot: () => root, hostEpoch, intervalMs: 10, canStart: () => true,
    admit: async (_sessionId, execute) => await execute(),
    residentSessions: () => [...sessions.values()],
    session: async (sessionId) => {
      let session = sessions.get(sessionId);
      if (!session) {
        const isolated = (await readSessionCatalogRecord(root, sessionId))?.isolation === "worktree";
        session = new FakeSession(sessionId, isolated ? path.join(root, ".biny", sessionId) : root);
        sessions.set(sessionId, session);
        opened.push(sessionId);
        // 真实 runtime 建好时会话文件就在了。
        await createSessionFile(root, sessionId, new Uint8Array()).catch(() => undefined);
      }
      return session;
    }
  });
  const tasks = build("epoch-1");
  tasks.start();
  t.after(async () => { tasks.stop(); await rm(base, { recursive: true, force: true }); });
  let key = 0;
  const origin = (text: string, requestKey = `request-${String(++key)}`): ProjectTaskOrigin => ({
    projectId: "p-alpha", projectName: "Alpha", parentSessionId: "main-chat", replyTo: { messageId: `m-${text}`, text }, requestKey
  });
  const idle = async (): Promise<void> => { for (let index = 0; index < 200 && tasks.hasActiveWork(); index += 1) await new Promise(resolve => setTimeout(resolve, 5)); };
  const until = async (status: string): Promise<void> => {
    for (let index = 0; index < 200 && (await listProjectTasks())[0]?.status !== status; index += 1) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal((await listProjectTasks())[0]?.status, status);
  };
  return { root, tasks, sessions, opened, build, origin, idle, until, only: () => sessions.get(opened[0]!)! };
}

test("新任务是项目里看得见的普通会话，结果只回报一次", async (t) => {
  const { root, tasks, origin, only, idle } = await fixture(t);
  const { task, delivery } = await tasks.create({ ...origin("修输入框"), title: "修复输入框", task: "输入框在中文输入法下会丢字，修好它。" });
  assert.equal(delivery, "started");
  const catalog = await readSessionCatalogRecord(root, task.sessionId);
  assert.equal(catalog?.title, "修复输入框");
  assert.equal(catalog?.background, undefined, "shown in the project's sidebar");
  const [submitted] = only().submitted;
  assert.equal(submitted?.input, "输入框在中文输入法下会丢字，修好它。");
  assert.equal(submitted?.ids?.continuationSource, undefined, "an ordinary turn under the project's own permissions");
  assert.equal(submitted?.ids?.allowUserInput, true);
  assert.doesNotMatch(submitted?.context ?? "", /BACKGROUND RUN|biny project/u);
  only().end("completed", { output: "修好了，改了 Composer.tsx。", costUsd: 0.02 });
  await idle();
  const [record] = await listProjectTasks();
  assert.deepEqual([record?.status, record?.result, record?.costUsd, record?.projectName], ["completed", "修好了，改了 Composer.tsx。", 0.02, "Alpha"]);
  const notices = await listPersonalNotices();
  assert.equal(notices.length, 1);
  assert.deepEqual([notices[0]?.content, notices[0]?.title, notices[0]?.replyTo?.messageId, notices[0]?.project], ["修好了，改了 Composer.tsx。", "修复输入框", "m-修输入框", { id: "p-alpha", name: "Alpha", sessionId: task.sessionId }]);
  // 用户之后自己在项目里继续聊，不再打扰主对话。
  only().start();
  only().end("completed", { output: "另一件事" });
  assert.equal((await listPersonalNotices()).length, 1);
});

test("已经做完的任务在原会话里接着改，结果各回报一次", async (t) => {
  const { tasks, origin, only, idle, opened } = await fixture(t);
  const { task } = await tasks.create({ ...origin("修输入框"), title: "修复输入框", task: "修好它" });
  only().end("completed", { output: "修好了" });
  await idle();
  const again = await tasks.message({ ...origin("再改一下"), sessionId: task.sessionId, message: "光标位置也不对，再改一下" });
  assert.equal(again.delivery, "started");
  assert.equal(opened.length, 1);
  assert.deepEqual(only().submitted.map(item => item.input), ["修好它", "光标位置也不对，再改一下"]);
  only().end("completed", { output: "光标也修好了" });
  await idle();
  const [record] = await listProjectTasks();
  assert.equal((await listProjectTasks()).length, 1);
  assert.deepEqual([record?.turn, record?.title, record?.messageIds], [2, "修复输入框", ["m-修输入框", "m-再改一下"]]);
  assert.deepEqual((await listPersonalNotices()).map(notice => notice.content), ["修好了", "光标也修好了"]);
});

test("主对话交代的正在跑时插进去；用户自己在跑的不打断，排在后面，也不拿用户那一轮当结果", async (t) => {
  const { root, tasks, origin, only, idle, sessions } = await fixture(t);
  const { task } = await tasks.create({ ...origin("修输入框"), title: "修复输入框", task: "修好它" });
  assert.equal((await tasks.message({ ...origin("补充"), sessionId: task.sessionId, message: "只改桌面端" })).delivery, "steered");
  assert.deepEqual(only().steered, ["只改桌面端"]);
  assert.equal((await tasks.message({ ...origin("排队"), sessionId: task.sessionId, message: "做完跑一遍测试", queue: true })).delivery, "queued");
  only().end("completed", { output: "第一轮" });
  assert.equal(tasks.hasActiveWork(), true, "the queued message still belongs to this task");
  only().start();
  only().end("completed", { output: "测试也过了" });
  await idle();
  assert.deepEqual((await listPersonalNotices()).map(notice => notice.content), ["测试也过了"]);

  await createSessionFile(root, "user-own", new Uint8Array());
  const own = new FakeSession("user-own", path.join(root, "elsewhere"));
  sessions.set("user-own", own);
  own.start();
  const queued = await tasks.message({ ...origin("那条"), sessionId: "user-own", message: "顺便更新文档" });
  assert.equal(queued.delivery, "queued");
  assert.equal(own.steered.length, 0);
  own.end("completed", { output: "用户自己的回复", costUsd: 5 });
  own.start();
  own.end("completed", { output: "文档更新了", costUsd: 0.01 });
  await idle();
  assert.deepEqual((await listPersonalNotices()).map(notice => notice.content), ["测试也过了", "文档更新了"]);
  assert.equal((await listProjectTasks()).find(item => item.sessionId === "user-own")?.costUsd, 0.01);

  // 还排着时叫停，只撤回那句话。
  own.start();
  await tasks.message({ ...origin("又一句"), sessionId: "user-own", message: "再看看样式" });
  await tasks.cancel("user-own", "main-chat");
  await idle();
  assert.deepEqual(own.queue, []);
  assert.equal(own.runtime.getSnapshot().state.kind, "runs", "the user's own turn keeps running");
  assert.equal((await listPersonalNotices()).length, 2);
});

test("等授权、等回答和运行中分得清；回答从主对话带过去", async (t) => {
  const { tasks, origin, only, until, idle } = await fixture(t);
  const { task } = await tasks.create({ ...origin("发布"), title: "整理发布说明", task: "整理" });
  only().waiting = true;
  only().emit({});
  await until("waiting");
  assert.deepEqual(await listPersonalNotices(), [], "approvals stay with the session and 今日");
  only().waiting = false;
  only().emit({});
  await until("running");
  only().question = { question: "用中文还是英文？", options: [{ label: "中文" }, { label: "英文" }] };
  await until("waiting_user");
  assert.equal((await listProjectTasks())[0]?.question, "用中文还是英文？");
  for (let index = 0; index < 100 && !(await listPersonalNotices()).length; index += 1) await new Promise(resolve => setTimeout(resolve, 5));
  assert.match((await listPersonalNotices())[0]!.content, /整理发布说明[\s\S]*用中文还是英文？（中文 \/ 英文）/u);
  assert.equal((await tasks.message({ ...origin("中文"), sessionId: task.sessionId, message: "中文" })).delivery, "answered");
  assert.deepEqual(only().answers, [{ status: "answered", answers: [{ id: "q", selected: [], text: "中文" }] }]);
  await until("running");
  only().end("completed", { output: "写好了" });
  await idle();
  assert.equal((await listPersonalNotices()).length, 2);
});

test("叫停不回报，失败和中断会说一声", async (t) => {
  const { tasks, origin, only, idle, sessions, opened } = await fixture(t);
  const { task } = await tasks.create({ ...origin("动画"), title: "优化歌词动画", task: "优化" });
  const stopped = await tasks.cancel(task.sessionId, "main-chat");
  assert.equal(stopped.status, "cancelled");
  await idle();
  assert.deepEqual(await listPersonalNotices(), []);
  await tasks.message({ ...origin("继续"), sessionId: task.sessionId, message: "接着做" });
  only().end("failed", { error: "model unavailable" });
  await idle();
  assert.match((await listPersonalNotices())[0]!.content, /「优化歌词动画」没做完：model unavailable/u);
  // 用户在项目里自己点了停止。
  const other = await tasks.create({ ...origin("另一个"), title: "另一个", task: "做" });
  sessions.get(opened[1]!)!.end("cancelled", { reason: "cancelled" });
  await idle();
  assert.equal((await listProjectTasks()).find(item => item.sessionId === other.task.sessionId)?.status, "cancelled");
  assert.equal((await listPersonalNotices()).length, 1);
});

test("同一个请求只派一次", async (t) => {
  const { tasks, origin, opened, only } = await fixture(t);
  const request = { ...origin("修", "same"), title: "修复", task: "修" };
  const [first, second] = await Promise.all([tasks.create(request), tasks.create(request)]);
  assert.deepEqual([first.delivery, second.delivery], ["started", "duplicate"]);
  assert.equal(opened.length, 1);
  const message = { ...origin("补", "same-send"), sessionId: first.task.sessionId, message: "补充" };
  assert.equal((await tasks.message(message)).delivery, "steered");
  assert.equal((await tasks.message(message)).delivery, "duplicate");
  assert.deepEqual(only().steered, ["补充"]);
});

test("同一个目录里有会话在干活时先说明，独立检出或明确共用才开始", async (t) => {
  const { tasks, origin, opened, sessions } = await fixture(t);
  await tasks.create({ ...origin("一"), title: "第一件", task: "做" });
  await assert.rejects(tasks.create({ ...origin("二"), title: "第二件", task: "做" }), /第一件[\s\S]*--worktree[\s\S]*--shared/u);
  assert.equal(opened.length, 1);
  await tasks.create({ ...origin("二"), title: "第二件", task: "做", workspace: "worktree" });
  assert.notEqual(sessions.get(opened[1]!)!.workspaceRoot, sessions.get(opened[0]!)!.workspaceRoot);
  await tasks.create({ ...origin("三"), title: "第三件", task: "做", workspace: "shared" });
  assert.equal(opened.length, 3);
});

test("只接受当前主对话的交代，也不碰隐藏的后台会话", async (t) => {
  const { root, tasks, origin, opened } = await fixture(t);
  await assert.rejects(tasks.create({ ...origin("x"), parentSessionId: "someone-else", title: "x", task: "x" }), /main conversation/u);
  await createSessionFile(root, "hidden", new Uint8Array());
  await markBackgroundSession(root, "hidden", { kind: "run", sourceId: "bg-aaaaaaaaaaaa", external: true });
  await assert.rejects(tasks.message({ ...origin("x"), sessionId: "hidden", message: "x" }), /background/u);
  await assert.rejects(tasks.message({ ...origin("x"), sessionId: "missing", message: "x" }), /does not exist/u);
  assert.deepEqual(opened, []);
});

test("Host 重启后没做完的记为中断，只说一次，还能在原会话接着做", async (t) => {
  const { tasks, build, origin, only, sessions } = await fixture(t);
  const { task } = await tasks.create({ ...origin("修"), title: "修复输入框", task: "修" });
  tasks.stop();
  only().end("cancelled", { reason: "host_shutdown" });
  assert.equal((await listProjectTasks())[0]?.status, "running", "shutdown does not rewrite the record");
  sessions.clear();
  const next = build("epoch-2");
  next.start();
  t.after(() => next.stop());
  const resumed = await next.message({ ...origin("接着"), sessionId: task.sessionId, message: "接着做" });
  assert.equal(resumed.delivery, "started");
  assert.equal(await settleInterruptedProjectTasks(async item => item.hostEpoch === "epoch-1"), false);
  const notices = await listPersonalNotices();
  assert.equal(notices.length, 1);
  assert.match(notices[0]!.content, /做到一半 Biny 重启了/u);
});

test("关了「后台做完告诉我」时结果留到用户下次说话", async (t) => {
  const { tasks, origin, only, idle } = await fixture(t);
  await writePersonalRunSettings({ ...defaultPersonalRunSettings, reportResults: false });
  await tasks.create({ ...origin("修"), title: "修复", task: "修" });
  only().end("completed", { output: "好了" });
  await idle();
  assert.equal((await listPersonalNotices())[0]?.status, "deferred");
});

test("项目名认得出、有歧义和不存在三种情况", async (t) => {
  await fixture(t);
  const projects = [
    { id: "1", name: "Biny", path: "/work/biny" }, { id: "2", name: "biny-web", path: "/work/biny-web" },
    { id: "3", name: "MyGo", path: "/work/mygo" }, { id: "4", name: "MyGo", path: "/old/mygo" }
  ];
  await writeProjectRegistry(projects);
  assert.deepEqual(await readProjectRegistry(), projects);
  assert.equal(resolveRegisteredProject(projects, "biny").id, "1", "an exact name wins over a longer one");
  assert.equal(resolveRegisteredProject(projects, "web").id, "2");
  assert.equal(resolveRegisteredProject(projects, "/old/mygo").id, "4");
  assert.throws(() => resolveRegisteredProject(projects, "mygo"), /several projects[\s\S]*id 3[\s\S]*id 4/u);
  assert.throws(() => resolveRegisteredProject(projects, "Nowhere"), /No project is called "Nowhere"[\s\S]*Biny/u);
});

test("主对话的分流说明带上正在做的项目会话", () => {
  assert.equal(personalBusyRules([], [{ sessionId: "s1", projectName: "Alpha", title: "修复", status: "completed", startedAt: "t" }]), undefined);
  const rules = personalBusyRules([], [{ sessionId: "s1", projectName: "Alpha", title: "修复", status: "waiting_user", startedAt: "t" }])!;
  assert.match(rules, /s1 「修复」 in Alpha, waiting for the user's answer/u);
  assert.match(rules, /biny project send/u);
  assert.doesNotMatch(rules, /biny background/u);
});
