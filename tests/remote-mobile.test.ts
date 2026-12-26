import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { gunzipSync } from "node:zlib";
import { createRemotePeerApi, type RemoteHostProvider, type RemotePeerSession } from "../src/remote/api.js";
import { openRemoteChannel } from "../src/remote/channel.js";
import { generateConnectCode, initiateRemoteHandshake, type RemoteCipher, type RemoteFrame } from "../src/remote/crypto.js";
import { rowDeltas, stableRequestId, turnRows, type MobileRow } from "../src/remote/mobile/rows.js";
import { createMobileInputTranslator, encodeMobileFrame, mobileKey, mobileQuality } from "../src/remote/mobile/screen.js";
import type { RemoteTimelineTurn } from "../src/remote/timeline.js";
import { attachmentFilePath, attachmentRoot } from "../src/attachments/store.js";
import { updateSessionCatalogMetadata } from "../src/session/catalog.js";
import { SessionRecorder } from "../src/session/recorder.js";
import { ensureAgentDirs } from "../src/session/store.js";
import { until } from "./helpers/remoteRelay.js";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const deviceId = "6f1b7a4e-3f43-4a52-9d2e-0b6b2c1d0a11";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

function turn(patch: Partial<RemoteTimelineTurn>): RemoteTimelineTurn {
  return { id: "t1", user: "hi", userMessageId: "u1", assistant: "", reasoning: "", skills: [], status: "completed", tools: [], steps: [], startedAt: "2026-12-24T00:00:00.000Z", ...patch };
}

test("a turn becomes a user row and reply rows whose ids stay the same while streaming and after it is saved", () => {
  const live = turnRows("s1", turn({ id: "run-1", status: "running", steps: [{ kind: "assistant", id: "a", content: "Hel" }] }));
  const saved = turnRows("s1", turn({ id: "history-0", assistantMessageId: "m9", assistant: "Hello", steps: [{ kind: "assistant", id: "a", content: "Hello", completed: true }] }));
  assert.deepEqual(live.map(item => item.row.id), ["u1", "a:u1"]);
  assert.deepEqual(saved.map(item => item.row.id), ["u1", "a:u1"]);
  assert.equal(saved[1]!.messageId, "m9", "reactions still reach the real message");
  assert.deepEqual(rowDeltas(live[1]!.row, saved[1]!.row), [{ type: "text_append", partIndex: 0, text: "lo" }, { type: "text_done", partIndex: 0 }]);
});

test("a steering message splits the reply at the point it was added, and internal prompts are not shown as the user's", () => {
  const rows = turnRows("s1", turn({ steps: [
    { kind: "assistant", id: "a", content: "first", completed: true },
    { kind: "user", id: "u", messageId: "steer-1", content: "also this", delivery: "steer" },
    { kind: "assistant", id: "b", content: "second", completed: true }
  ] }));
  assert.deepEqual(rows.map(item => [item.row.id, item.row.message.role]), [["u1", "user"], ["a:u1", "assistant"], ["steer-1", "user"], ["a:u1:1", "assistant"]]);
  const times = rows.map(item => Date.parse(item.row.createdAt));
  assert.deepEqual(times, [...times].sort((left, right) => left - right));
  assert.deepEqual(turnRows("s1", turn({ automated: true, user: "internal prompt", steps: [{ kind: "assistant", id: "a", content: "done" }] })).map(item => item.row.message.role), ["assistant"]);
});

test("tools carry the phone's states, shell output and answered questions", () => {
  const tool = (patch: object) => ({ kind: "tool" as const, id: "c", tool: { id: "c", tool: "Bash", args: { command: "ls" }, status: "success" as const, updates: [], ...patch } });
  const part = (patch: object) => turnRows("s1", turn({ steps: [tool(patch)] }))[1]!.row.message.parts[0]!;
  assert.deepEqual(part({ command: { command: "ls", stdout: "a\n", stderr: "", exitCode: 0 } }).output, { stdout: "a\n", stderr: "", exitCode: 0 });
  assert.equal(part({ status: "running" }).state, "input-available");
  assert.equal(part({ status: "denied" }).state, "output-denied");
  assert.equal(part({ status: "failed", error: "no such file" }).errorText, "no such file");
  const questions = [{ id: "q1", question: "Which?" }];
  assert.deepEqual(part({ tool: "AskUserQuestion", result: { questions, response: { status: "answered", answers: [{ id: "q1", selected: ["A"], text: "and B" }] } } }).output, { answers: { "Which?": "A, and B" } });
  assert.deepEqual(part({ tool: "AskUserQuestion", result: { questions, response: { status: "skipped" } } }).output, { skipped: true });
});

test("rows that changed in place are resent whole instead of as growth", () => {
  const row = (parts: MobileRow["message"]["parts"]): MobileRow => ({ id: "r", threadId: "s1", createdAt: "", message: { id: "r", role: "assistant", parts }, metadata: {} });
  assert.equal(rowDeltas(row([{ type: "text", text: "abc" }]), row([{ type: "text", text: "xbc" }])), undefined);
  assert.equal(rowDeltas(row([{ type: "text", text: "a" }, { type: "text", text: "b" }]), row([{ type: "text", text: "a" }])), undefined);
  assert.deepEqual(rowDeltas(row([{ type: "tool-Bash", toolCallId: "c", state: "input-available", input: {} }]),
    row([{ type: "tool-Bash", toolCallId: "c", state: "output-available", input: {}, output: "x" }, { type: "text", text: "done" }])),
  [{ type: "tool_output_set", partIndex: 0, toolCallId: "c", state: "output-available", output: "x" }, { type: "part_add", partIndex: 1, part: { type: "text", text: "done" } }]);
});

