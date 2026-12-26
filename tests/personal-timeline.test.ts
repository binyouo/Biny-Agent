/** 主对话的时间线：后台贴回的结论重新打开后仍自成一轮；从最近一个检查点开始分页显示。 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSessionTimeline, checkpointPageStart, createSessionTimelineProjector, type TimelineTurn } from "../src/desktop/renderer/src/sessionTimeline.js";
import { buildTimelineRows } from "../src/desktop/bridge/timelineRows.js";
import { readSessionHistoryPage, readStoredSessionEvents, type SessionEvent } from "../src/session/events.js";
import { ensureAgentDirs, sessionFilePath } from "../src/session/store.js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

test("后台结论不并进上一轮的回复", () => {
  // 和 AgentSession 实际落盘的一样：规范消息树（agent_message）加展示用的 assistant_message。
  const reply = (messageId: string, parentMessageId: string, slotId: string, text: string): SessionEvent =>
    ({ type: "agent_message", messageId, parentMessageId, slotId, message: { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } });
  const events: SessionEvent[] = [
    { type: "user_message", content: "帮我比一下两家的价格", messageId: "u1" },
    reply("a1", "u1", "u1", "好，我派到后台去比。"),
    { type: "assistant_message", content: "好，我派到后台去比。", messageId: "a1", replyToMessageId: "u1", slotId: "u1" },
    reply("n1", "a1", "n1", "两家差 ¥80，建议买 A。"),
    { type: "assistant_message", content: "两家差 ¥80，建议买 A。", messageId: "n1", parentMessageId: "a1", slotId: "n1",
      metadata: { notice: { kind: "task", title: "比价", replyTo: { sessionId: "main", messageId: "u1", text: "帮我比一下两家的价格" } } } },
    { type: "user_message", content: "谢谢", messageId: "u2", parentMessageId: "n1" },
    reply("a2", "u2", "u2", "不客气。"),
    { type: "assistant_message", content: "不客气。", messageId: "a2", replyToMessageId: "u2", slotId: "u2" }
  ];
  const turns = buildSessionTimeline(events, []);
  assert.deepEqual(turns.map(turn => [turn.user, turn.assistant, turn.notice?.kind]), [
    ["帮我比一下两家的价格", "好，我派到后台去比。", undefined],
    ["", "两家差 ¥80，建议买 A。", "task"],
    ["谢谢", "不客气。", undefined]
  ]);
  const notice = turns[1]!;
  assert.equal(notice.automated, true);
  assert.deepEqual(notice.notice, { kind: "task", title: "比价", replyTo: { messageId: "u1", text: "帮我比一下两家的价格" } });
  assert.deepEqual(createSessionTimelineProjector().update({ sessionId: "main", events, liveEvents: [] }), turns);
});

test("后台结论的来源行只写是哪件事，不带用时；以前贴进来的「无输出」不显示", () => {
  let parentMessageId: string | undefined;
  const notice = (messageId: string, kind: string, title: string, content: string, sourceId?: string): SessionEvent[] => {
    const parent = parentMessageId;
    parentMessageId = messageId;
    return [
      { type: "agent_message", messageId, parentMessageId: parent, slotId: messageId, message: { role: "assistant", content: [{ type: "text", text: content }], stopReason: "stop" } },
      { type: "assistant_message", content, messageId, parentMessageId: parent, slotId: messageId, time: "2026-12-26T13:30:00.000Z", metadata: { notice: { kind, title, sourceId } } }
    ];
  };
  const events = [
    ...notice("n1", "routine", "主动问候", "PR 可以合并了。", "check-in"), ...notice("n2", "routine", "主动问候", "(无输出)", "check-in"),
    ...notice("n3", "heartbeat", "心跳", "周五记得回房东。"), ...notice("n4", "message", "Telegram · 小林", "晚上一起吃饭？")
  ];
  const rows = buildTimelineRows(buildSessionTimeline(events, []), new WeakMap(), { sessionId: "main", readOnly: false });
  assert.deepEqual(rows.flatMap(row => row.kind === "label" ? [[row.text, row.tip, row.source, row.sourceId]] : row.kind === "assistant" ? [row.text] : []), [
    ["主动问候", "例行任务 · 主动问候", "routine", "check-in"], "PR 可以合并了。",
    ["例行检查", undefined, "heartbeat", undefined], "周五记得回房东。",
    ["Telegram · 小林", undefined, "message", undefined], "晚上一起吃饭？"
  ]);
  const actions = rows.flatMap(row => row.kind === "actions" ? [row.actions] : []);
  assert.deepEqual(actions.map(({ notice: posted, duration }) => [posted, duration]), [[true, undefined], [true, undefined], [true, undefined]]);
});

test("主对话从最近一个检查点开始显示，至少 20 轮、至多 80 轮，往前按页展开", () => {
  const turn = (index: number, checkpoint = false) => ({
    id: `t${String(index)}`, user: checkpoint ? "" : `q${String(index)}`, assistant: "", reasoning: "", skills: [], status: "completed", tools: [],
    steps: checkpoint ? [{ kind: "reasoning", id: `c${String(index)}`, content: "summary", notice: "compaction" }] : []
  }) as unknown as TimelineTurn;
  const turns = (count: number, checkpointAt?: number): TimelineTurn[] => Array.from({ length: count }, (_, index) => turn(index, index === checkpointAt));
  assert.equal(checkpointPageStart(turns(10), 0), 0);
  // 没有检查点：只先显示最近 80 轮。
  assert.equal(checkpointPageStart(turns(200), 0), 120);
  // 检查点在中间：从检查点那一轮开始。
  assert.equal(checkpointPageStart(turns(200, 150), 0), 150);
  // 检查点之后太少：至少显示 20 轮；太多：至多 80 轮。
  assert.equal(checkpointPageStart(turns(200, 195), 0), 180);
  assert.equal(checkpointPageStart(turns(200, 10), 0), 120);
  assert.equal(checkpointPageStart(turns(200, 150), 30), 120);
  assert.equal(checkpointPageStart(turns(200, 150), 500), 0);
});

test("a long main conversation remains browsable beyond the full replay event limit", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-pages-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await ensureAgentDirs(root);
  const line = JSON.stringify({ type: "user_message", content: "消息" }) + "\n";
  await writeFile(sessionFilePath(root, "main"), line.repeat(50_001) + '{"type":');
  const page = await readSessionHistoryPage(root, "main");
  assert.equal(page.events.length, 80);
  assert.ok(page.earlierCursor);
  await assert.rejects(readStoredSessionEvents(root, "main"), /50000 events/u);
});
