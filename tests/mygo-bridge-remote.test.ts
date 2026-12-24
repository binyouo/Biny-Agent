import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { BridgeFrameDecoder } from "../src/desktop/bridge/framing.js";
import { BridgeOutbox } from "../src/desktop/bridge/outbox.js";
import { bridgeOperations, type BridgeOperation } from "../src/desktop/bridge/protocol.js";
import { isRemoteProject, RemoteClientWindows } from "../src/desktop/bridge/remoteClient.js";
import type { TimelineTurn } from "../src/desktop/renderer/src/sessionTimeline.js";
import { remotePairingUrl } from "../src/remote/address.js";
import type { RemoteRequest } from "../src/remote/api.js";
import { connectRemoteHost } from "../src/remote/client.js";
import { generateConnectCode } from "../src/remote/crypto.js";
import { relayWithHost, until } from "./helpers/remoteRelay.js";

const device = { id: "6f1b7a4e-3f43-4a52-9d2e-0b6b2c1d0a11", name: "Laptop", app: "Biny MyGo 0.1.3" };
const runId = "8a0f3c55-27f7-4a6b-9b4b-3f6f1d2b9c10";
const project = "remote:w1:p1";
const target = { projectId: project, sessionId: "s1" };
const idle = { sessionId: "s1", model: "test-model", state: { kind: "idle" } };
const turn = (index: number, extra: Partial<TimelineTurn> = {}): TimelineTurn => ({
  id: `t${String(index)}`, user: `Question ${String(index)}`, userMessageIndex: index, userMessageId: `m${String(index)}`, assistantMessageId: `a${String(index)}`,
  assistant: `Answer ${String(index)}`, reasoning: "", skills: [], status: "completed", tools: [], steps: [], ...extra
} as TimelineTurn);

type Event = Record<string, any>;

async function setup(t: TestContext, answer: (request: RemoteRequest) => unknown = () => undefined) {
  const code = generateConnectCode();
  const requests: RemoteRequest[] = [];
  let push: (value: unknown) => void = () => undefined;
  const history = Array.from({ length: 5 }, (_, index) => turn(index));
  const relay = await relayWithHost(t, code, async (request, notify) => {
    requests.push(request);
    push = notify;
    const custom = await answer(request);
    if (custom !== undefined) return custom;
    switch (request.method) {
      case "identify": return { host: { name: "Studio Mac" }, screenRtc: true };
      case "projects": return { items: [{ id: "p1", name: "Demo", path: "/work/demo" }] };
      case "open": return idle;
      case "timeline": return request.before
        ? { turns: history.slice(0, history.findIndex(item => item.userMessageId === request.before)), hasEarlier: false }
        : { turns: history.slice(-2), hasEarlier: true };
      default: return { accepted: true };
    }
  });
  const events: Event[] = [];
  const decoder = new BridgeFrameDecoder();
  const outbox = new BridgeOutbox({ write: frame => { events.push(...decoder.push(frame) as Event[]); return true; }, onDrain: () => undefined }, { onError: error => { throw error; } });
  let views = 0;
  const windows = new RemoteClientWindows({ outbox, device: () => device, nextView: () => ++views, connect: (pairing, options) => connectRemoteHost(pairing, { ...options, requestTimeoutMs: 1_000 }) });
  t.after(() => { windows.close(); outbox.close(); });
  const call = async (op: BridgeOperation, input: unknown): Promise<any> => await windows.handle(op, bridgeOperations[op].parse(input));
  const link = remotePairingUrl(relay.relayUrl, code);
  const timeline = () => events.filter(event => event.type === "timeline");
  return { code, link, relay, requests, history, events, windows, call, timeline, push: (value: unknown) => push(value), remote: (kind: string) => events.filter(event => event.type === "remote" && event.kind === kind) };
}

const keys = (event: Event | undefined): string[] => (event?.order ?? event?.rows?.map((row: Event) => row.key) ?? []) as string[];