test("the same optimistic message always maps to the same request id", () => {
  const id = stableRequestId(deviceId, "s1", "optimistic-1");
  assert.match(id, uuid);
  assert.equal(stableRequestId(deviceId, "s1", "optimistic-1"), id);
  assert.notEqual(stableRequestId(deviceId, "s2", "optimistic-1"), id);
});

test("phone gestures and keys become the host's screen input", () => {
  let now = 0;
  const translate = createMobileInputTranslator(() => now);
  const click = { type: "pointer", action: "click", x: 0.5, y: 0.5 };
  assert.deepEqual(translate(click), { kind: "click", x: 0.5, y: 0.5, clicks: 1 });
  now = 200;
  assert.deepEqual(translate(click), { kind: "click", x: 0.5, y: 0.5, clicks: 2 });
  now = 2000;
  assert.deepEqual(translate(click), { kind: "click", x: 0.5, y: 0.5, clicks: 1 });
  assert.deepEqual(translate({ type: "pointer", action: "right", x: 0, y: 1 }), { kind: "click", x: 0, y: 1, button: "right" });
  assert.deepEqual(translate({ type: "scroll", x: 0.1, y: 0.1, dx: 0, dy: -9000 }), { kind: "scroll", x: 0.1, y: 0.1, dx: 0, dy: -2000 });
  assert.deepEqual(translate({ type: "clipboard", text: "x", paste: true }), { kind: "paste", text: "x" });
  assert.equal(translate({ type: "key", key: "Enter", phase: "up" }), undefined);
  assert.equal(translate({ type: "pointer", action: "click", x: 2, y: 0 }), undefined);
  assert.equal(translate({ type: "launch_missiles" }), undefined);
  assert.deepEqual(["Enter", "cmd+c", "Shift+Tab", "ctrl+Escape", "hyper+x", ""].map(mobileKey), ["return", "cmd+c", "shift+tab", "ctrl+escape", undefined, undefined]);
  assert.deepEqual([{ fps: 24, maxShort: 720 }, { fps: 30, maxShort: 1080 }, { fps: 60, maxShort: 1080 }, { fps: 60, maxShort: 0 }].map(mobileQuality), ["smooth", "hd", "smooth", "original"]);
  assert.equal(encodeMobileFrame(258, 1000, 500, Buffer.from([9])).toString("hex"), "0100000102" + "03e8" + "01f4" + "09");
});

