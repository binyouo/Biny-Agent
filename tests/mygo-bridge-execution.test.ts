import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BridgeSessionView } from "../src/desktop/bridge/sessionView.js";
import { buildTimelineRows, subagentRows } from "../src/desktop/bridge/timelineRows.js";
import { timelineItemDetail, findTool } from "../src/desktop/bridge/itemDetail.js";
import { widgetContent } from "../src/desktop/bridge/embeds.js";
import type { DesktopSessionDocument } from "../src/desktop/protocol.js";
import { TaskCommunication } from "../src/runtime/TaskCommunication.js";
import { RuntimeEventAuthority } from "../src/runtime/RuntimeAuthority.js";
import { DurableTaskRunStore } from "../src/runtime/TaskRunStore.js";
import { workerSessionId } from "../src/runtime/WorkerSession.js";
import { ensureAgentDirs } from "../src/session/store.js";
import { SessionRecorder, type SessionEvent } from "../src/session/recorder.js";

function timeline(events: SessionEvent[]) {
  const view = new BridgeSessionView("p1", "s1", 1, false);
  view.completeLoad({ session: { id: "s1" }, events, liveEvents: [] } as DesktopSessionDocument);
  const turns = view.turnsOf();
  const rows = buildTimelineRows(turns, new WeakMap(), { sessionId: "s1", readOnly: false }).filter(row => row.kind === "activity");
  return { view, turns, rows };
}

const user = (n: number): SessionEvent => ({ type: "user_message", content: "问题", messageId: "u" + n });
const reply = (n: number): SessionEvent => ({ type: "assistant_message", content: "回答", messageId: "a" + n });

test("按回合定位旧记录和重复 ID，不把第二轮结果显示给第一轮", () => {
  for (const toolCallId of [undefined, "same"]) {
    const { rows, view } = timeline([1, 2].flatMap((n): SessionEvent[] => [
      user(n), { type: "tool_call", tool: "Read", args: { path: "f" + n }, toolCallId },
      { type: "tool_result", tool: "Read", result: "file" + n, toolCallId }, reply(n)
    ]));
    assert.equal(rows.length, 2);
    for (const [n, row] of rows.entries()) {
      const id = row.activity.phases[0]!.tools![0]!.id;
      const block = timelineItemDetail(view.turnsOf(undefined, row.turn), id)?.blocks.at(-1);
      assert.ok(block?.kind === "file");
      assert.equal(block.text, "file" + (n + 1));
    }
    assert.deepEqual(view.turnsOf(undefined, "removed"), []);
  }
});

const bash = ["before", "after"].map(stdout => {
  const call = { tool: "Bash", toolCallId: "c" };
  const { turns, rows } = timeline([user(1), { type: "tool_call", ...call, args: { command: "echo demo" } },
    { type: "tool_result", ...call, result: { exitCode: 0, stdout } }, reply(1)]);
  return { rows, detail: timelineItemDetail(turns, "c") };
});

test("工具有没有生效不确定而停下的回合，说明是哪个工具和原因", () => {
  const call = { tool: "ComputerAction", toolCallId: "c" };
  const stop = "Cannot continue: tool ComputerAction (op_1) has an unknown side effect. Inspect its outcome before retrying.";
  const outcome = (message: string) => {
    const { turns } = timeline([user(1), { type: "tool_call", ...call, args: {} },
      { type: "tool_result", ...call, result: { status: "unknown", error: "输入参数被拒绝" }, executionStatus: "unknown", operationId: "op_1" },
      { type: "error", message }, { type: "turn_status", status: "failed", stopReason: "provider_error", steps: 1, summary: message }]);
    const row = buildTimelineRows(turns, new WeakMap(), { sessionId: "s1", readOnly: false }).find((candidate) => candidate.kind === "outcome");
    assert.ok(row?.kind === "outcome");
    return row.outcome.text;
  };
  assert.match(outcome(stop), /执行结果未知，请先检查实际结果，再决定是否重试。\n原因：输入参数被拒绝$/u);
  assert.equal(outcome("另一个失败"), "另一个失败");
});

test("普通命令的结果变化会使执行详情失效", () => {
  const versions = bash.map(v => v.rows[0]!.activity.phases[0]!.tools![0]!.revision);
  assert.notEqual(versions[0], versions[1]);
});