test("远程会话按本机时间线的格式送达，刷新时保留已展开的更早内容", { timeout: 20_000 }, async t => {
  const f = await setup(t);
  await f.windows.connect("w1", f.link);
  assert.deepEqual(f.requests[0], { id: f.requests[0]!.id, method: "identify", device });
  const connected = f.remote("connected")[0]!;
  assert.equal(connected.hostName, "Studio Mac");
  assert.equal(connected.direct, false);
  assert.equal(connected.screenRtc, true);
  assert.doesNotMatch(JSON.stringify(f.events), new RegExp(f.code, "u"), "推送里不带配对码");
  assert.ok(isRemoteProject(target) && !isRemoteProject({ projectId: "0a1b2c" }));

  await assert.rejects(f.call("session.resync", target), /尚未打开/u);
  await f.call("session.open", target);
  await until(() => f.timeline().length === 1, "首帧");
  const first = f.timeline()[0]!;
  assert.equal(first.reset, true);
  assert.equal(first.stored, true);
  assert.deepEqual(keys(first).filter(key => key.endsWith("/user")), ["m3/user", "m4/user"]);

  await f.call("session.earlier", target);
  await until(() => f.timeline().length === 2, "更早一页");
  assert.equal(f.timeline()[1]!.stored, undefined);
  assert.deepEqual(keys(f.timeline()[1]).filter(key => key.endsWith("/user")), [0, 1, 2, 3, 4].map(index => `m${String(index)}/user`));

  f.push({ t: "update", view: { ...idle, state: { kind: "runs", activeRun: { runId } } }, event: "run.started" });
  await until(() => f.events.some(event => event.type === "session" && event.busy), "运行状态");
  assert.equal(f.events.findLast(event => event.type === "session")!.runId, runId);
  const waiting = f.timeline().at(-1)!;
  assert.deepEqual((waiting.rows as Event[]).map(row => row.key), ["run/status"], "已结束的上一轮不会变回进行中");

  f.push({ t: "turn", sessionId: "s1", turn: turn(5, { status: "running", assistant: "Partial", assistantMessageId: undefined }) });
  await until(() => f.timeline().at(-1)!.rows?.some((row: Event) => row.key === "m5/user"), "新回合");
  f.history.push(turn(5));
  f.push({ t: "update", view: idle, event: "run.completed" });
  await until(() => f.timeline().at(-1)!.rows?.some((row: Event) => row.kind === "assistant" && row.text === "Answer 5"), "落盘后的内容");
  assert.equal((await f.windows.session(project, "s1").turnsOf()).length, 6);
  assert.equal(f.windows.session(project, "s1").text("m5", "assistant", "plain"), "Answer 5");
  assert.throws(() => f.windows.session(project, "s1").turnsOf("task-1"), /暂不支持/u);

  await f.call("session.close", target);
  assert.throws(() => f.windows.session(project, "s1"), /尚未打开/u);
});

test("远程发送沿用消息编号，运行中不发送，授权只记最小范围", { timeout: 20_000 }, async t => {
  let hang = false;
  let release: (value: unknown) => void = () => undefined;
  const f = await setup(t, request => hang && request.method === "send" ? new Promise(resolve => { release = resolve; }) : undefined);
  await f.windows.connect("w1", f.link);
  await f.call("session.open", target);
  await f.call("send", { ...target, text: "Run checks", messageId: runId });
  assert.deepEqual(f.requests.at(-1), { id: runId, method: "send", sessionId: "s1", text: "Run checks" });
  await assert.rejects(f.call("send", { ...target, text: "x", messageId: runId, attachments: [{ name: "a", path: "a", mimeType: "", size: 1 }] }), /暂不支持/u);
  await assert.rejects(f.call("message.react", { ...target, messageId: "m1", emoji: "👍", remove: false }), /暂不支持/u);

  const pendingPermission = { sessionId: "s1", runId, requestId: "perm-1", toolCallId: "tool-1", request: {
    toolCallId: "tool-1", tool: "Bash", title: "执行命令", details: "rm -rf dist", requireFullYes: true, actionType: "command", riskLevel: "high", command: "rm -rf dist"
  } };
  f.push({ t: "update", view: { ...idle, state: { kind: "runs", activeRun: { runId }, pendingPermission } }, event: "permission.requested" });
  await until(() => f.events.some(event => event.type === "session" && event.busy), "运行状态");
  await assert.rejects(f.call("send", { ...target, text: "Later", messageId: device.id }), /还在运行/u);
  await assert.rejects(f.call("permission.resolve", { ...target, requestId: "perm-0", decision: "once" }), /已经处理/u);
  await f.call("permission.resolve", { ...target, requestId: "perm-1", decision: "always", confirmation: "yes" });
  const { id: _id, ...approved } = f.requests.at(-1)!;
  assert.deepEqual(approved, { method: "permission", sessionId: "s1", requestId: "perm-1", approved: true, confirmation: "yes", action: "allow_always", scope: "command" });
  await f.call("permission.resolve", { ...target, requestId: "perm-1", decision: "deny", message: "不要删除" });
  const { id: _other, ...denied } = f.requests.at(-1)!;
  assert.deepEqual(denied, { method: "permission", sessionId: "s1", requestId: "perm-1", approved: false, action: "deny_with_reason", scope: "once", message: "不要删除" });
  await f.call("run.stop", { ...target, runId });
  assert.equal(f.requests.at(-1)!.method, "cancel");

  const settled = f.events.filter(event => event.type === "session").length;
  f.push({ t: "update", view: idle });
  await until(() => f.events.filter(event => event.type === "session").length > settled, "回合结束");
  hang = true;
  const lost = assert.rejects(f.call("send", { ...target, text: "Lost", messageId: device.id }), /暂时无法确认/u);
  await until(() => f.requests.at(-1)!.id === device.id, "发送到达主机");
  for (const socket of f.relay.phones.values()) socket.close(4000, "dropped");
  await lost;
  release({ accepted: true });
});