function runtime(sessionId: string) {
  const listeners = new Set<(update: unknown) => void>();
  const control = { calls: [] as string[], state: { kind: "idle" } as Record<string, unknown>, questions: [] as unknown[], answers: [] as unknown[], models: [] as string[], reactions: [] as unknown[],
    publish(event?: Record<string, unknown>) {
      for (const listener of listeners) listener({ event: event && { sessionId, runId: "r1", timestamp: "2026-12-24T00:00:00.000Z", ...event }, snapshot: snapshot() });
    } };
  const info = { sessionId, provider: "openai", modelLabel: "Model", modelAlias: "main", thinking: "high" };
  const snapshot = () => ({ revision: 1, info, permissionMode: "default", state: control.state });
  const client = {
    subscribeAllRuntimeEvents(listener: (update: unknown) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    async listRuntimeSessions() { return [{ sessionId, snapshot: snapshot(), primary: true, lastActiveAt: 1 }]; },
    async pendingUserInput() { return control.questions; },
    getSnapshot: () => snapshot(),
    async ensureSession(options: { sessionId?: string }) { return { sessionId: options.sessionId ?? "fresh", snapshot: snapshot() }; },
    async listModels() { return ["main", "other"].map(alias => ({ alias, displayName: alias, provider: "openai", efforts: ["low", "high"], available: true })); },
    async switchModel(alias: string) { control.models.push(alias); info.modelAlias = alias; return info; },
    async inspectRun() { return undefined; },
    async submitRunForSession(_session: string, text: string, attachments: Array<{ mimeType: string }>, ids: { messageId: string; retryOfMessageId?: string; replaceUserMessageId?: string }) {
      control.calls.push(`submit:${text}:${attachments.map(item => item.mimeType).join()}:${ids.retryOfMessageId ?? ""}:${ids.replaceUserMessageId ?? ""}`);
      return { accepted: true, result: { runId: ids.messageId, messageId: ids.messageId } };
    },
    async queueRunMessageForSession(_session: string, text: string, delivery: string) { control.calls.push(`${delivery}:${text}`); return { accepted: true }; },
    async cancelRunRequest(runId: string) { control.calls.push(`cancel:${runId}`); return { accepted: true }; },
    async answerPermissionRequest(requestId: string, result: unknown) { control.answers.push({ requestId, result }); return { accepted: true }; },
    async answerUserInput(_session: string, _run: string, _call: string, response: unknown) { control.answers.push(response); return {}; },
    async messageReact(_session: string, messageId: string, emoji: string) { control.reactions.push([messageId, emoji]); return { accepted: true, result: [{ emoji, by: "user" }] }; },
    async close() { control.calls.push("close"); }
  };
  return { control, client: client as unknown as Awaited<ReturnType<RemoteHostProvider["attach"]>>["client"] };
}

interface Reply { status: number; headers: Record<string, string>; body: Buffer; json(): any }

/** 按手机应用的方式收发隧道帧。 */
function phone(receive: (frame: RemoteFrame) => void, headers: Record<string, string> = { "x-biny-device": deviceId, "x-biny-device-name": encodeURIComponent("biny 的 iPhone") }) {
  let next = 0;
  const calls = new Map<string, { status?: number; headers: Record<string, string>; chunks: Buffer[]; resolve(reply: Reply): void }>();
  const sockets = new Map<string, { open: boolean; error?: string; messages: any[]; binary: Buffer[] }>();
  return {
    onFrame(value: unknown) {
      const frame = value as RemoteFrame & { id: string };
      const call = calls.get(frame.id);
      const socket = sockets.get(frame.id);
      if (frame.t === "hres") { call!.status = frame.status as number; call!.headers = frame.headers as Record<string, string>; }
      else if (frame.t === "hchunk") { const b = Buffer.from(frame.b as Uint8Array); call!.chunks.push(b); receive({ t: "hrack", n: b.length }); }
      else if (frame.t === "hend") {
        const raw = Buffer.concat(call!.chunks);
        const body = call!.headers["content-encoding"] === "gzip" ? gunzipSync(raw) : raw;
        call!.resolve({ status: call!.status!, headers: call!.headers, body, json: () => JSON.parse(body.toString()) });
      } else if (frame.t === "wopened") socket!.open = true;
      else if (frame.t === "werr") socket!.error = frame.message as string;
      else if (frame.t === "wmsg") { if (typeof frame.s === "string") socket!.messages.push(JSON.parse(frame.s)); else socket!.binary.push(Buffer.from(frame.b as Uint8Array)); }
    },
    request(method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<Reply> {
      const id = `h${++next}`;
      return new Promise(resolve => {
        calls.set(id, { headers: {}, chunks: [], resolve });
        const bytes = body === undefined ? undefined : body instanceof Uint8Array ? body : Buffer.from(JSON.stringify(body));
        receive({ t: "hreq", id, method, path, headers: { ...headers, ...extra }, ...(bytes ? { b: new Uint8Array(bytes) } : {}) });
      });
    },
    socket(path: string) {
      const id = `w${++next}`;
      const state = { open: false, messages: [] as any[], binary: [] as Buffer[], error: undefined as string | undefined };
      sockets.set(id, state);
      receive({ t: "wopen", id, path });
      return Object.assign(state, { send: (value: unknown) => receive({ t: "wmsg", id, s: JSON.stringify(value) }), close: () => receive({ t: "wclose", id, code: 1000, reason: "" }) });
    }
  };
}

async function fixture(t: TestContext, patch: Partial<RemoteHostProvider> = {}, session: Partial<RemotePeerSession> = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "biny-remote-mobile-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await ensureAgentDirs(root);
  const recorder = new SessionRecorder(root);
  for (let index = 0; index < 5; index++) {
    recorder.record({ type: "user_message", messageId: `u${index}`, content: `question ${index}` });
    recorder.record({ type: "assistant_message", content: `answer ${index}` });
  }
  await recorder.close();
  const sessionId = recorder.sessionId;
  const host = runtime(sessionId);
  const identified: unknown[] = [];
  const provider: RemoteHostProvider = {
    list: async () => [{ id: "p1", name: "Demo", path: "/work/demo", workspaceRoot: root }],
    attach: async () => ({ workspaceRoot: root, client: host.client }),
    resident: () => ["p1"], ...patch
  };
  const peer = createRemotePeerApi(provider, () => undefined, { identify: device => { identified.push(device); return { hostName: "Mac" }; }, ...session });
  let closed = false;
  const mobile = peer.mobile!(frame => client.onFrame(frame), () => { closed = true; });
  const client: ReturnType<typeof phone> = phone(frame => mobile.receive(frame));
  t.after(() => peer.close());
  return { client, control: host.control, sessionId, identified, peer, root, isClosed: () => closed };
}

test("the phone identifies itself once and starts up from the host's projects, chats and models", async t => {
  const { client, sessionId, identified } = await fixture(t);
  const health = await client.request("GET", "/api/health");
  assert.deepEqual(health.json(), { status: "ok", name: "Mac", display: false });
  assert.deepEqual(identified, [{ id: deviceId, name: "biny 的 iPhone", app: "Biny iOS" }]);
  assert.deepEqual((await client.request("GET", "/api/workspaces?includeWorktrees=true")).json(), [{ id: "p1", name: "Demo", path: "/work/demo" }]);
  const list = await client.request("GET", "/api/threads?fields=list&delta=1");
  assert.deepEqual(list.json().map((row: any) => [row.id, row.title, row.workspaceId, row.model]), [[sessionId, "question 0", "p1", "openai:main"]]);
  const again = await client.request("GET", "/api/threads?fields=list&delta=1", undefined, { "if-none-match": list.headers.etag! });
  assert.equal(again.status, 304);
  assert.equal(again.body.length, 0);
  assert.deepEqual((await client.request("GET", "/api/models")).json().data.map((model: any) => `${model.providerId}:${model.id}`), ["openai:main", "openai:other"]);
  const settings = (await client.request("GET", "/api/settings")).json();
  assert.equal(settings.chat.defaultModel, "openai:main");
  assert.equal(settings.general.herdrEnabled, false);
  assert.equal(identified.length, 1);
});

test("unknown routes, arbitrary files and permission changes are refused", async t => {
  const { client, sessionId } = await fixture(t);
  for (const [method, target] of [["GET", "/api/files-abs-binary?path=/etc/passwd"], ["GET", "/api/herdr/snapshot"], ["PUT", "/api/settings"], ["GET", "/api/personal"],
    ["GET", `/api/biny/attachment?thread=${sessionId}&path=../../../etc/passwd`], ["GET", "/api/threads/missing"]] as const) {
    assert.equal((await client.request(method, target, method === "PUT" ? { general: {} } : undefined)).status, 404, target);
  }
});

test("a device the host rejects gets no data and no sockets", async t => {
  const { client } = await fixture(t, {}, { identify: () => { throw new Error("removed"); } });
  const reply = await client.request("GET", "/api/threads");
  assert.equal(reply.status, 403);
  assert.deepEqual(reply.json(), { error: "device_revoked" });
  assert.equal((await client.request("GET", "/api/health")).status, 403);
  const socket = client.socket("/ws/threads");
  await until(() => socket.error !== undefined, "the socket was not refused");
});

test("chats page back to their first message", async t => {
  const { client, sessionId } = await fixture(t);
  const last = (await client.request("GET", `/api/threads/${sessionId}?tail=4`)).json();
  assert.deepEqual(last.messages.map((row: any) => row.message.parts[0].text), ["question 3", "answer 3", "question 4", "answer 4"]);
  assert.ok(last.messagesOffset > 0);
  const older = (await client.request("GET", `/api/threads/${sessionId}?before=${last.messages[0].id}&limit=200`)).json();
  assert.equal(older.messages.length, 6);
  assert.equal(older.messagesOffset, 0);
  assert.equal((await client.request("GET", `/api/threads/${sessionId}?before=gone&limit=20`)).status, 409);
});

test("sending streams the reply as deltas and links it to the phone's own bubble", async t => {
  const { client, control, sessionId } = await fixture(t);
  await client.request("GET", "/api/health");
  const socket = client.socket("/ws/threads");
  await until(() => socket.messages.length > 0, "no snapshot");
  assert.deepEqual(socket.messages[0].data, { ids: [], subagents: [] });
  await client.request("GET", `/api/threads/${sessionId}?tail=20`);
  const upload = await client.request("POST", "/api/attachments/image", png, { "content-type": "image/png" });
  const { url } = upload.json();
  assert.match(url, /^\/api\/gallery\/cache\/[a-f0-9]{64}\.png$/u);
  assert.deepEqual((await client.request("GET", url)).body, png);
  socket.send({ type: "generate_response", data: { threadId: sessionId, model: "openai:main", userMessage: { role: "user", parts: [{ type: "file", mediaType: "image/png", url, filename: "a.png" }, { type: "text", text: "look" }] },
    userMessageMetadata: { optimisticId: "optimistic-7" } } });
  await until(() => control.calls.length > 0, "nothing was submitted");
  assert.deepEqual(control.calls, ["submit:look:image/png::"]);
  assert.deepEqual(control.models, [], "the model it already has is not switched");
  const messageId = stableRequestId(deviceId, sessionId, "optimistic-7");
  control.state = { kind: "runs", activeRun: { runId: "r1" } };
  control.publish({ type: "message.user", messageId, content: "look" });
  control.publish({ type: "assistant.delta", content: "one" });
  control.publish({ type: "assistant.delta", content: " two" });
  const of = (type: string) => socket.messages.filter(item => item.type === type).map(item => item.data);
  await until(() => of("message_delta").length > 0, "no deltas");
  const own = of("message_added").find(row => row.id === messageId);
  assert.equal(own.metadata.optimisticId, "optimistic-7");
  const reply = of("message_added").find(row => row.id === `a:${messageId}`);
  assert.equal(reply.message.parts[0].text, "one");
  const deltas = of("message_delta").flatMap(data => data.deltas);
  assert.deepEqual([deltas[0].type, deltas[0].text, deltas[0].seq], ["text_append", " two", reply.metadata.streamSeq + 1]);
  assert.equal(deltas[0].streamEpoch, reply.metadata.streamEpoch);
  assert.deepEqual(of("thread_generating").map(data => data.isGenerating), [true]);
  socket.send({ type: "steer_generation", data: { threadId: sessionId, userMessage: { role: "user", parts: [{ type: "text", text: "also" }] }, userMessageMetadata: { optimisticId: "optimistic-8" } } });
  socket.send({ type: "stop_generation", data: { threadId: sessionId } });
  await until(() => control.calls.includes("steer:also") && control.calls.includes("cancel:r1"), "steer or stop did not arrive");
});

test("a file is stored through its own request, and the message only names it", async t => {
  const { client, control, sessionId, root } = await fixture(t);
  await client.request("GET", "/api/health");
  const socket = client.socket("/ws/threads");
  await until(() => socket.open, "not open");
  const bytes = Buffer.alloc(3 * 1024 * 1024, 5);
  const upload = (body: Buffer, type: string) => client.request("POST", `/api/threads/${sessionId}/attachments`, body, { "content-type": type, "x-biny-filename": encodeURIComponent("报告.pdf") });
  const saved = await upload(bytes, "application/pdf");
  assert.equal(saved.status, 201);
  const { url } = saved.json();
  const file = new URL(url, "http://x").searchParams.get("path")!;
  assert.ok((await readFile(attachmentFilePath(attachmentRoot(root), file)!)).equals(bytes));
  assert.equal((await upload(Buffer.alloc(0), "application/pdf")).status, 413);
  const send = (fileUrl: string, mediaType: string) => socket.send({ type: "generate_response", data: { threadId: sessionId, userMessage: { role: "user", parts: [{ type: "file", mediaType, url: fileUrl, filename: "报告.pdf" }, { type: "text", text: "read" }] } } });
  send(url, "application/pdf");
  await until(() => control.calls.length > 0, "nothing was submitted");
  assert.deepEqual(control.calls, ["submit:read:application/pdf::"]);
  const errors = () => socket.messages.filter(item => item.type === "generation_error").length;
  // 内容不是图片却声称是图片、别的会话的地址、越界路径都不能发送。
  for (const [index, [target, type]] of [[url, "image/png"], [url.replace(sessionId, "other"), "application/pdf"], [`/api/biny/attachment?thread=${sessionId}&path=../../etc/passwd`, "application/pdf"]].entries()) {
    send(target!, type!);
    await until(() => errors() === index + 1, `sent ${target}`);
  }
  assert.equal(control.calls.length, 1);
});

test("editing and regenerating target the original message; a missing one is reported, not sent as new", async t => {
  const { client, control, sessionId } = await fixture(t);
  await client.request("GET", "/api/health");
  const socket = client.socket("/ws/threads");
  await until(() => socket.open, "not open");
  await client.request("GET", `/api/threads/${sessionId}?tail=20`);
  socket.send({ type: "generate_response", data: { threadId: sessionId, userMessage: { role: "user", parts: [{ type: "text", text: "better" }] }, replaceMessageId: "u4" } });
  await until(() => control.calls.length === 1, "edit");
  socket.send({ type: "generate_response", data: { threadId: sessionId, userMessage: null, retryOfMessageId: "a:u4" } });
  await until(() => control.calls.length === 2, "retry");
  assert.deepEqual(control.calls, ["submit:better::u4:u4", "submit:question 4::u4:"]);
  socket.send({ type: "generate_response", data: { threadId: sessionId, userMessage: null, retryOfMessageId: "a:gone" } });
  await until(() => socket.messages.some(item => item.type === "generation_error"), "no error");
  assert.equal(control.calls.length, 2);
});

test("choosing another model switches it before the message is sent", async t => {
  const { client, control, sessionId } = await fixture(t);
  await client.request("GET", "/api/health");
  const socket = client.socket("/ws/threads");
  await until(() => socket.open, "not open");
  await client.request("GET", `/api/threads/${sessionId}?tail=20`);
  socket.send({ type: "generate_response", data: { threadId: sessionId, model: "openai:other", userMessage: { role: "user", parts: [{ type: "text", text: "go" }] } } });
  await until(() => control.calls.length === 1, "not sent");
  assert.deepEqual(control.models, ["other"]);
});

test("high-risk approvals need the typed yes, and are answered once", async t => {
  const { client, control, sessionId } = await fixture(t);
  await client.request("GET", "/api/health");
  const socket = client.socket("/ws/handoff/tool-approvals");
  await until(() => socket.open, "not open");
  await client.request("GET", "/api/threads");
  const request = { toolCallId: "c1", tool: "Bash", title: "Run a command", details: "rm", requireFullYes: true, canRemember: false, actionType: "command", riskLevel: "critical", command: "rm -rf build" };
  control.state = { kind: "runs", activeRun: { runId: "r1" }, pendingPermission: { sessionId, runId: "r1", requestId: "q1", toolCallId: "c1", request } };
  control.publish({ type: "permission.requested" });
  await until(() => socket.messages.length === 1, "not shown");
  assert.equal(socket.messages[0].request.type, "danger");
  assert.equal(socket.messages[0].request.metadata.requireFullYes, true);
  const answer = (response: object) => client.request("POST", "/api/handoff/tool-approvals", { requestId: "q1", response });
  assert.equal((await answer({ action: "allow_once" })).status, 400);
  assert.equal((await answer({ action: "allow_always", confirmation: "yes" })).status, 400);
  assert.deepEqual(control.answers, []);
  assert.equal((await answer({ action: "allow_once", confirmation: "yes" })).status, 200);
  assert.deepEqual(control.answers, [{ requestId: "q1", result: { approved: true, confirmation: "yes", action: "allow_once", scope: "once" } }]);
  control.state = { kind: "idle" };
  control.publish({ type: "run.completed" });
  assert.deepEqual(socket.messages[1], { type: "resolved", decision: { requestId: "q1" } });
  assert.equal((await answer({ action: "deny" })).status, 404);
});

test("a call that waits for approval is shown in the chat before the computer records it", async t => {
  const { client, control, sessionId } = await fixture(t);
  await client.request("GET", "/api/health");
  const socket = client.socket("/ws/threads");
  await until(() => socket.open, "not open");
  await client.request("GET", `/api/threads/${sessionId}?tail=20`);
  control.state = { kind: "runs", activeRun: { runId: "r1" } };
  control.publish({ type: "message.user", messageId: "u9", content: "write a file" });
  const request = { toolCallId: "c1", tool: "Write", title: "Write a file", details: "", canRemember: true, actionType: "edit", riskLevel: "medium" };
  control.state = { ...control.state, pendingPermission: { sessionId, runId: "r1", requestId: "q1", toolCallId: "c1", request } };
  control.publish({ type: "permission.requested", requestId: "q1", toolCallId: "c1", request });
  const added = () => socket.messages.findLast(item => (item.type === "message_added" || item.type === "message_sync") && item.data.id === "a:u9")?.data;
  await until(() => added() !== undefined, "the waiting call is not in the chat");
  assert.deepEqual(added().message.parts.map((part: any) => [part.type, part.toolCallId, part.state]), [["tool-Write", "c1", "approval-requested"]]);
  control.state = { kind: "runs", activeRun: { runId: "r1" } };
  control.publish({ type: "tool.started", toolCallId: "c1", tool: "Write", args: { path: "a.txt" } });
  await until(() => added()?.message.parts[0]?.state === "input-available", "the answered call still asks");
});

test("questions reach the phone and are answered by position", async t => {
  const { client, control, sessionId } = await fixture(t);
  await client.request("GET", "/api/health");
  const socket = client.socket("/ws/handoff/user-questions");
  await until(() => socket.open, "not open");
  await client.request("GET", "/api/threads");
  control.state = { kind: "runs", activeRun: { runId: "r1" } };
  control.questions = [{ sessionId, runId: "r1", toolCallId: "ask", questions: [{ id: "q1", question: "Which?", options: [{ label: "A" }], multiSelect: false }] }];
  control.publish({ type: "tool.started" });
  await until(() => socket.messages.length === 1, "not shown");
  const requestId = socket.messages[0].request.requestId;
  assert.equal((await client.request("POST", "/api/handoff/user-questions", { requestId, response: { action: "accept", answers: [{ selected: ["A", "made up"], custom: "note" }] } })).status, 200);
  assert.deepEqual(control.answers, [{ status: "answered", answers: [{ id: "q1", selected: ["A"], text: "note" }] }]);
});

test("rename, favorite, delete, react and create go through the host", async t => {
  const calls: unknown[] = [];
  const { client, control, sessionId } = await fixture(t, {
    renameSession: async (...args) => { calls.push(["rename", ...args]); }, pinSession: async (...args) => { calls.push(["pin", ...args]); }, deleteSession: async (...args) => { calls.push(["delete", ...args]); }
  });
  await client.request("GET", `/api/threads/${sessionId}?tail=20`);
  assert.equal((await client.request("PUT", `/api/threads/${sessionId}`, { title: "New name", isFavorited: true })).status, 200);
  const reacted = await client.request("POST", "/api/messages/u4/reactions", { emoji: "👍", op: "add" });
  assert.deepEqual(reacted.json().metadata.reactions, [{ emoji: "👍" }]);
  assert.deepEqual(control.reactions, [["u4", "👍"]]);
  const created = await client.request("POST", "/api/threads", { title: "New Chat", workspaceId: "p1" });
  assert.deepEqual([created.status, created.json().id, created.json().title], [201, "fresh", "New Chat"]);
  assert.deepEqual((await client.request("GET", "/api/threads/fresh?tail=20")).json().messages, []);
  assert.equal((await client.request("POST", "/api/threads", { title: "x", workspaceId: "other" })).status, 404);
  assert.equal((await client.request("DELETE", `/api/threads/${sessionId}`)).status, 200);
  assert.deepEqual(calls, [["rename", "p1", sessionId, "New name"], ["pin", "p1", sessionId, true], ["delete", "p1", sessionId]]);
});

test("archiving goes through the host, archived chats stay reachable, and other statuses are refused", async t => {
  let workspace = "";
  const { client, sessionId, root } = await fixture(t, { archiveSession: async (_project, id, archived) => { await updateSessionCatalogMetadata(workspace, id, { archived }); } });
  workspace = root;
  const set = (gtdStatus: string) => client.request("PUT", `/api/threads/${sessionId}`, { metadata: { gtdStatus }, skipUpdatedAt: true });
  const listed = async () => (await client.request("GET", "/api/threads")).json().map((row: any) => [row.id, row.metadata.gtdStatus]);
  assert.equal((await set("archived")).json().metadata.gtdStatus, "archived");
  assert.deepEqual(await listed(), [[sessionId, "archived"]]);
  assert.equal((await set("inbox")).status, 200);
  assert.deepEqual(await listed(), [[sessionId, undefined]]);
  assert.equal((await set("in_progress")).status, 400);
  const unsupported = await fixture(t);
  assert.equal((await unsupported.client.request("PUT", `/api/threads/${unsupported.sessionId}`, { metadata: { gtdStatus: "archived" } })).status, 501);
});

test("the personal conversation can't be renamed, archived or deleted from the phone, wherever it lives", async t => {
  const calls: string[] = [];
  const manage = { renameSession: async () => { calls.push("rename"); }, archiveSession: async () => { calls.push("archive"); }, deleteSession: async () => { calls.push("delete"); } };
  const refused = async ({ client, sessionId }: Awaited<ReturnType<typeof fixture>>) => {
    assert.equal((await client.request("PUT", `/api/threads/${sessionId}`, { title: "x" })).status, 403);
    assert.equal((await client.request("PUT", `/api/threads/${sessionId}`, { metadata: { gtdStatus: "archived" } })).status, 403);
    assert.equal((await client.request("DELETE", `/api/threads/${sessionId}`)).status, 403);
    assert.equal((await client.request("GET", `/api/threads/${sessionId}?tail=4`)).status, 200);
  };
  let root = "";
  const hidden = await fixture(t, { ...manage, list: async () => [], listHidden: async () => [{ id: "p1", name: "Biny", path: "/personal", workspaceRoot: root }] });
  root = hidden.root;
  await refused(hidden);
  let main = "";
  const visible = await fixture(t, { ...manage, personal: async () => ({ projectId: "p1", sessionId: main, title: "Biny" }) });
  main = visible.sessionId;
  await refused(visible);
  assert.deepEqual(calls, []);
});

test("a new personal conversation is made by the host, without creating an ordinary chat", async t => {
  const { client } = await fixture(t, {
    personal: async () => ({ projectId: "p1", sessionId: "old", title: "Biny" }), newPersonal: async () => ({ sessionId: "next" }), pastPersonal: async () => [{ sessionId: "old", title: "Biny" }],
    personalPages: { overview: async () => { throw new Error("unused"); }, act: async () => undefined, preferences: async () => [], settings: async () => ({ quietHours: null, receiptEmoji: null }) }
  });
  const created = await client.request("POST", "/api/personal/main");
  assert.deepEqual([created.status, created.json()], [201, { threadId: "next" }]);
  assert.deepEqual((await client.request("GET", "/api/personal/past")).json(), { threads: [{ threadId: "old", title: "Biny" }] });
  assert.equal((await client.request("GET", "/api/threads")).json().length, 1);
});

test("the screen waits for consent on the computer, then sends frames and takes input", async t => {
  let allow!: (value: { allowed: boolean; always: boolean }) => void;
  const inputs: unknown[] = [];
  const { client } = await fixture(t, { screen: {
    agentWindow: () => undefined,
    capture: async () => ({ image: { mimeType: "image/jpeg", dataBase64: "AAAA" }, width: 100, height: 50, label: "Desktop" }),
    requestControl: () => new Promise(resolve => { allow = resolve; }),
    indicator: async () => ({ stopEpoch: 0 }), status: async () => ({ stopEpoch: 0, localActive: false }),
    input: async event => { inputs.push(event); }
  } }, { screenDevice: device => ({ name: device.name, controlAlwaysAllowed: () => false, rememberControl: () => undefined }) });
  await client.request("GET", "/api/health");
  const socket = client.socket("/ws/screen?ack=1&bin=1");
  await until(() => socket.messages.length === 1 && allow !== undefined, "no consent request");
  assert.equal(socket.messages[0].waiting, true);
  socket.send({ type: "pointer", action: "click", x: 0.5, y: 0.5 });
  assert.equal(socket.binary.length, 0);
  allow({ allowed: true, always: false });
  await until(() => socket.binary.length === 1, "no frame");
  assert.deepEqual(inputs, [], "input before consent is dropped");
  assert.equal(socket.binary[0]![0], 1);
  socket.send({ type: "pointer", action: "click", x: 0.5, y: 0.5 });
  await until(() => inputs.length === 1, "no input");
  socket.close();
});

test("large uploads and downloads flow in acknowledged pieces", async t => {
  const { peer } = await fixture(t);
  const frames: Array<RemoteFrame & { t: string }> = [];
  const mobile = peer.mobile!(() => undefined, () => undefined);
  assert.ok(mobile);
  const { createMobileTunnel } = await import("../src/remote/mobile/tunnel.js");
  const body = Buffer.alloc(3 * 1024 * 1024, 7);
  const tunnel = createMobileTunnel({ request: async request => ({ status: 200, body: request.body }), open: async () => { throw new Error("no"); } }, frame => { frames.push(frame as RemoteFrame & { t: string }); }, () => undefined);
  tunnel.receive({ t: "hreq", id: "h1", method: "POST", path: "/x", headers: {}, stream: true });
  for (let offset = 0; offset < body.length; offset += 65_536) tunnel.receive({ t: "hbody", id: "h1", b: new Uint8Array(body.subarray(offset, offset + 65_536)) });
  tunnel.receive({ t: "hreqend", id: "h1" });
  assert.equal(frames.filter(frame => frame.t === "hack").reduce((sum, frame) => sum + (frame.n as number), 0), body.length);
  const sent = () => frames.filter(frame => frame.t === "hchunk").reduce((sum, frame) => sum + (frame.b as Uint8Array).length, 0);
  await until(() => sent() >= 1024 * 1024, "no body");
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(sent(), 1024 * 1024, "the host waits for the phone");
  let acked = 0;
  while (!frames.some(frame => frame.t === "hend")) {
    const n = sent() - acked;
    acked += n;
    tunnel.receive({ t: "hrack", n });
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(sent(), body.length);
  tunnel.close();
});

test("one encrypted channel serves either the phone app or the desktop window's protocol", async t => {
  const connect = async () => {
    const code = generateConnectCode();
    const texts: string[] = [];
    const packets: Uint8Array[] = [];
    let closed = false;
    const channel = openRemoteChannel({ code, createPeer: (emit) => createRemotePeerApi({ list: async () => [], attach: async () => { throw new Error("none"); } }, emit, { identify: () => ({ hostName: "Mac" }) }) },
      { sendText: text => { texts.push(text); }, sendPacket: packet => { packets.push(packet); }, close: () => { closed = true; } });
    t.after(() => channel.release());
    const handshake = await initiateRemoteHandshake(code);
    await channel.receive({ text: JSON.stringify({ ...JSON.parse(handshake.hi), sb: 1, rw: 1, so: 1, gz: 1 }) });
    const ready = await handshake.finish(texts[0]!);
    await channel.receive({ text: ready.ok });
    const cipher: RemoteCipher = ready.cipher;
    return { hello: JSON.parse(texts[0]!), packets, cipher, isClosed: () => closed, send: async (frame: RemoteFrame) => { await channel.receive({ packet: await cipher.seal(cipher.encode(frame)) }); } };
  };
  const app = await connect();
  assert.deepEqual([app.hello.bin, app.hello.sb, app.hello.rw, app.hello.so, app.hello.gz], [1, 1, 1, undefined, undefined]);
  await app.send({ t: "hreq", id: "h1", method: "GET", path: "/api/health", headers: { "x-biny-device": deviceId } });
  await until(() => app.packets.length === 3, "no reply");
  assert.equal((await app.cipher.open(app.packets[0]!)).status, 200);
  const desktop = await connect();
  await desktop.send({ id: crypto.randomUUID(), method: "projects" });
  await until(() => desktop.packets.length === 1, "no reply");
  assert.equal(((await desktop.cipher.open(desktop.packets[0]!)) as { error?: string }).error, "Identify this device before sending other requests.");
  await desktop.send({ t: "hreq", id: "h1", method: "GET", path: "/api/health", headers: {} });
  assert.equal(desktop.isClosed(), true, "protocols cannot be mixed on one channel");
});

for (const immediate of [false, true]) {
  test(`a message answered while busy is not repeated once it becomes its own turn${immediate ? ", even when that turn starts at once" : ""}`, async t => {
    const { client, control, sessionId, root } = await fixture(t);
    await client.request("GET", "/api/health");
    const socket = client.socket("/ws/threads");
    await until(() => socket.open, "not open");
    await client.request("GET", `/api/threads/${sessionId}?tail=20`);
    // 同一段回复在落盘前后可能分成一段或两段，只比较文字。
    const text = (row: any): string => row.message.parts.map((part: any) => part.text).join(" ").replace(/\s+/gu, " ").trim();
    /** 按手机的规则累积事件：重读时换成整页，删除后同一 ID 不再出现。 */
    const shown = async (): Promise<string[]> => {
      const rows = new Map<string, any>();
      for (const { type, data } of socket.messages) {
        if (type === "message_added" || type === "message_sync") rows.set(data.id, structuredClone(data));
        else if (type === "message_deleted") rows.delete(data.id);
        else if (type === "thread_messages_reloaded") {
          rows.clear();
          for (const row of (await client.request("GET", `/api/threads/${sessionId}?tail=4`)).json().messages) rows.set(row.id, row);
        } else if (type === "message_delta") for (const delta of data.deltas) {
          const { parts } = rows.get(data.messageId).message;
          if (delta.type === "text_append") parts[delta.partIndex].text += delta.text;
          else if (delta.type === "part_add") parts[delta.partIndex] = delta.part;
        }
      }
      return [...rows.values()].map(text);
    };
    const added = (value: string) => socket.messages.some(item => item.type === "message_added" && text(item.data).includes(value));
    const send = (event: Record<string, unknown>) => control.publish({ timestamp: new Date().toISOString(), ...event });
    const recorder = new SessionRecorder(root, sessionId);
    control.state = { kind: "runs", activeRun: { runId: "r1" } };
    send({ type: "message.user", messageId: "m1", content: "flights?" });
    send({ type: "assistant.delta", content: "Looking, " });
    await until(() => added("Looking"), "no first reply");
    send({ type: "message.aside", messageId: "m2", content: "slow!", reply: "almost there" });
    send({ type: "assistant.delta", content: "800 at the lowest." });
    await until(() => added("almost there"), "the side reply was not shown");
    recorder.record({ type: "user_message", messageId: "m1", content: "flights?" });
    recorder.record({ type: "assistant_message", content: "Looking, 800 at the lowest." });
    await recorder.flush();
    control.state = { kind: "idle" };
    send({ type: "run.completed", durationMs: 1 });
    if (!immediate) {
      await until(() => socket.messages.some(item => item.type === "message_deleted"), "the old reply was not removed");
      assert.deepEqual(await shown(), ["flights?", "Looking, 800 at the lowest.", "slow!"]);
    }
    control.state = { kind: "runs", activeRun: { runId: "r2" } };
    send({ runId: "r2", type: "message.user", messageId: "m2", content: "slow!" });
    send({ runId: "r2", type: "assistant.delta", content: "almost there" });
    recorder.record({ type: "user_message", messageId: "m2", content: "slow!" });
    recorder.record({ type: "assistant_message", content: "almost there" });
    await recorder.close();
    control.state = { kind: "idle" };
    send({ runId: "r2", type: "run.completed", durationMs: 1 });
    await until(() => socket.messages.some(item => item.data?.id === "a:m2"), "no second turn");
    assert.deepEqual(await shown(), ["flights?", "Looking, 800 at the lowest.", "slow!", "almost there"]);
  });
}
