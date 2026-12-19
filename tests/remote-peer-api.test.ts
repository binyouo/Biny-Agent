import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { createRemotePeerApi, remoteRequestSchema, type RemoteHostProvider, type RemotePeerApi } from "../src/remote/api.js";
import { remoteMaxMessageBytes } from "../src/remote/crypto.js";
import { until } from "./helpers/remoteRelay.js";

/** 通道先登记设备才能发其他请求，与真实客户端连接后的第一步一致。 */
async function ready(peer: RemotePeerApi): Promise<RemotePeerApi> {
  await peer.handle({ id: crypto.randomUUID(), method: "identify", device: { id: crypto.randomUUID(), name: "Test phone" } });
  return peer;
}

function provider(calls: string[], hooks: Pick<RemoteHostProvider, "pinSession" | "deleteSession">): RemoteHostProvider {
  return {
    list: async () => [{ id: "known", name: "known", path: "/tmp/known", workspaceRoot: "/tmp/known" }],
    attach: async () => { throw new Error("not attached in this test"); },
    ...hooks
  };
}

test("pin and delete only reach the host for projects the phone can see", async () => {
  const calls: string[] = [];
  const peer = await ready(createRemotePeerApi(provider(calls, {
    pinSession: async (_projectId, sessionId, pinned) => { calls.push(`pin:${sessionId}:${String(pinned)}`); },
    deleteSession: async (_projectId, sessionId) => { calls.push(`delete:${sessionId}`); }
  }), () => undefined));
  await assert.rejects(peer.handle({ id: crypto.randomUUID(), method: "pin", projectId: "other", sessionId: "s1", pinned: true }), /Unknown project/u);
  await assert.rejects(peer.handle({ id: crypto.randomUUID(), method: "delete", projectId: "other", sessionId: "s1" }), /Unknown project/u);
  assert.deepEqual(calls, []);
  assert.deepEqual(await peer.handle({ id: crypto.randomUUID(), method: "pin", projectId: "known", sessionId: "s1", pinned: true }), { pinned: true });
  assert.deepEqual(await peer.handle({ id: crypto.randomUUID(), method: "delete", projectId: "known", sessionId: "s1" }), { deleted: true });
  assert.deepEqual(calls, ["pin:s1:true", "delete:s1"]);
  await peer.close();
});

test("hosts without session management reject pin and delete instead of pretending", async () => {
  const peer = await ready(createRemotePeerApi(provider([], {}), () => undefined));
  await assert.rejects(peer.handle({ id: crypto.randomUUID(), method: "pin", projectId: "known", sessionId: "s1", pinned: true }), /does not support pinning/u);
  await assert.rejects(peer.handle({ id: crypto.randomUUID(), method: "delete", projectId: "known", sessionId: "s1" }), /does not support deleting/u);
  await peer.close();
});

test("renaming, archiving and marking read change one field of a session the phone can see", async () => {
  const calls: unknown[] = [];
  const peer = await ready(createRemotePeerApi({ ...provider([], {}), updateSession: async (...call) => { calls.push(call); } }, () => undefined));
  const update = (fields: Record<string, unknown>) => remoteRequestSchema.safeParse({ id: crypto.randomUUID(), method: "session.update", projectId: "known", sessionId: "s1", ...fields });
  for (const fields of [{}, { title: " " }, { title: "a", archived: true }, { read: false }]) assert.equal(update(fields).success, false, JSON.stringify(fields));
  for (const fields of [{ title: " New name " }, { archived: true }, { read: true }]) await peer.handle(update(fields).data!);
  assert.deepEqual(calls, [
    ["known", "s1", { title: "New name", archived: undefined, read: undefined }],
    ["known", "s1", { title: undefined, archived: true, read: undefined }],
    ["known", "s1", { title: undefined, archived: undefined, read: true }]]);
  await assert.rejects(peer.handle(update({ projectId: "other", archived: true }).data!), /Unknown project/u);
  await peer.close();
  const plain = createRemotePeerApi(provider([], {}), () => undefined);
  const identified = await plain.handle({ id: crypto.randomUUID(), method: "identify", device: { id: crypto.randomUUID(), name: "Test phone" } }) as { features: string[] };
  assert.ok(!identified.features.includes("sessionMeta") && !identified.features.includes("revealFile"), "hosts only announce what they provide");
  await assert.rejects(plain.handle(update({ archived: true }).data!), /does not support changing/u);
  await plain.close();
});

