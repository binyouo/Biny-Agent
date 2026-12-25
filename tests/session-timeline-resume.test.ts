import assert from "node:assert/strict";
import { test } from "node:test";
import { appendLiveTimelineEvents, buildSessionTimeline, compactLiveTimelineEvents, createSessionTimelineProjector, type TimelineTurn } from "../src/desktop/renderer/src/sessionTimeline.js";
import { timelineTurnKey } from "../src/desktop/bridge/timelineRows.js";
import type { AgentHostEvent } from "../src/runtime/agentEvents.js";
import type { SessionEvent } from "../src/session/recorder.js";

const at = (tick: number): string => new Date(Date.UTC(2026, 11, 22) + tick * 10).toISOString();

type LiveInput = AgentHostEvent extends infer Event ? Event extends AgentHostEvent ? Omit<Event, "sessionId" | "runId" | "timestamp"> : never : never;

/** 按真实写入顺序造一段会话：正文增量先到界面，工具开始时整步正文才落盘。 */
function session(): { disk: SessionEvent[]; live: AgentHostEvent[]; say(text: string): void; tool(id: string, finish?: boolean): void; steer(id: string, text: string): void } {
  const disk: SessionEvent[] = [];
  const live: AgentHostEvent[] = [];
  let tick = 0, sequence = 0, spoken = "";
  const save = (event: SessionEvent, runId = "run-2"): void => {
    sequence += 1;
    disk.push({ ...event, time: at(tick), runtime: { runId, eventId: `e${String(sequence)}`, eventSeq: sequence } } as SessionEvent);
  };
  const emit = (event: LiveInput): void => {
    tick += 1;
    live.push({ sessionId: "s", runId: "run-2", timestamp: at(tick), ...event } as AgentHostEvent);
  };
  save({ type: "user_message", messageId: "u1", slotId: "u1", content: "第一个问题" }, "run-1");
  save({ type: "assistant_message", messageId: "a1", slotId: "u1", parentMessageId: "u1", replyToMessageId: "u1", content: "第一个回答" }, "run-1");
  save({ type: "turn_status", status: "completed", stopReason: "model_stop", steps: 1 }, "run-1");
  emit({ type: "message.user", messageId: "u2", content: "第二个问题" });
  save({ type: "user_message", messageId: "u2", slotId: "u2", parentMessageId: "a1", content: "第二个问题" });
  emit({ type: "run.started", messageId: "a2", input: "第二个问题", skills: [], model: { alias: "m", provider: "p", label: "m", reasoning: "" } });
  return {
    disk, live,
    say(text) {
      emit({ type: "assistant.delta", content: text });
      spoken += text;
    },
    tool(id, finish = true) {
      emit({ type: "tool.started", toolCallId: id, tool: "Read", args: { path: `${id}.ts` } });
      save({ type: "tool_call", tool: "Read", toolCallId: id, args: { path: `${id}.ts` }, assistantContent: spoken || undefined });
      spoken = "";
      if (!finish) return;
      emit({ type: "tool.completed", toolCallId: id, tool: "Read", result: { content: id } });
      save({ type: "tool_result", tool: "Read", toolCallId: id, result: { content: id } });
    },
    steer(id, text) {
      save({ type: "assistant_message", content: spoken });
      spoken = "";
      emit({ type: "message.user", messageId: id, content: text, delivery: "steer" });
      save({ type: "user_message", messageId: id, content: text, metadata: { queuedDelivery: "steer" } });
    }
  };
}

const outline = (turn: TimelineTurn | undefined): string[] => (turn?.steps ?? []).map((step) =>
  step.kind === "tool" ? `${step.tool.id}:${step.tool.status}` : step.kind === "user" ? `插话:${step.content}` : step.content);
const project = (events: SessionEvent[], liveEvents: AgentHostEvent[]): TimelineTurn[] =>
  createSessionTimelineProjector().update({ sessionId: "s", events, liveEvents });

function compareWithComplete(source: ReturnType<typeof session>, partial: AgentHostEvent[]): TimelineTurn[] {
  const complete = buildSessionTimeline(source.disk, source.live);
  for (const turns of [buildSessionTimeline(source.disk, partial), project(source.disk, partial)]) {
    assert.deepEqual(turns.map(timelineTurnKey), complete.map(timelineTurnKey), "回合不能拆开或重复");
    assert.deepEqual(outline(turns.at(-1)), outline(complete.at(-1)));
    assert.equal(turns.at(-1)?.status, "running");
    assert.equal(turns.at(-1)?.user, "第二个问题");
    assert.equal(turns.at(-1)?.userMessageIndex, complete.at(-1)?.userMessageIndex);
  }
  return complete;
}

