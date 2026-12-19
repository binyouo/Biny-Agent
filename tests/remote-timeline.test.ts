import assert from "node:assert/strict";
import { test } from "node:test";
import { remoteRequestSchema } from "../src/remote/api.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { compactTimelineValue, createRemoteSessionTimeline, findInTimeline, fitTimelineTurns } from "../src/remote/timeline.js";
import { writePersonalMainPointer } from "../src/runtime/personalMain.js";
import { SessionRecorder } from "../src/session/recorder.js";
import { ensureAgentDirs } from "../src/session/store.js";
import { toolDisplayName } from "../src/tools/presentation.js";
import type { TimelineTurn } from "../src/desktop/renderer/src/sessionTimeline.js";
import { mergeRemoteTurn } from "../src/desktop/renderer/src/remoteClient/remoteTurns.js";

function turn(id: string, assistant: string, userMessageId?: string): TimelineTurn {
  return { id, user: `question ${id}`, userMessageId, assistant, reasoning: "", skills: [], status: "completed", tools: [], steps: [] };
}

test("timeline payloads truncate long text and drop the oldest turns to fit one encrypted message", () => {
  assert.equal(compactTimelineValue({ a: "x".repeat(12), b: ["short", "y".repeat(20)] }, 10).a, `${"x".repeat(10)}\n…[已截断 2 字符]`);
  assert.deepEqual(compactTimelineValue({ n: 3, ok: true, none: null }, 1), { n: 3, ok: true, none: null });
  const turns = Array.from({ length: 6 }, (_, index) => turn(`t${index}`, "a".repeat(3_000)));
  assert.deepEqual(fitTimelineTurns(turns).map(item => item.id), turns.map(item => item.id), "small timelines pass through unchanged");
  const huge = Array.from({ length: 6 }, (_, index) => turn(`t${index}`, "b".repeat(40_000)));
  const fitted = fitTimelineTurns(huge, 20_000);
  assert.ok(JSON.stringify(fitted).length <= 20_000);
  assert.equal(fitted.at(-1)?.id, "t5", "the newest turn is always kept");
  assert.ok(fitted.length < huge.length);
  assert.match(fitted.at(-1)!.assistant, /已截断/u);
  const bash = { id: "c", tool: "bash", args: { command: "ls" }, status: "success" as const, updates: [], children: [{ id: "d", tool: "read_file", args: {}, status: "success" as const, updates: [] }] };
  const labelled = fitTimelineTurns([{ ...turn("tools", ""), tools: [bash], steps: [{ kind: "tool", id: "c", tool: bash }] }])[0]!;
  assert.equal((labelled.tools[0] as { label?: string }).label, toolDisplayName("bash"), "tools carry the desktop display name");
  assert.equal((labelled.tools[0]!.children![0] as { label?: string }).label, toolDisplayName("read_file"));
  assert.equal(((labelled.steps[0] as { tool: { label?: string } }).tool).label, toolDisplayName("bash"));
  const secret = fitTimelineTurns([turn("s", "token sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789")]);
  assert.ok(!JSON.stringify(secret).includes("abcdefghijklmnopqrstuvwxyz0123456789"), "secrets are redacted before leaving the host");
});

test("the timeline budget counts UTF-8 bytes, so Chinese text cannot overflow the encrypted message limit", () => {
  // 每轮 7000 个汉字：未触发字符串截断，按字符数三轮约 2.1 万，按 UTF-8 字节约 6.3 万。
  const turns = Array.from({ length: 3 }, (_, index) => turn(`t${index}`, "中".repeat(7_000)));
  const fitted = fitTimelineTurns(turns, 30_000);
  assert.ok(Buffer.byteLength(JSON.stringify(fitted)) <= 30_000);
  assert.deepEqual(fitted.map(item => item.id), ["t2"]);
  assert.equal(fitted[0]!.assistant, "中".repeat(7_000), "the kept turn is not truncated when it fits on its own");
});

