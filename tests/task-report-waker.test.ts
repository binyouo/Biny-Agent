import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { TaskReportWaker } from "../src/runtime/TaskReportWaker.js";
import { defaultPersonalRunSettings, personalReportsResults, writePersonalRunSettings } from "../src/runtime/personalPolicy.js";
import type { CommandRuntime } from "../src/runtime/CommandRuntime.js";
import type { InteractiveRuntimeHandle, RuntimeRequestIds } from "../src/runtime/InteractiveAgentRuntime.js";
import type { TaskNotification } from "../src/runtime/TaskCommunication.js";

interface FakeSession {
  sessionId: string;
  state: "idle" | "busy";
  queued: number;
  notices: TaskNotification[];
  submitted: RuntimeRequestIds[];
  /** 在 admit 回调执行前改变状态，模拟用户在唤醒排队期间抢先发消息。 */
  busyBeforeAdmit?: boolean;
}

function fakeSession(sessionId: string, notices: TaskNotification[], overrides: Partial<FakeSession> = {}): FakeSession {
  return { sessionId, state: "idle", queued: 0, notices, submitted: [], ...overrides };
}

function entry(session: FakeSession): { runtime: InteractiveRuntimeHandle; commands: CommandRuntime } {
  const runtime = {
    getSnapshot: () => ({
      info: { sessionId: session.sessionId },
      state: session.state === "idle" ? { kind: "idle" } : { kind: "runs" },
      queuedMessages: Array.from({ length: session.queued }, () => ({}))
    }),
    submitTaskReportTurn: (ids: RuntimeRequestIds) => {
      session.submitted.push(ids);
      session.state = "busy";
      return { runId: ids.runId, completion: Promise.resolve({ status: "completed" }) };
    }
  } as unknown as InteractiveRuntimeHandle;
  const commands = { taskCommunication: { notifications: () => session.notices } } as unknown as CommandRuntime;
  return { runtime, commands };
}

const notice = (id: string, taskRunId: string, terminal: boolean): TaskNotification =>
  ({ id, taskRunId, attemptId: "attempt-1", content: "report", messageIds: [], terminal });

async function settle(waker: TaskReportWaker): Promise<void> {
  waker.requestTick();
  const deadline = Date.now() + 2_000;
  do { await setImmediate(); } while (waker.hasActiveWork() && Date.now() < deadline);
  await setImmediate();
}

function createWaker(sessions: FakeSession[]): TaskReportWaker {
  return new TaskReportWaker({
    listSessions: () => sessions.map(entry),
    canStart: () => true,
    admit: async (sessionId, execute) => {
      const session = sessions.find((candidate) => candidate.sessionId === sessionId)!;
      if (session.busyBeforeAdmit) session.state = "busy";
      return await execute();
    },
    intervalMs: 60_000
  });
}

// 空闲父会话收到后台任务结论：开一轮回合，来源标明是哪个任务。
{
  const idle = fakeSession("main", [notice("task-result:a", "agent-task:main:1", true)]);
  const waker = createWaker([idle]);
  waker.start();
  try {
    await settle(waker);
    assert.equal(idle.submitted.length, 1);
    assert.equal(idle.submitted[0]!.continuationSource, "task-report:agent-task:main:1");
    assert.match(idle.submitted[0]!.runId, /^task-report-[0-9a-f]+$/u);
    // 同一条结论再次轮询到（例如回合失败没确认送达）也不会再开第二轮。
    idle.state = "idle";
    await settle(waker);
    assert.equal(idle.submitted.length, 1);
  } finally { waker.stop(); }
}

// 不同结论各自唤醒，运行 ID 不同。
{
  const session = fakeSession("main", [notice("task-result:a", "agent-task:main:1", true)]);
  const waker = createWaker([session]);
  waker.start();
  try {
    await settle(waker);
    session.state = "idle";
    session.notices = [notice("task-result:b", "agent-task:main:2", true)];
    await settle(waker);
    assert.equal(session.submitted.length, 2);
    assert.notEqual(session.submitted[0]!.runId, session.submitted[1]!.runId);
  } finally { waker.stop(); }
}

// 忙碌、有排队消息、只有中途进度（非终态）时都不唤醒；结论留给下一轮注入。
{
  const busy = fakeSession("busy", [notice("task-result:a", "t1", true)], { state: "busy" });
  const queued = fakeSession("queued", [notice("task-result:b", "t2", true)], { queued: 1 });
  const progress = fakeSession("progress", [notice("worker:m1", "t3", false)]);
  const raced = fakeSession("raced", [notice("task-result:c", "t4", true)], { busyBeforeAdmit: true });
  const waker = createWaker([busy, queued, progress, raced]);
  waker.start();
  try {
    await settle(waker);
    for (const session of [busy, queued, progress, raced]) assert.deepEqual(session.submitted, [], session.sessionId);
  } finally { waker.stop(); }
}

// Host 不再接受新运行时不唤醒。
{
  const idle = fakeSession("main", [notice("task-result:a", "t1", true)]);
  const waker = new TaskReportWaker({ listSessions: () => [entry(idle)], canStart: () => false, admit: async (_id, execute) => await execute(), intervalMs: 60_000 });
  waker.start();
  try {
    await settle(waker);
    assert.deepEqual(idle.submitted, []);
  } finally { waker.stop(); }
}

// 个人助手关掉「后台做完告诉我」时不主动开回合；其它工作区没有这份设置，照常回报。
{
  const off = await mkdtemp(path.join(os.tmpdir(), "biny-report-off-"));
  const other = await mkdtemp(path.join(os.tmpdir(), "biny-report-other-"));
  try {
    await writePersonalRunSettings(off, { ...defaultPersonalRunSettings, reportResults: false });
    const quiet = fakeSession("personal", [notice("task-result:a", "t1", true)]);
    const ordinary = fakeSession("project", [notice("task-result:b", "t2", true)]);
    const roots = new Map([["personal", off], ["project", other]]);
    const waker = new TaskReportWaker({
      listSessions: () => [quiet, ordinary].map(session => {
        const item = entry(session);
        return { ...item, commands: { ...item.commands, persistenceRoot: roots.get(session.sessionId)! } as CommandRuntime };
      }),
      canStart: () => true,
      admit: async (_id, execute) => await execute(),
      shouldReport: async (commands) => await personalReportsResults(commands.persistenceRoot),
      intervalMs: 60_000
    });
    waker.start();
    try {
      await settle(waker);
      assert.deepEqual(quiet.submitted, []);
      assert.equal(ordinary.submitted.length, 1);
    } finally { waker.stop(); }
  } finally {
    await rm(off, { recursive: true, force: true });
    await rm(other, { recursive: true, force: true });
  }
}

console.log("task report waker tests passed");
