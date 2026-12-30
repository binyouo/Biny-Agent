/** 个人助手主对话把项目里的活转给那个项目：认项目、只送一次、没送到时说清楚。 */
import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { buildTimelineRows } from "../src/desktop/bridge/timelineRows.js";
import { BridgeSessionView } from "../src/desktop/bridge/sessionView.js";
import type { DesktopSessionDocument } from "../src/desktop/protocol.js";
import { personalStateDir } from "../src/runtime/personalMain.js";
import {
  handOffToProject, listHandoffProjects, matchHandoffProject, ProjectHandoffInbox, projectHandoffRules, writeHandoffProjects, type HandoffProject
} from "../src/runtime/projectHandoff.js";
import type { SessionEvent } from "../src/session/events.js";
import { removeTestRoot } from "./helpers/memoryOwnerCleanup.js";

const project = (id: string, name: string, root = `/code/${id}`): HandoffProject => ({ id, name, path: root, dataRoot: `/nowhere/${id}` });

async function setup(t: TestContext, deliver: (projectId: string, message: string, id: string) => Promise<string>, inboxes = 1): Promise<void> {
  await removeTestRoot(personalStateDir(), { recursive: true, force: true });
  await writeHandoffProjects([project("p1", "账本 App"), project("p2", "Biny-Agent")]);
  for (let index = 0; index < inboxes; index += 1) {
    const inbox = new ProjectHandoffInbox(deliver);
    await inbox.start();
    t.after(() => { inbox.stop(); });
  }
}

test("a project is found by its name, folder or path; anything unclear names the choices", () => {
  const projects = [project("p1", "账本 App"), project("p2", "Biny-Agent"), project("p3", "同名", "/a/same"), project("p4", "同名", "/b/same")];
  assert.equal(matchHandoffProject(projects, " 账本 App ").id, "p1");
  assert.equal(matchHandoffProject(projects, "biny-agent").id, "p2");
  assert.equal(matchHandoffProject(projects, "/b/same").id, "p4");
  assert.throws(() => matchHandoffProject(projects, "同名"), /\/a\/same, \/b\/same/u);
  assert.throws(() => matchHandoffProject(projects, "没有的"), /账本 App, Biny-Agent/u);
  assert.throws(() => matchHandoffProject([], "x"), /no projects/u);
});

test("without any listed project the personal conversation is not told to hand work over", async () => {
  await removeTestRoot(personalStateDir(), { recursive: true, force: true });
  assert.equal(await projectHandoffRules(), undefined);
  await writeHandoffProjects([]);
  assert.equal(await projectHandoffRules(), undefined);
});

test("the request reaches the project exactly once even with two desktops, and leaves nothing behind", async (t) => {
  const delivered: Array<[string, string]> = [];
  const ids = new Set<string>();
  await setup(t, async (projectId, message, id) => { delivered.push([projectId, message]); ids.add(id); return `main-${projectId}`; }, 2);
  assert.match(await projectHandoffRules() ?? "", /账本 App \(\/code\/p1\)/u);
  const results = await Promise.all([handOffToProject("账本 App", "加一个按月汇总"), handOffToProject("p2", "修一下登录")]);
  assert.deepEqual(results, [
    { projectId: "p1", projectName: "账本 App", sessionId: "main-p1" }, { projectId: "p2", projectName: "Biny-Agent", sessionId: "main-p2" }
  ]);
  assert.deepEqual(delivered.sort(), [["p1", "加一个按月汇总"], ["p2", "修一下登录"]]);
  assert.equal(ids.size, 2);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(await readdir(path.join(personalStateDir(), "handoffs")), []);
});

test("a failed delivery and a closed desktop both say so, and a withdrawn request is never sent later", async (t) => {
  await setup(t, async () => { throw new Error("项目已移除。"); });
  await assert.rejects(handOffToProject("账本 App", "x"), /项目已移除/u);
  await removeTestRoot(personalStateDir(), { recursive: true, force: true });
  await writeHandoffProjects([project("p1", "账本 App")]);
  assert.equal((await listHandoffProjects()).length, 1);
  await assert.rejects(handOffToProject("账本 App", "x", { claimMs: 150 }), /not open/u);
  let sent = 0;
  const late = new ProjectHandoffInbox(async () => { sent += 1; return "s"; });
  await late.start();
  t.after(() => { late.stop(); });
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(sent, 0);
});

test("the personal conversation keeps one entry to the project, and a failed hand-off is an ordinary step", () => {
  const events = [
    { type: "user_message", content: "账本加汇总", messageId: "u1" },
    { type: "tool_call", tool: "ProjectHandoff", toolCallId: "t1", args: { project: "账本 App", message: "加汇总" } },
    { type: "tool_result", tool: "ProjectHandoff", toolCallId: "t1", result: { projectId: "p1", projectName: "账本 App", sessionId: "s" } },
    { type: "tool_call", tool: "ProjectHandoff", toolCallId: "t2", args: { project: "没有", message: "x" } },
    { type: "tool_error", tool: "ProjectHandoff", toolCallId: "t2", error: "No project matches" },
    { type: "assistant_message", content: "交过去了。", messageId: "a1" }
  ] as SessionEvent[];
  const view = new BridgeSessionView("p0", "s1", 1, false);
  view.completeLoad({ session: { id: "s1" }, events, liveEvents: [] } as unknown as DesktopSessionDocument);
  const rows = buildTimelineRows(view.turnsOf(), new WeakMap(), { sessionId: "s1", readOnly: false });
  assert.deepEqual(rows.flatMap((row) => row.kind === "project" ? [row.project] : []), [{ projectId: "p1", name: "账本 App" }]);
  assert.equal(rows.filter((row) => row.kind === "activity").length, 1);
});