test("timeline fitting stops reading older payloads once the newest suffix fills the budget", () => {
  let oldestReads = 0;
  const oldest = { ...turn("oldest", ""), get assistant() { oldestReads++; return "old"; } };
  const newest = turn("newest", '中文😀"\\\n');
  const middle = turn("middle", "history");
  const budget = Buffer.byteLength(JSON.stringify([middle, newest]));
  const turns = [oldest, turn("too-large", "a".repeat(400)), middle, newest];
  assert.deepEqual(fitTimelineTurns(turns, budget), [middle, newest]);
  assert.deepEqual(fitTimelineTurns(turns, budget - 1), [newest]);
  assert.equal(oldestReads, 0, "turns before the first excluded turn need no payload processing");
});

test("live turn pushes replace the matching turn, including after the persisted id changes", () => {
  const history = [turn("t1", "one", "m1"), turn("run-2", "partial", "m2")];
  assert.deepEqual(mergeRemoteTurn(history, turn("run-2", "more", "m2")).map(item => item.assistant), ["one", "more"]);
  assert.deepEqual(mergeRemoteTurn(history, turn("persisted-2", "final", "m2")).map(item => [item.id, item.assistant]), [["t1", "one"], ["persisted-2", "final"]]);
  assert.deepEqual(mergeRemoteTurn(history, turn("run-3", "new", "m3")).map(item => item.id), ["t1", "run-2", "run-3"]);
});

test("remote permission answers carry the desktop card's actions without widening approval", () => {
  const base = { id: "6f1b7a4e-3f43-4a52-9d2e-0b6b2c1d0a11", method: "permission", sessionId: "s1", requestId: "r1" };
  for (const [fields, valid] of [
    [{ approved: true }, true],
    [{ approved: true, action: "allow_once", scope: "once" }, true],
    [{ approved: true, action: "allow_always", scope: "command", confirmation: "yes" }, true],
    [{ approved: false, action: "deny" }, true],
    [{ approved: false, action: "deny_with_reason", message: "use the staging path" }, true],
    [{ approved: true, action: "deny" }, false],
    [{ approved: false, action: "allow_once" }, false],
    [{ approved: false, action: "deny", message: "no" }, false],
    [{ approved: true, action: "allow_once", scope: "session" }, false],
    [{ approved: true, scope: "tool" }, false],
    [{ approved: false, action: "deny_with_reason", message: "x".repeat(241) }, false]
  ] as const) assert.equal(remoteRequestSchema.safeParse({ ...base, ...fields }).success, valid, JSON.stringify(fields));
  assert.equal(remoteRequestSchema.safeParse({ id: base.id, method: "timeline", sessionId: "s1", turns: 31 }).success, false);
  assert.equal(remoteRequestSchema.safeParse({ id: base.id, method: "answer", sessionId: "s1", runId: "r", toolCallId: "c", response: { status: "skipped" } }).success, true);
});

test("earlier timeline pages walk back from the oldest loaded turn until the first one", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "biny-remote-pages-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await ensureAgentDirs(root);
  const recorder = new SessionRecorder(root);
  for (let index = 0; index < 5; index++) {
    recorder.record({ type: "user_message", messageId: `u${index}`, content: `question ${index}` });
    recorder.record({ type: "assistant_message", content: `answer ${index}` });
  }
  await recorder.close();
  const timeline = createRemoteSessionTimeline(root, recorder.sessionId, () => undefined);
  t.after(() => timeline.close());

  const latest = await timeline.read(2);
  assert.deepEqual(latest.turns.map(turn => turn.user), ["question 3", "question 4"]);
  assert.equal(latest.total, 5);
  assert.equal(latest.hasEarlier, true);
  const middle = await timeline.read(2, latest.turns[0]!.id);
  assert.deepEqual(middle.turns.map(turn => turn.user), ["question 1", "question 2"]);
  assert.equal(middle.hasEarlier, true);
  // 用户消息 id 也能定位：实时回合的 id 落盘后会变，用户消息 id 不变。
  const first = await timeline.read(2, "u1");
  assert.deepEqual(first.turns.map(turn => turn.user), ["question 0"]);
  assert.equal(first.hasEarlier, false);
  assert.deepEqual((await timeline.read(2, first.turns[0]!.id)).turns, []);
  assert.equal((await timeline.read(30)).hasEarlier, false, "a page that reaches the first turn has nothing earlier");
  await assert.rejects(timeline.read(2, "missing-turn"), /Earlier turns changed/u);
});