test("原生时间线重新同步命令结果并跟随脚本内的交互卡片", { skip: process.env.BINY_MYGO_TEST_UI !== "1" }, () => {
  const parent = { tool: "exec", toolCallId: "parent" };
  const child = { tool: "WidgetRenderer", toolCallId: "parent:nested:1", parentToolCallId: "parent" };
  const widgets = [false, true].map(done => {
    const events: SessionEvent[] = [user(1), { type: "tool_call", ...parent, args: { code: "return await render()" } },
      { type: "tool_call", ...child, args: { title: "未完成", html: "<b>1" } }];
    if (done) events.push({ type: "tool_result", ...child, result: { kind: "widget", title: "已完成", html: "<b>12</b>" } });
    const { turns, rows } = timeline(events);
    return { rows, detail: widgetContent(findTool(turns, child.toolCallId)!) };
  });
  const dir = mkdtempSync(path.join(tmpdir(), "mygo-execution-"));
  try {
    const file = path.join(dir, "inputs.json");
    writeFileSync(file, JSON.stringify({ bash, widgets }));
    execFileSync("go", ["test", "-mod=readonly", "-count=1", "-run", "^TestExecutionRefresh$", "./internal/app"], {
      cwd: fileURLToPath(new URL("../native/mygo-desktop/", import.meta.url)),
      env: { ...process.env, BINY_MYGO_EXECUTION: file }, stdio: "inherit", timeout: 120_000
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("跟随当前执行与查看旧尝试的详情互不覆盖，失败信息不跨尝试显示", async () => {
  const { view } = timeline([]);
  const cursors: number[] = [];
  const inspect = async (taskRunId: string, options: import("../src/runtime/TaskCommunication.js").TaskInspectionOptions) => {
    cursors.push(options.afterSequence ?? 0);
    const time = "2026-01-01T00:00:00Z";
    const attemptId = options.attemptId ?? "new";
    return {
      taskRunId, sessionId: "s1", attemptId, title: "检查", status: "completed" as const,
      attempts: [{ attemptId: "old", status: "failed" as const }, { attemptId: "new", status: "completed" as const }],
      cursor: options.summary ? 0 : 2, createdAt: time, updatedAt: time, hasMore: false, messages: [], revision: 1, resumable: false, inputOpen: false,
      activity: options.summary ? [] : [
        { id: "a", kind: "tool_call" as const, tool: "Read", toolCallId: "same", args: { path: "demo" }, createdAt: time, sequence: 1 },
        { id: "b", kind: "tool_result" as const, tool: "Read", toolCallId: "same", result: attemptId, createdAt: time, sequence: 2 }
      ]
    };
  };
  const recorded = { id: "t", tool: "Task", updates: [], status: "failed" as const, error: "第一次失败", result: { attemptId: "old" } };
  const { transcript } = view.task("t", undefined, inspect);
  const latest = await transcript.read(recorded, "助手", "s1");
  const header = await transcript.read(recorded, "助手", "s1", true);
  assert.deepEqual(header.rows, []);
  assert.equal(findTool(view.turnsOf("t"), "same")?.result, "new");
  await transcript.read(recorded, "助手", "s1");
  assert.deepEqual(cursors, [0, 0, 2]);
  const previous = await view.task("t", "old", inspect).transcript.read(recorded, "助手", "s1");
  assert.equal(latest.failure, undefined);
  assert.equal(previous.failure, "第一次失败");
  assert.equal(previous.status, "failed");
  assert.equal(findTool(view.turnsOf("t"), "same")?.result, "new");
  assert.equal(findTool(view.turnsOf("t", undefined, "old"), "same")?.result, "old");
  assert.deepEqual(view.turnsOf("t", undefined, "deleted"), []);
});

test("嵌套 Task 使用自己的执行身份，等待启动时不读取未获准的任务", () => {
  const tool = { id: "inner", tool: "Task", args: { name: "复核助手" }, status: "running" as const, updates: [] };
  const nested = (started: boolean) => subagentRows("outer", [{
    kind: "tool", id: tool.id, tool: { ...tool, result: started ? { taskRunId: "worker:inner" } : undefined }
  }], true, "s1")[0];
  const waiting = nested(false);
  assert.ok(waiting?.kind === "task" && waiting.task.deferred);
  const ready = nested(true);
  assert.ok(ready?.kind === "task");
  assert.equal(ready.task.taskRunId, "worker:inner");
  assert.equal(ready.task.deferred, undefined);
  assert.equal(ready.task.permission, undefined);
});

test("子代理落盘的内部调用按显式父 ID 归入脚本，无需依赖 ID 前缀", async t => {
  const root = mkdtempSync(path.join(tmpdir(), "mygo-child-script-"));
  const previous = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = path.join(root, "state");
  t.after(() => {
    if (previous === undefined) delete process.env.BINY_AGENT_DIR;
    else process.env.BINY_AGENT_DIR = previous;
    rmSync(root, { recursive: true, force: true });
  });
  const authority = await RuntimeEventAuthority.open(root);
  const tasks = await DurableTaskRunStore.open(root, authority);
  tasks.create({ taskRunId: "child", sessionId: "s1", task: { prompt: "检查记录", communication: true } });
  const attempt = tasks.createAttempt("child");
  tasks.transition("child", "queued");
  tasks.transition("child", "running", { attemptId: attempt.attemptId });
  await ensureAgentDirs(root);
  const recorder = new SessionRecorder(root, workerSessionId(attempt.attemptId), undefined, authority);
  const communication = new TaskCommunication(tasks, "s1");
  try {
    const parent = { tool: "exec", toolCallId: "job" };
    const child = { tool: "Read", toolCallId: "opaque-id" };
    await recorder.recordAndFlush({ type: "user_message", content: "检查记录" });
    await recorder.recordAndFlush({ type: "tool_call", ...parent, args: { code: "return await check()" } });
    await recorder.recordAndFlush({ type: "tool_call", ...child, parentToolCallId: "job", args: { path: "demo.go" } });
    await recorder.recordAndFlush({ type: "tool_result", ...child, result: "package demo" });
    await recorder.recordAndFlush({ type: "tool_result", ...parent, result: { ok: true, childCalls: [] } });
    const { view } = timeline([]);
    const { transcript } = view.task("child", undefined, (id, options) => communication.inspect(id, options));
    const data = await transcript.read(undefined, "复核", "s1");
    assert.equal(data.rows.length, 1);
    const row = data.rows[0];
    assert.ok(row?.kind === "activity");
    assert.deepEqual(row.activity.phases.flatMap(phase => phase.tools?.map(tool => tool.id) ?? []), ["job"]);
    const detail = timelineItemDetail(transcript.turns, "job");
    assert.match(JSON.stringify(detail), /package demo/u);
  } finally {
    await recorder.close();
    communication.close();
    tasks.close();
    authority.close();
  }
});

test("子代理按正文隔开组，只有当前组展开，长思考原文按需读取", () => {
  const content = "第一行\n" + "接下来继续核对。".repeat(300) + "末尾";
  const { turns } = timeline([
    user(1), { type: "tool_call", tool: "Read", toolCallId: "read", reasoningContent: content, args: { path: "test.ts" } },
    { type: "tool_result", tool: "Read", toolCallId: "read", result: "ok" }, reply(1)
  ]);
  const steps = turns[0]!.steps;
  const rows = subagentRows("task", [...steps,
    { kind: "tool", id: "check", tool: { id: "check", tool: "Bash", status: "running", args: { command: "test" }, updates: [] } }
  ], true, "s1");
  const groups = rows.flatMap(row => row.kind === "activity" ? [row.activity] : []);
  assert.deepEqual(groups.map(group => [group.running, group.header.title]), [[false, "用了 1 个工具"], [true, "执行中"]]);
  const phase = groups[0]!.phases[0]!;
  assert.ok(phase.preview?.startsWith("第一行\n接下来"));
  assert.ok(phase.truncated);
  assert.equal(phase.preview?.includes("末尾"), false);
  assert.deepEqual(timelineItemDetail(turns, phase.id)?.blocks, [{ kind: "thinking", text: content }]);
});

test("工具图标区分操作类型，失败不改变组摘要或真实状态", () => {
  const names = ["Bash", "Read", "Grep", "Edit", "Skill", "WebFetch", "unknown"];
  const rows = subagentRows("task", names.map((tool, i) => ({
    kind: "tool", id: String(i), tool: { id: String(i), tool, status: "failed", updates: [] }
  })), false, "s1");
  const group = rows.find(row => row.kind === "activity")!.activity;
  assert.doesNotMatch(group.header.detail, /失败/);
  const calls = group.phases.flatMap(phase => phase.tools ?? []);
  assert.deepEqual(calls.map(call => call.icon), ["terminal", "file-text", "text-search", "file-pen", "wand", "globe", "wrench"]);
  assert.ok(calls.every(call => call.status === "failed"));
});