test("screen requests need a host that supports them and an identified phone", async () => {
  const pushed: unknown[] = [];
  const unsupported = await ready(createRemotePeerApi(provider([], {}), () => undefined));
  await assert.rejects(unsupported.handle({ id: crypto.randomUUID(), method: "screen.start", target: "desktop" }), /does not support viewing its screen/u);
  await unsupported.close();

  const screen: RemoteHostProvider["screen"] = {
    agentWindow: () => ({ label: "Safari" }),
    capture: async () => ({ image: { mimeType: "image/jpeg", dataBase64: "AAAA" }, width: 10, height: 10, label: "Safari" }),
    requestControl: async () => ({ allowed: false, always: false }),
    indicator: async () => ({ stopEpoch: 0 }),
    status: async () => ({ stopEpoch: 0, localActive: false }),
    input: async () => undefined
  };
  const peer = createRemotePeerApi({ ...provider([], {}), screen }, value => { pushed.push(value); }, {
    identify: () => ({ hostName: "Mac" }),
    screenDevice: device => ({ name: device.name, controlAlwaysAllowed: () => false, rememberControl: () => undefined })
  });
  await assert.rejects(peer.handle({ id: crypto.randomUUID(), method: "screen.start", target: "agent" }), /Identify this device/u);
  await peer.handle({ id: crypto.randomUUID(), method: "identify", device: { id: crypto.randomUUID(), name: "think 的 iPhone" } });
  assert.deepEqual(await peer.handle({ id: crypto.randomUUID(), method: "screen.start", target: "agent" }), { target: "agent", label: "Safari" });
  const deadline = Date.now() + 2000;
  while (!pushed.some(value => (value as { t?: string }).t === "screen")) {
    assert.ok(Date.now() < deadline, "the first frame was not pushed");
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  await assert.rejects(peer.handle({ id: crypto.randomUUID(), method: "screen.start", target: "desktop" }), /拒绝了这次远程控制/u);
  await assert.rejects(peer.handle({ id: crypto.randomUUID(), method: "screen.input", event: { kind: "click", x: 0.5, y: 0.5 } }), /只有在远程控制整台电脑时/u);
  await peer.close();
});

test("the personal assistant is only offered by hosts that provide one", async () => {
  const unsupported = await ready(createRemotePeerApi(provider([], {}), () => undefined));
  await assert.rejects(unsupported.handle({ id: crypto.randomUUID(), method: "personal" }), /does not provide a personal assistant/u);
  await unsupported.close();
  const main = { projectId: "personal", sessionId: "main-session", title: "个人助手" };
  const peer = await ready(createRemotePeerApi({ ...provider([], {}), personal: async () => main }, () => undefined));
  assert.deepEqual(await peer.handle({ id: crypto.randomUUID(), method: "personal" }), main);
  await peer.close();
});

/** 只实现远程接口用到的 RuntimeHostClient 成员；状态由测试直接改写，再经 publish 推给订阅者。 */
function fakeRuntime() {
  const listeners = new Set<(update: unknown) => void>();
  const calls: string[] = [];
  const control = {
    calls,
    state: { kind: "idle" } as Record<string, unknown>,
    questions: [] as unknown[],
    queued: undefined as Array<{ messageId: string; content: string; attachmentCount: number }> | undefined,
    sessionReads: 0,
    admitted: new Set<string>(),
    // 排队时回合恰好结束：Host 拒绝排队，快照随之回到空闲。
    queueEndsRun: false,
    // 与 Host 一致：这一轮不再接收插话时返回 accepted: false，而不是抛错。
    rejectsSteer: false,
    rejectsPermission: undefined as string | undefined,
    publish(event?: { type: string; runId?: string }) {
      for (const listener of listeners) listener({ event: event && { ...event, sessionId: "s1", runId: event.runId ?? "r1", timestamp: "2026-11-30T00:00:00.000Z" }, snapshot: snapshot() });
    }
  };
  const snapshot = () => ({ revision: 1, info: { sessionId: "s1", modelLabel: "Model", modelAlias: "model" }, permissionMode: "default", state: control.state, queuedMessages: control.queued });
  const client = {
    subscribeAllRuntimeEvents(listener: (update: unknown) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    async listRuntimeSessions() { control.sessionReads++; return [{ sessionId: "s1", snapshot: snapshot(), primary: true, lastActiveAt: 0 }]; },
    async pendingUserInput() { return control.questions; },
    getSnapshot: () => snapshot(),
    async ensureSession(options: { sessionId?: string }) { return { sessionId: options.sessionId ?? "s1", snapshot: snapshot() }; },
    // 与 runtime authority 一致：直接受理的运行按 runId 持久记录，可在之后查到。
    async submitRunForSession(_sessionId: string, text: string, _attachments: unknown, ids: { runId: string }) { calls.push(`submit:${text}`); control.admitted.add(ids.runId); return { accepted: true, revision: 1, result: { runId: ids.runId, messageId: ids.runId } }; },
    async inspectRun(runId: string) { return control.admitted.has(runId) ? { runId, status: "completed" } : undefined; },
    async queueRunMessageForSession(_sessionId: string, text: string, delivery: string, _attachments: unknown, ids: { messageId: string }, expectedRunId?: string) {
      calls.push(`${delivery}:${text}${expectedRunId ? `@${expectedRunId}` : ""}`);
      if (control.queueEndsRun) { control.state = { kind: "idle" }; return { accepted: false, revision: 1, reason: "There is no active run to receive a queued message." }; }
      if (delivery === "steer" && control.rejectsSteer) return { accepted: false, revision: 1, reason: "The active run is no longer accepting queued messages." };
      return { accepted: true, revision: 1, result: { runId: "r1", messageId: ids.messageId, delivery } };
    },
    async mutateQueuedRunMessageForSession(_sessionId: string, action: string, payload: { messageId?: string; input?: string }) {
      if (!control.queued?.some(item => item.messageId === payload.messageId)) throw new Error("Queued message is no longer pending.");
      calls.push(`${action}:${payload.messageId}${payload.input === undefined ? "" : `:${payload.input}`}`);
    },
    async answerPermissionRequest(requestId: string, result: { approved: boolean }, sessionId: string) {
      calls.push(`permission:${sessionId}:${requestId}:${String(result.approved)}`);
      return control.rejectsPermission ? { accepted: false, revision: 1, reason: control.rejectsPermission } : { accepted: true, revision: 1, result: { requestId } };
    },
    async answerUserInput(sessionId: string, _runId: string, toolCallId: string) {
      if (!control.questions.some(item => (item as { toolCallId: string }).toolCallId === toolCallId)) throw new Error("User input request is no longer pending in this session and run.");
      calls.push(`answer:${sessionId}:${toolCallId}`);
      return {};
    },
    async close() {}
  };
  return { control, client: client as unknown as Awaited<ReturnType<RemoteHostProvider["attach"]>>["client"] };
}

const runs = (extra: Record<string, unknown> = {}) => ({ kind: "runs", activeRun: { runId: "r1" }, ...extra });

test("the running list covers projects already running on the computer and is pushed again only when it changes", { timeout: 10_000 }, async t => {
  const root = await mkdtemp(path.join(tmpdir(), "biny-remote-running-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runtime = fakeRuntime();
  const attached: string[] = [];
  const pushed: Array<{ t?: string; items?: unknown }> = [];
  const peer = await ready(createRemotePeerApi({
    list: async () => [{ id: "p1", name: "Demo", path: "/work/demo", workspaceRoot: root }, { id: "p2", name: "Idle", path: "/work/idle", workspaceRoot: root }],
    // 个人助手等不在项目列表里的运行时不经手机接入。
    resident: () => ["p1", "hidden"],
    attach: async projectId => { attached.push(projectId); return { workspaceRoot: root, client: runtime.client }; }
  }, value => { pushed.push(value as { t?: string; items?: unknown }); }));
  t.after(() => peer.close());
  const item = { projectId: "p1", projectName: "Demo", sessionId: "s1", title: "s1", runId: "r1" };

  runtime.control.state = runs();
  runtime.control.questions = [{ sessionId: "s1", runId: "r1", toolCallId: "ask-1", questions: [] }];
  assert.deepEqual(await peer.handle({ id: crypto.randomUUID(), method: "running" }), { items: [{ ...item, waitingPermission: false, waitingInput: true, permission: undefined, question: undefined }] });
  assert.deepEqual(attached, ["p1"]);
  assert.deepEqual(pushed, [], "the reply itself is the first list");

  runtime.control.questions = [];
  runtime.control.state = runs({ pendingPermission: { sessionId: "s1", runId: "r1", requestId: "q1", toolCallId: "c1", request: { title: "Write a.txt", requireFullYes: false } } });
  runtime.control.publish({ type: "permission.requested" });
  await until(() => pushed.length === 1, "a changed running list was not pushed");
  assert.deepEqual(JSON.parse(JSON.stringify(pushed[0])), { t: "running", items: [{ ...item, waitingPermission: true, waitingInput: false, permission: { requestId: "q1", title: "Write a.txt", fullYes: false } }] });

  const reads = runtime.control.sessionReads;
  runtime.control.publish({ type: "tool.started" });
  await until(() => runtime.control.sessionReads > reads, "the running list was not re-read");
  // running 请求排在进行中的读取之后，返回时那次读取的推送判断已经完成。
  await peer.handle({ id: crypto.randomUUID(), method: "running" });
  assert.equal(pushed.length, 1, "an unchanged list is not pushed again");

  runtime.control.state = { kind: "idle" };
  runtime.control.publish({ type: "run.completed" });
  await until(() => pushed.length === 2, "the finished run was not pushed");
  assert.deepEqual(pushed[1], { t: "running", items: [] });
  const runId = "notice-" + "a".repeat(40);
  runtime.control.publish({ type: "run.completed", runId });
  assert.deepEqual(pushed[2], { t: "personal.notice", projectId: "p1", sessionId: "s1", runId });
});

test("a run in the personal assistant workspace is listed as running although that workspace is hidden from the project list", { timeout: 10_000 }, async t => {
  const root = await mkdtemp(path.join(tmpdir(), "biny-remote-running-personal-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runtime = fakeRuntime();
  const attached: string[] = [];
  const peer = await ready(createRemotePeerApi({
    list: async () => [],
    listHidden: async () => [{ id: "personal", name: "个人助手", path: "/data/personal", workspaceRoot: root }],
    resident: () => ["personal", "other"],
    attach: async projectId => { attached.push(projectId); return { workspaceRoot: root, client: runtime.client }; }
  }, () => undefined));
  t.after(() => peer.close());
  runtime.control.state = runs({ pendingPermission: { sessionId: "s1", runId: "r1", requestId: "q1", toolCallId: "c1", request: { title: "Write a.txt", requireFullYes: false } } });
  assert.deepEqual(await peer.handle({ id: crypto.randomUUID(), method: "running" }), { items: [
    { projectId: "personal", projectName: "个人助手", sessionId: "s1", title: "s1", runId: "r1", waitingPermission: true, waitingInput: false, permission: { requestId: "q1", title: "Write a.txt", fullYes: false }, question: undefined }
  ] });
  assert.deepEqual(attached, ["personal"]);
  // 仍不出现在项目列表里。
  assert.deepEqual(await peer.handle({ id: crypto.randomUUID(), method: "projects" }), { items: [] });
});

test("messages sent while a run is active are queued behind it and the queue is part of the session view", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "biny-remote-queue-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runtime = fakeRuntime();
  const peer = await ready(createRemotePeerApi({
    list: async () => [{ id: "p1", name: "Demo", path: "/work/demo", workspaceRoot: root }],
    attach: async () => ({ workspaceRoot: root, client: runtime.client })
  }, () => undefined));
  t.after(() => peer.close());

  runtime.control.state = runs();
  runtime.control.queued = [{ messageId: "m0", content: "after this", attachmentCount: 0 }];
  const opened = await peer.handle({ id: crypto.randomUUID(), method: "open", projectId: "p1", sessionId: "s1" }) as { queued?: unknown };
  assert.deepEqual(opened.queued, [{ messageId: "m0", content: "after this" }]);

  await peer.handle({ id: crypto.randomUUID(), method: "send", sessionId: "s1", text: "while running" });
  runtime.control.queueEndsRun = true;
  await peer.handle({ id: crypto.randomUUID(), method: "send", sessionId: "s1", text: "as it ends" });
  runtime.control.queueEndsRun = false;
  await peer.handle({ id: crypto.randomUUID(), method: "send", sessionId: "s1", text: "when idle" });
  assert.deepEqual(runtime.control.calls, ["queue:while running", "queue:as it ends", "submit:as it ends", "submit:when idle"]);
});

test("a send repeated with the same id after a reconnect is answered from the first delivery instead of running or queueing again", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "biny-remote-resend-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runtime = fakeRuntime();
  const host: RemoteHostProvider = { list: async () => [{ id: "p1", name: "Demo", path: "/work/demo", workspaceRoot: root }], attach: async () => ({ workspaceRoot: root, client: runtime.client }) };
  const channel = async () => {
    const peer = await ready(createRemotePeerApi(host, () => undefined));
    t.after(() => peer.close());
    await peer.handle({ id: crypto.randomUUID(), method: "open", projectId: "p1", sessionId: "s1" });
    return peer;
  };
  const direct = crypto.randomUUID();
  const queued = crypto.randomUUID();
  const first = await channel();
  await first.handle({ id: direct, method: "send", sessionId: "s1", text: "idle message" });
  runtime.control.state = runs();
  await first.handle({ id: queued, method: "send", sessionId: "s1", text: "queued message" });
  // 结果没送回手机，手机在新通道上用原 ID 重发两条。
  const second = await channel();
  assert.deepEqual(await second.handle({ id: direct, method: "send", sessionId: "s1", text: "idle message" }), { runId: direct, messageId: direct, duplicate: true });
  assert.deepEqual(await second.handle({ id: queued, method: "send", sessionId: "s1", text: "queued message" }), { runId: queued, messageId: queued, duplicate: true });
  await second.handle({ id: crypto.randomUUID(), method: "send", sessionId: "s1", text: "new message" });
  assert.deepEqual(runtime.control.calls, ["submit:idle message", "queue:queued message", "queue:new message"]);
});

test("a session view with a huge pending diff still fits one encrypted message", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "biny-remote-view-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runtime = fakeRuntime();
  const peer = await ready(createRemotePeerApi({
    list: async () => [{ id: "p1", name: "Demo", path: "/work/demo", workspaceRoot: root }],
    attach: async () => ({ workspaceRoot: root, client: runtime.client })
  }, () => undefined));
  t.after(() => peer.close());
  const diff = `+${"改".repeat(500_000)}`;
  runtime.control.state = runs({ pendingPermission: { sessionId: "s1", runId: "r1", requestId: "q1", toolCallId: "c1",
    request: { toolCallId: "c1", tool: "write_file", title: "Write a.txt", details: "a.txt", requireFullYes: false, diff, actionType: "write", riskLevel: "medium" } } });
  const opened = await peer.handle({ id: crypto.randomUUID(), method: "open", projectId: "p1", sessionId: "s1" }) as
    { state: { pendingPermission?: { requestId: string; request: { diff?: string } } } };
  // 回复外层还有 t/id 包装，视图本身须明显低于单条消息上限。
  assert.ok(Buffer.byteLength(JSON.stringify(opened)) < remoteMaxMessageBytes);
  assert.equal(opened.state.pendingPermission?.requestId, "q1", "the permission request stays answerable");
  assert.match(opened.state.pendingPermission?.request.diff ?? "", /已截断/u);
});

async function openSession(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), "biny-remote-steer-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const runtime = fakeRuntime();
  const peer = await ready(createRemotePeerApi({
    list: async () => [{ id: "p1", name: "Demo", path: "/work/demo", workspaceRoot: root }],
    attach: async () => ({ workspaceRoot: root, client: runtime.client })
  }, () => undefined));
  t.after(() => peer.close());
  await peer.handle({ id: crypto.randomUUID(), method: "open", projectId: "p1", sessionId: "s1" });
  return { peer, control: runtime.control };
}

test("steering joins the named run and falls back to the queue or a new run instead of losing the message", async t => {
  const { peer, control } = await openSession(t);
  const steer = (text: string) => peer.handle(remoteRequestSchema.parse({ id: crypto.randomUUID(), method: "send", sessionId: "s1", text, delivery: "steer", runId: "r1" })) as Promise<{ delivery?: string; duplicate?: true }>;
  control.state = runs();
  assert.equal((await steer("join")).delivery, "steer");
  control.rejectsSteer = true;
  assert.equal((await steer("too late")).delivery, "queue");
  control.queueEndsRun = true;
  assert.equal((await steer("as it ends")).delivery, "run");
  assert.equal((await steer("already idle")).delivery, "run");
  assert.deepEqual(control.calls, ["steer:join@r1", "steer:too late@r1", "queue:too late", "steer:as it ends@r1", "submit:as it ends", "submit:already idle"]);

  // 同一 ID 重发插话不会再插一次。
  control.calls.length = 0;
  control.state = runs();
  control.rejectsSteer = false;
  control.queueEndsRun = false;
  const request = { id: crypto.randomUUID(), method: "send" as const, sessionId: "s1", text: "once", delivery: "steer" as const, runId: "r1" };
  await peer.handle(request);
  assert.equal((await peer.handle(request) as { duplicate?: true }).duplicate, true);
  assert.deepEqual(control.calls, ["steer:once@r1"]);
  assert.equal(remoteRequestSchema.safeParse({ id: crypto.randomUUID(), method: "send", sessionId: "s1", text: "x", delivery: "steer" }).success, false, "steering must name its run");
});

test("queued messages can be edited, removed or sent now, and one that already started says so", async t => {
  const { peer, control } = await openSession(t);
  control.state = runs();
  control.queued = [{ messageId: "m1", content: "later", attachmentCount: 0 }];
  const update = (action: string, messageId = "m1", text?: string) => peer.handle(remoteRequestSchema.parse({ id: crypto.randomUUID(), method: "queue.update", sessionId: "s1", messageId, action, text }));
  await update("edit", "m1", "changed");
  await update("send");
  // 停下后留在队列里的消息没有可以插进去的那一轮。
  control.state = { kind: "idle" };
  await update("send");
  await update("remove");
  assert.deepEqual(control.calls, ["update:m1:changed", "steer:m1", "send-all:m1", "remove:m1"]);
  await assert.rejects(update("remove", "gone"), /已经开始处理/u);
});

test("approvals, answers and replies reach a session that is not open without changing the selection", async t => {
  const { peer, control } = await openSession(t);
  const other = { projectId: "p1", sessionId: "s2" };
  const send = (value: Record<string, unknown>) => peer.handle(remoteRequestSchema.parse({ id: crypto.randomUUID(), ...value }));
  await send({ method: "permission", ...other, requestId: "q1", approved: true, action: "allow_once" });
  control.questions = [{ toolCallId: "ask-1" }];
  const answer = { method: "answer", ...other, runId: "r1", toolCallId: "ask-1", response: { status: "answered", answers: [{ id: "q", selected: [], text: "好" }] } };
  await send(answer);
  await send({ method: "send", ...other, text: "thanks" });
  assert.deepEqual(control.calls, ["permission:s2:q1:true", "answer:s2:ask-1", "submit:thanks"]);
  await assert.rejects(send({ method: "send", sessionId: "s2", text: "no project" }), /Session selection changed/u);
  await send({ method: "send", sessionId: "s1", text: "still selected" });

  control.questions = [];
  await assert.rejects(send(answer), /已经处理过了/u);
  control.rejectsPermission = "Permission request is no longer pending.";
  await assert.rejects(send({ method: "permission", sessionId: "s1", requestId: "q1", approved: true }), /已经处理过了/u);
  control.rejectsPermission = "This operation requires the full word yes before it can be approved.";
  await assert.rejects(send({ method: "permission", ...other, requestId: "q1", approved: true, action: "allow_once" }), /full word yes/u);
});

test("workspace capability is bound to the selected project and conversation and is revoked when either changes", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "biny-remote-workspace-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const log: string[] = [];
  const peer = createRemotePeerApi({
    list: async () => ["p1", "p2"].map(id => ({ id, name: id, path: root, workspaceRoot: root })),
    attach: async () => ({ workspaceRoot: root, client: fakeRuntime().client }),
    workspace: (project, sessionId) => {
      log.push("open " + project.id + " " + sessionId);
      return {
        browser: async () => ({ tabs: [] }),
        terminal: async () => ({ items: [] }),
        close: () => log.push("close")
      };
    }
  }, () => undefined);
  t.after(() => peer.close());
  const call = async (body: Record<string, unknown>) => await peer.handle(remoteRequestSchema.parse({ id: crypto.randomUUID(), ...body }));
  const terminal = { method: "terminal", projectId: "p1", sessionId: "s1", command: { type: "list" } };
  await assert.rejects(call(terminal), /Identify/);
  const info = await call({ method: "identify", device: { id: crypto.randomUUID(), name: "Phone" } }) as { features: string[] };
  assert.ok(info.features.includes("browser") && info.features.includes("terminal"));
  await assert.rejects(call(terminal), /Session selection/);
  await call({ method: "open", projectId: "p1", sessionId: "s1" });
  await assert.rejects(call({ ...terminal, projectId: "p2" }), /当前项目/);
  await assert.rejects(call({ ...terminal, sessionId: "s2" }), /Session selection/);
  assert.deepEqual(log, []);
  await Promise.all([call(terminal), call({ ...terminal, method: "browser", command: { type: "view" } })]);
  await call({ method: "open", projectId: "p2", sessionId: "s1" });
  await assert.rejects(call(terminal), /当前项目/);
  await call({ ...terminal, projectId: "p2" });
  await call({ method: "open", projectId: "p2", sessionId: "s2" });
  assert.deepEqual(log, ["open p1 s1", "close", "open p2 s1", "close"]);
});