test("a loaded remote chat publishes its first answer immediately and batches subsequent deltas", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "biny-remote-first-text-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await ensureAgentDirs(root);
  const recorder = new SessionRecorder(root);
  recorder.record({ type: "user_message", content: "previous question" });
  await recorder.close();
  const pushes: string[] = [];
  let complete!: () => void;
  const batched = new Promise<void>(resolve => { complete = resolve; });
  const timeline = createRemoteSessionTimeline(root, recorder.sessionId, turn => {
    pushes.push(turn.assistant);
    if (turn.assistant === "one two") complete();
  });
  t.after(() => timeline.close());
  await timeline.read(20);
  const base = { sessionId: recorder.sessionId, runId: "new-run", timestamp: new Date().toISOString() };
  timeline.observe({ ...base, type: "message.user", messageId: "m", content: "new question" });
  timeline.observe({ ...base, type: "assistant.delta", content: "one" });
  assert.deepEqual(pushes, ["one"]);
  timeline.observe({ ...base, type: "assistant.delta", content: " two" });
  assert.deepEqual(pushes, ["one"]);
  await batched;
});

test("personal timeline cursor survives multiple reads across disk pages", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "biny-remote-main-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const previous = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = path.join(root, "global");
  t.after(() => { if (previous === undefined) delete process.env.BINY_AGENT_DIR; else process.env.BINY_AGENT_DIR = previous; });
  await ensureAgentDirs(root);
  const recorder = new SessionRecorder(root);
  for (let index = 0; index < 123; index++) {
    recorder.record({ type: "user_message", messageId: `u${index}`, content: `question ${index}` });
    recorder.record({ type: "assistant_message", content: `answer ${index}` });
  }
  await recorder.close();
  await writePersonalMainPointer(root, recorder.sessionId);
  const timeline = createRemoteSessionTimeline(root, recorder.sessionId, () => undefined);
  t.after(() => timeline.close());
  const messages: string[] = [];
  let cursor: string | undefined;
  for (let index = 0; index < 7; index++) {
    const page = await timeline.read(20, cursor);
    messages.unshift(...page.turns.map(turn => turn.user));
    assert.equal(page.hasEarlier, index < 6);
    cursor = page.turns[0]?.id;
  }
  assert.deepEqual(messages, Array.from({ length: 123 }, (_, index) => `question ${index}`));
});

test("find looks through what the conversation shows, newest first, and never confirms a hidden secret", () => {
  const secret = `sk-ant-${"a1B2c3D4".repeat(6)}`;
  const turns: TimelineTurn[] = [
    { ...turn("t1", "Deploy finished", "u1"), user: "please DEPLOY it" },
    { ...turn("t2", "ignored when steps exist", "u2"), user: "next", steps: [
      { kind: "assistant", id: "s1", content: `${"x".repeat(60)} the deploy log` },
      { kind: "user", id: "s2", messageId: "m2", content: "stop the deploy", delivery: "steer" }
    ] },
    { ...turn("t3", `key ${secret}`, "u3"), automated: true, user: "internal deploy prompt" }
  ];
  const found = findInTimeline(turns, "deploy");
  assert.deepEqual(found.hits.map(({ turn: id, step, role }) => [id, step, role]),
    [["u2", "s2", "user"], ["u2", "s1", "assistant"], ["u1", undefined, "assistant"], ["u1", undefined, "user"]]);
  assert.equal(found.total, 4);
  assert.match(found.hits[1]!.excerpt, /^…x+ the deploy log$/u, "long text is cut around the match");
  assert.deepEqual(findInTimeline(turns, secret.slice(4, 30)), { hits: [], total: 0 });
  assert.equal(findInTimeline(Array.from({ length: 250 }, (_, index) => turn(`h${index}`, "same")), "same").hits.length, 200);
});