test("执行中重新打开时，早先的步骤从磁盘补上，之后的实时内容接在同一轮", () => {
  const source = session();
  for (const id of ["c0", "c1", "c2"]) { source.say(`先看 ${id}`); source.tool(id); }
  const opened = source.live.length;
  source.say("还差");
  source.say("最后一个");
  source.tool("c3", false);
  assert.deepEqual(outline(compareWithComplete(source, source.live.slice(opened)).at(-1)),
    ["先看 c0", "c0:success", "先看 c1", "c1:success", "先看 c2", "c2:success", "还差最后一个", "c3:running"]);
});

test("读取会话之后才到的第一条实时事件也接到磁盘上的回合", () => {
  const source = session();
  source.say("先看入口");
  source.tool("c0");
  const events = [...source.disk], opened = source.live.length;
  const projector = createSessionTimelineProjector();
  const before = projector.update({ sessionId: "s", events, liveEvents: [] });
  assert.equal(before.length, 2);
  source.say("继续");
  source.say("推进");
  const after = [opened + 1, opened + 2].map((end) => projector.update({ sessionId: "s", events, liveEvents: source.live.slice(opened, end) }));
  assert.deepEqual(after.map((turns) => turns.length), [2, 2]);
  assert.deepEqual(outline(after[1]?.at(-1)), ["先看入口", "c0:success", "继续推进"]);
});

test("开头被丢弃的长回合不重复已经落盘的正文，插话仍留在同一轮", () => {
  const source = session();
  source.say("第一步");
  source.tool("c0");
  source.say("第二步");
  source.steer("u3", "换个方向");
  source.say("第三");
  const kept = source.live.length;
  source.say("步");
  source.tool("c1");
  source.say("收尾");
  const turns = compareWithComplete(source, source.live.slice(kept));
  assert.deepEqual(outline(turns.at(-1)), ["第一步", "c0:success", "第二步", "插话:换个方向", "第三步", "c1:success", "收尾"]);
});

test("执行中的授权和工具结果继续更新磁盘补出的步骤", () => {
  const source = session();
  source.tool("c0", false);
  const opened = source.live.length;
  const base = { sessionId: "s", runId: "run-2", timestamp: at(500) };
  source.live.push({ ...base, type: "permission.requested", requestId: "p1", toolCallId: "c0", request: { tool: "Read", args: {} } } as unknown as AgentHostEvent);
  const waiting = project(source.disk, source.live.slice(opened)).at(-1);
  assert.equal(waiting?.status, "waiting_permission");
  assert.equal(waiting?.tools[0]?.permission?.requestId, "p1");
  source.live.push({ ...base, type: "tool.completed", toolCallId: "c0", tool: "Read", result: { content: "ok" } });
  assert.deepEqual(outline(project(source.disk, source.live.slice(opened)).at(-1)), ["c0:success"]);
});

test("收短很长的实时事件后画面不变，最近的事件保持原对象", () => {
  const source = session();
  for (let step = 0; step < 6; step += 1) {
    for (let index = 0; index < 900; index += 1) source.say(`${String(step)}-${String(index)} `);
    source.tool(`c${String(step)}`);
  }
  const short = compactLiveTimelineEvents(source.live);
  assert.ok(short.length < 1_100, String(short.length));
  assert.ok(source.live.slice(-1_000).every((event) => short.includes(event)));
  assert.deepEqual(outline(buildSessionTimeline(source.disk, short).at(-1)), outline(buildSessionTimeline(source.disk, source.live).at(-1)));
  assert.deepEqual(appendLiveTimelineEvents([], short).filter((event) => event.type === "tool.started").length, 6);
});

test("合并后仍然太多时丢掉最早的步骤，由磁盘补上", () => {
  const source = session();
  for (let step = 0; step < 1_700; step += 1) source.tool(`c${String(step)}`);
  const short = compactLiveTimelineEvents(source.live);
  assert.ok(short.length <= 3_002, String(short.length));
  assert.deepEqual(short.slice(0, 2).map((event) => event.type), ["message.user", "run.started"]);
  compareWithComplete(source, short);
});
