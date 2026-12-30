/** 主动说的话末尾带的原因、类别和快捷回应：贴出前取下，时间线上变成按钮。 */
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { buildTimelineRows } from "../src/desktop/bridge/timelineRows.js";
import { buildSessionTimeline } from "../src/desktop/renderer/src/sessionTimeline.js";
import { personalCheckInAutomationId, personalRoutineReason } from "../src/runtime/personalCheckIn.js";
import { personalStateDir } from "../src/runtime/personalMain.js";
import { splitPersonalNote } from "../src/runtime/personalNote.js";
import { enqueuePersonalNotice, listPersonalNotices, personalNoticeMetadata } from "../src/runtime/personalNotices.js";
import { recordPersonalRoutineSource } from "../src/runtime/personalRoutines.js";
import type { SessionEvent } from "../src/session/events.js";
import { removeTestRoot } from "./helpers/memoryOwnerCleanup.js";

test("only trailing extra lines are taken off, and broken ones never cost the message", () => {
  assert.deepEqual(splitPersonalNote("房租周五到期，要续吗？\n\n[[why: 你上周说月底前要定]]\n[[topic：房租]]\n[[replies: 续租，帮我写回复 | 还没想好 | 续租，帮我写回复 |]]\n"), {
    text: "房租周五到期，要续吗？", why: "你上周说月底前要定", topic: "房租", replies: ["续租，帮我写回复", "还没想好"]
  });
  assert.deepEqual(splitPersonalNote("语法是 [[why: x]] 这样\n[[why: y]]\n正文"), { text: "语法是 [[why: x]] 这样\n[[why: y]]\n正文" });
  assert.deepEqual(splitPersonalNote("好\n[[replies: ]]\n[[why:]]"), { text: "好" });
  assert.deepEqual(splitPersonalNote(`好\n[[replies: a|b|c|d|${"长".repeat(60)}]]`), { text: "好", replies: ["a", "b", "c"] });
});

test("a notice keeps its own reason, falls back to where it came from, and stays quiet when only the extras are left", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-personal-note-"));
  t.after(async () => { await removeTestRoot(root, { recursive: true, force: true }); });
  await removeTestRoot(personalStateDir(), { recursive: true, force: true });
  await recordPersonalRoutineSource({ persistenceRoot: root, automationId: "a1", text: "每天告诉我天气" }, new Date(2026, 11, 7, 9));
  const why = await personalRoutineReason(root, { automationId: "a1", name: "天气" });
  assert.equal(why, "12 月 7 日你说「每天告诉我天气」，让 Biny 建了例行任务「天气」，这是这次的结果。");
  assert.match(await personalRoutineReason(root, { automationId: personalCheckInAutomationId, name: "主动问候" }), /主动问候/u);
  const add = async (key: string, content: string) => await enqueuePersonalNotice({ key, kind: "routine", title: "天气", content, why });
  assert.equal(await add("own", "要下雨\n[[why: 你今天要出门]]\n[[topic: 天气]]"), "queued");
  assert.equal(await add("fallback", "要下雨"), "queued");
  assert.equal(await add("quiet", "(no output)\n[[why: 没事]]"), "skipped");
  const [own, fallback] = await listPersonalNotices();
  assert.deepEqual([own!.content, own!.why, own!.topic, fallback!.content, fallback!.why], ["要下雨", "你今天要出门", "天气", "要下雨", why]);
});

test("quick replies are offered only on the last turn; work the user asked for carries no reason", () => {
  let parent: string | undefined;
  const say = (messageId: string, notice: object): SessionEvent[] => {
    const parentMessageId = parent;
    parent = messageId;
    return [
      { type: "agent_message", messageId, parentMessageId, slotId: messageId, message: { role: "assistant", content: [{ type: "text", text: "正文" }], stopReason: "stop" } },
      { type: "assistant_message", content: "正文", messageId, parentMessageId, slotId: messageId, metadata: { notice } }
    ];
  };
  const base = { key: "k", status: "delivered", order: "1", createdAt: "2026-12-28T01:00:00.000Z", content: "正文" } as const;
  const events = [
    ...say("n1", personalNoticeMetadata({ ...base, kind: "routine", title: "天气", why: "你要出门", replies: ["好"] }).notice as object),
    ...say("n2", { kind: "task", title: "比价", why: "不显示" }),
    ...say("n3", { kind: "routine", title: "以前的，没有原因" }),
    ...say("n4", { kind: "heartbeat", title: "心跳", why: "例行检查时发现的", replies: ["知道了", 3] })
  ];
  const notes = (readOnly: boolean) => buildTimelineRows(buildSessionTimeline(events, []), new WeakMap(), { sessionId: "main", readOnly })
    .flatMap((row) => row.kind === "note" ? [row.note] : []);
  assert.deepEqual(notes(false), [
    { why: "你要出门", topic: "天气", replies: undefined },
    { why: "例行检查时发现的", topic: "例行检查发现的事", replies: ["知道了"] }
  ]);
  assert.deepEqual(notes(true).map(({ replies }) => replies), [undefined, undefined]);
});
