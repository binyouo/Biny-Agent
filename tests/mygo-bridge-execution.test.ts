import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BridgeSessionView } from "../src/desktop/bridge/sessionView.js";
import { buildTimelineRows } from "../src/desktop/bridge/timelineRows.js";
import { timelineItemDetail, findTool } from "../src/desktop/bridge/itemDetail.js";
import { widgetContent } from "../src/desktop/bridge/embeds.js";
import type { DesktopSessionDocument } from "../src/desktop/protocol.js";
import type { SessionEvent } from "../src/session/recorder.js";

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
