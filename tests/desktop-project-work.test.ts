/** 桌面端的项目对话：手动新建才有、另起一个时旧的留着；侧栏一行要说什么；对话里派出的事单独成一张卡片。 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { BridgeSessionView } from "../src/desktop/bridge/sessionView.js";
import { buildTimelineRows } from "../src/desktop/bridge/timelineRows.js";
import { DesktopProjectWork, summarize } from "../src/desktop/electron/main/DesktopProjectWork.js";
import type { DesktopSessionDocument } from "../src/desktop/protocol.js";
import { personalStateDir } from "../src/runtime/personalMain.js";
import { takeProjectHandoffs } from "../src/runtime/projectHandoff.js";
import { readProjectMain, readProjectMainPointer, writeProjectMainPointer } from "../src/runtime/projectMain.js";
import { projectWorkNextInput, projectWorkSummaryInput, type ProjectWork } from "../src/runtime/projectWork.js";
import { readSessionCatalogRecord } from "../src/session/catalog.js";
import type { SessionEvent } from "../src/session/recorder.js";
import { agentDir, listSessionFiles, sessionFilePath } from "../src/session/store.js";

const work = (id: string, status: ProjectWork["status"], extra: Partial<ProjectWork> = {}): ProjectWork => ({
  workId: `work-${id.repeat(8)}`, title: `事${id}`, mode: "isolated", status, parentSessionId: "main", requests: [{ text: "要求", at: "2026-01-01T00:00:00.000Z" }],
  createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", ...extra
});

async function fixture(t: { after(fn: () => Promise<void>): void }) {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-desktop-project-"));
  t.after(async () => { await rm(root, { recursive: true, force: true }); });
  const connects: string[] = [];
  const service = new DesktopProjectWork({
    list: () => [{ id: "p1", name: "账本", path: root }, { id: "gone", name: "拔掉的盘", path: "/gone" }],
    dataRoot: async (id) => { if (id === "gone") throw new Error("ENOENT"); return root; },
    deleteSession: async (_projectId, sessionId) => { await rm(sessionFilePath(root, sessionId)); }
  }, {
    connected: () => false, connect: async (id) => { connects.push(id); }, message: async () => undefined, act: async () => undefined,
    approval: (_projectId, sessionId) => sessionId === "s-d" ? { requestId: "p1" } : undefined,
    models: async () => { throw new Error("config unreadable"); }
  });
  const save = async (item: ProjectWork): Promise<void> => {
    const dir = path.join(agentDir(root), "work");
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, `${item.workId}.json`), JSON.stringify(item));
  };
  return { root, service, connects, save };
}

test("project instructions can be edited even when the models cannot be read", async (t) => {
  const { service } = await fixture(t);
  assert.deepEqual(await service.preferences("p1"), { instructions: "", concurrency: 3, model: "", models: [] });
  await service.savePreferences("p1", { instructions: " 都用中文 ", concurrency: 5, model: "fast" });
  assert.deepEqual(await service.preferences("p1"), { instructions: "都用中文", concurrency: 5, model: "fast", models: [] });
  await assert.rejects(service.savePreferences("p1", { instructions: "", concurrency: 99, model: "" }));
});

test("a project has one conversation; starting over keeps the old one under a dated name", async (t) => {
  const { root, service } = await fixture(t);
  await assert.rejects(service.main("p1"), /还没有新建项目/u);
  assert.equal(await readProjectMain(root), undefined, "opening a directory does not turn it into a project");
  const [first, again] = await Promise.all([service.create("p1", "账本改版"), service.create("p1", "另一个名字")]);
  assert.equal(first.sessionId, again.sessionId, "opening twice at once does not create two");
  assert.equal((await readSessionCatalogRecord(root, first.sessionId))?.title, "账本改版");
  await writeFile(sessionFilePath(root, first.sessionId), "history\n");

  const next = await service.main("p1", true);
  assert.notEqual(next.sessionId, first.sessionId);
  assert.equal(await readProjectMainPointer(root), next.sessionId);
  assert.match((await readSessionCatalogRecord(root, first.sessionId))?.title ?? "", /^账本改版（到 \d+ 月 \d+ 日）$/u);
  assert.equal(await readFile(sessionFilePath(root, first.sessionId), "utf8"), "history\n");

  await rm(sessionFilePath(root, next.sessionId));
  const repaired = await service.main("p1");
  assert.ok((await listSessionFiles(root)).includes(`${repaired.sessionId}.jsonl`), "a deleted conversation is replaced");
  await assert.rejects(service.create("unknown", "x"), /已移除/u);
});

test("a project can be renamed, unpinned and removed without touching the directory", async (t) => {
  const { root, service, save } = await fixture(t);
  const { sessionId } = await service.create("p1", "账本改版");
  await service.update("p1", { pinned: false });
  await service.update("p1", { name: "账本二期" });
  assert.deepEqual(await readProjectMain(root), { sessionId, name: "账本二期", pinned: false });
  await writeFile(sessionFilePath(root, sessionId), "history\n");
  await save(work("a", "running"));
  await assert.rejects(service.remove("p1"), /还有事没做完/u);
  await save(work("a", "done"));
  await service.remove("p1");
  assert.equal((await service.overview())[0]?.name, undefined);
  assert.equal(await readFile(sessionFilePath(root, sessionId), "utf8"), "history\n", "the conversation stays in the directory");
  await assert.rejects(service.update("p1", { pinned: true }), /已经移除/u);
});

test("conversations created just by opening a directory are cleaned up; used ones stay as projects", async (t) => {
  const { root, service } = await fixture(t);
  await mkdir(path.dirname(sessionFilePath(root, "auto")), { recursive: true });
  await writeFile(sessionFilePath(root, "auto"), "");
  await writeProjectMainPointer(root, "auto");
  await service.migrate();
  assert.equal(await readProjectMain(root), undefined);
  assert.deepEqual(await listSessionFiles(root), []);

  await writeFile(sessionFilePath(root, "used"), "history\n");
  await writeProjectMainPointer(root, "used");
  await service.migrate();
  assert.deepEqual(await readProjectMain(root), { sessionId: "used", name: "账本", pinned: true });

  const { sessionId } = await service.main("p1", true);
  await service.migrate();
  assert.equal(await readProjectMainPointer(root), sessionId, "a project the user created is kept even before its first message");
});

test("the overview says what needs the user first, and resumes a project with unfinished work once", async (t) => {
  const { service, connects, save } = await fixture(t);
  await service.create("p1", "账本改版");
  await save(work("a", "running"));
  await save(work("b", "queued", { pending: "secret task" }));
  await save(work("c", "review"));
  await save(work("d", "waiting", { sessionId: "s-d", waitingFor: "p1" }));
  const [project, unavailable] = await service.overview();
  assert.deepEqual({ ...project, mainSessionId: undefined }, { projectId: "p1", name: "账本改版", pinned: true, mainSessionId: undefined, working: 2, attention: 2, line: "等你定：事d", needs: [
    { key: "work-dddddddd:waiting:p1", workId: "work-dddddddd", title: "事d", status: "waiting" }, { key: "work-cccccccc:review:", workId: "work-cccccccc", title: "事c", status: "review" }
  ], open: [
    { workId: "work-dddddddd", title: "事d", status: "waiting" }, { workId: "work-cccccccc", title: "事c", status: "review" },
    { workId: "work-aaaaaaaa", title: "事a", status: "running" }, { workId: "work-bbbbbbbb", title: "事b", status: "queued" }
  ] });
  assert.deepEqual(unavailable, { projectId: "gone", working: 0, attention: 0, needs: [], open: [] });
  await service.overview();
  assert.deepEqual(connects, ["p1"]);
  const { items } = await service.work("p1");
  assert.ok(items.every((item) => !("pending" in item)));
  assert.deepEqual(items.filter((item) => item.approval).map((item) => [item.workId, item.key]), [["work-dddddddd", "work-dddddddd:waiting:p1"]]);
  assert.deepEqual(summarize([work("a", "queued"), work("b", "running"), work("c", "done")]), { working: 2, attention: 0, line: "在做：事b", needs: [], open: [
    { workId: "work-bbbbbbbb", title: "事b", status: "running" }, { workId: "work-aaaaaaaa", title: "事a", status: "queued" }
  ] });
  const pr = { url: "https://github.com/acme/app/pull/7", number: 7, state: "open" as const, fixes: 0, seenAt: "2026-01-01T00:00:00.000Z", changedAt: "2026-01-01T00:00:00.000Z", note: { kind: "comments" as const, text: "改个名字" } };
  assert.equal(summarize([{ ...work("a", "review"), pr }]).needs[0]?.pr, "comments");
  assert.deepEqual(summarize([work("c", "done"), work("d", "cancelled")]), { working: 0, attention: 0, line: undefined, needs: [], open: [] });
});

test("a next step that was not arranged before Biny quit brings the project back up", async (t) => {
  const { service, connects, save } = await fixture(t);
  await save(work("a", "review", { batch: "ask-1", then: "再改" }));
  await service.overview();
  assert.deepEqual(connects, [], "a directory without a project stays quiet");
  await service.create("p1", "账本改版");
  await service.overview();
  assert.deepEqual(connects, ["p1"]);
  const { items } = await service.work("p1");
  assert.equal(items[0]?.then, "再改");
});

test("a project that was just handed work is connected once, so its questions can surface", async (t) => {
  const { service, connects } = await fixture(t);
  await takeProjectHandoffs();
  const marks = path.join(personalStateDir(), "handoffs");
  await mkdir(marks, { recursive: true });
  await writeFile(path.join(marks, "a.json"), JSON.stringify({ projectId: "p1" }));
  await writeFile(path.join(marks, "b.json"), JSON.stringify({ projectId: "removed" }));
  await service.overview();
  await service.overview();
  assert.deepEqual(connects, ["p1"]);
});

test("dispatched work becomes a card in the project conversation; follow-ups name the work they went to", () => {
  const events = [
    { type: "user_message", content: "改颜色，写说明", messageId: "u1" },
    { type: "tool_call", tool: "ProjectWork", toolCallId: "t1", args: { action: "start", title: "改颜色", task: "…" } },
    { type: "tool_result", tool: "ProjectWork", toolCallId: "t1", result: { workId: "work-aaaaaaaa", title: "改颜色", status: "running" } },
    { type: "tool_call", tool: "ProjectWork", toolCallId: "t2", args: { action: "message", workId: "work-aaaaaaaa", message: "深一点" } },
    { type: "tool_result", tool: "ProjectWork", toolCallId: "t2", result: { workId: "work-aaaaaaaa", title: "改颜色", status: "running" } },
    { type: "tool_call", tool: "ProjectWork", toolCallId: "t3", args: { action: "list" } },
    { type: "tool_result", tool: "ProjectWork", toolCallId: "t3", result: { work: [] } },
    { type: "assistant_message", content: "安排好了。", messageId: "a1" }
  ] as SessionEvent[];
  const view = new BridgeSessionView("p1", "s1", 1, false);
  view.completeLoad({ session: { id: "s1" }, events, liveEvents: [] } as unknown as DesktopSessionDocument);
  const rows = buildTimelineRows(view.turnsOf(), new WeakMap(), { sessionId: "s1", readOnly: false });
  assert.deepEqual(rows.flatMap((row) => row.kind === "work" ? [row.work] : []), [{ workId: "work-aaaaaaaa", title: "改颜色" }, { workId: "work-aaaaaaaa", title: "改颜色", followUp: true }]);
  assert.equal(rows.filter((row) => row.kind === "activity").length, 1);
});

test("turns that follow finished work are labelled, not shown as the user's words", () => {
  const events = [{ type: "user_message", content: "查完再改", messageId: "u-1" }, ...[projectWorkNextInput, projectWorkSummaryInput].flatMap((content, index) => [
    { type: "user_message", content, messageId: `u${String(index)}`, parentMessageId: `u${String(index - 1)}`, metadata: { source: "auto" } },
    { type: "assistant_message", content: "好了。", messageId: `a${String(index)}`, parentMessageId: `u${String(index)}` }
  ])] as SessionEvent[];
  const view = new BridgeSessionView("p1", "s1", 1, false);
  view.completeLoad({ session: { id: "s1" }, events, liveEvents: [] } as unknown as DesktopSessionDocument);
  const rows = buildTimelineRows(view.turnsOf(), new WeakMap(), { sessionId: "s1", readOnly: false });
  assert.deepEqual(rows.flatMap((row) => row.kind === "label" ? [row.text] : []), ["上一步做完了，接着安排", "都做完了"]);
  assert.deepEqual(rows.flatMap((row) => row.kind === "user" ? [row.user.text] : []), ["查完再改"]);
});