test("断线后会话转为只读，重连后重新打开，窗口之间互不影响", { timeout: 20_000 }, async t => {
  const f = await setup(t);
  await f.windows.connect("w1", f.link);
  await f.windows.connect("w2", f.link);
  await f.call("session.open", target);
  await until(() => f.timeline().length === 1, "首帧");
  for (const socket of [...f.relay.phones.values()].slice(0, 1)) socket.close(4000, "dropped");
  await until(() => f.remote("closed").length === 1, "断线通知");
  assert.equal(f.remote("closed")[0]!.window, "w1");
  await assert.rejects(f.call("send", { ...target, text: "x", messageId: runId }), /已断开/u);
  assert.equal(f.windows.session(project, "s1").turnsOf().length, 2, "断线后仍能查看已读到的内容");
  assert.deepEqual(await f.windows.window("w2").request({ method: "projects" }), { items: [{ id: "p1", name: "Demo", path: "/work/demo" }] });

  await f.windows.connect("w1", f.link);
  await f.call("session.open", target);
  await until(() => f.timeline().at(-1) !== f.timeline()[0] && f.timeline().at(-1)!.reset === true, "重连后的完整时间线");
  assert.equal(f.timeline().at(-1)!.view, f.timeline()[0]!.view);
  assert.ok(!f.requests.some(request => request.method === "send"), "重连不会自动重发");
  f.windows.disconnect("w1");
  assert.throws(() => f.windows.window("w1"), /已断开/u);
  await assert.rejects(f.windows.connect("w3", "biny://connect?v=1"), /配对链接无效/u);
});

test("电脑画面的请求按顺序发出，失败原因和画面推送交回窗口", { timeout: 20_000 }, async t => {
  const f = await setup(t, request => {
    if (request.method === "screen.start") return { target: request.target, label: "整个桌面" };
    if (request.method === "screen.input") throw new Error("电脑这边有人正在使用，手机操作已暂停。");
  });
  await f.windows.connect("w1", f.link);
  const send = (requests: unknown[]) => { const input = bridgeOperations["remote.screen"].parse({ window: "w1", requests }); f.windows.window(input.window).screen(input.requests); };
  send([
    { key: 1, input: { method: "screen.start", target: "desktop", quality: "hd", rtc: { audio: false } } },
    { input: { method: "screen.ack", seq: 1 } },
    { input: { method: "screen.input", event: { kind: "text", text: "你好" } } },
    { input: { method: "screen.stop" } }
  ]);
  await until(() => f.remote("reply").length === 2, "回复");
  assert.deepEqual(f.requests.slice(-4).map(request => request.method), ["screen.start", "screen.ack", "screen.input", "screen.stop"]);
  assert.deepEqual(f.remote("reply").find(event => event.key === 1)!.result, { target: "desktop", label: "整个桌面" });
  assert.match(f.remote("reply").find(event => event.method === "screen.input")!.error, /有人正在使用/u);
  assert.throws(() => send([{ input: { method: "identify", device } }]));
  assert.throws(() => send([{ input: { method: "screen.input", event: { kind: "key", key: "rm -rf" } } }]));
  f.push({ t: "screen", seq: 2, label: "桌面", image: { mimeType: "image/jpeg" }, b: new Uint8Array([1, 2, 3]) });
  f.push({ t: "screen.end", reason: "stopped_on_computer" });
  await until(() => f.remote("screen").length === 2, "画面推送");
  assert.deepEqual(f.remote("screen").map(event => event.push), [
    { t: "screen", seq: 2, label: "桌面", image: { mimeType: "image/jpeg", dataBase64: "AQID" } }, { t: "screen.end", reason: "stopped_on_computer" }
  ]);
});
