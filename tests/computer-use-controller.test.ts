import assert from "node:assert/strict";
import { test } from "node:test";
import { ComputerUseController, type ComputerDriver, type DriverReply } from "../src/computer/controller.js";

const target = { pid: 42, windowId: "900" };
const other = { pid: 43, windowId: "901" };
const frame = (): DriverReply => ({ data: { pid: 42, window_id: 900, capture_id: "c1", screenshot_width: 100, screenshot_height: 80, screenshot_frame_valid: true }, images: [{ mimeType: "image/png", dataBase64: "aGVsbG8=" }] });
function fixture(enabled = false) {
  const calls: string[] = [];
  const lifecycle: string[] = [];
  let start: ComputerDriver["start"] = async () => undefined;
  let action: ComputerDriver["act"] = async () => ({ data: { effect: "confirmed" }, images: [] });
  let observe: ComputerDriver["observe"] = async () => frame();
  const driver: ComputerDriver = { start: async () => { lifecycle.push("start"); await start(); }, stop: async () => { lifecycle.push("stop"); }, list: async () => { lifecycle.push("list"); return { data: { apps: [] }, images: [] }; }, observe: (...args) => { lifecycle.push("observe"); return observe(...args); }, act: (...args) => { calls.push(args[1].action); return action(...args); } };
  let now = 0;
  const previews: unknown[] = [];
  const controller = new ComputerUseController(driver, { enabled, now: () => now, preview: value => previews.push(value) });
  return { controller, calls, lifecycle, previews, setStart: (value: typeof start) => { start = value; }, setAction: (value: typeof action) => { action = value; }, setObserve: (value: typeof observe) => { observe = value; }, advance: () => { now = 60_001; } };
}

test("a new session can discover a replacement window after an action loses its observation", async () => {
  const f = fixture(true);
  await f.controller.observe("first", target);
  f.setObserve(async () => { throw new Error("window_not_found"); });
  const reply = await f.controller.act("first", { ...target, captureId: "c1", action: "click", x: 1, y: 2 });
  assert.equal(reply.data.doNotRepeat, true);
  assert.equal(f.controller.status().state, "unknown");
  await f.controller.list("first", target.pid);
  f.controller.release("first");
  await f.controller.list("second", target.pid);
  assert.equal(f.controller.status().state, "unknown");
  await assert.rejects(f.controller.act("second", { ...target, captureId: "c1", action: "press_key", key: "Return" }), /computer_unknown/);
  assert.deepEqual(f.calls, ["click"]);
});

for (const stop of ["refused", "missing-frame", "pause", "unknown"] as const) test(`连续动作在${stop}后不派发后续输入，原有单动作覆盖无法检查剩余步骤`, async () => {
  const f = fixture(true);
  await f.controller.observe("s", target);
  let actions = 0;
  f.setAction(async () => {
    actions++;
    if (actions === 2) {
      if (stop === "refused") return { data: { effect: "refused" }, images: [], errorCode: "denied" };
      if (stop === "missing-frame") f.setObserve(async () => { throw new Error("capture_failed"); });
      if (stop === "pause") f.controller.control("pause");
      if (stop === "unknown") throw new Error("transport_lost");
    }
    return { data: { effect: "unverifiable" }, images: [] };
  });
  const pending = f.controller.sequence("s", { ...target, captureId: "c1", actions: [
    { action: "click", x: 1, y: 1 }, { action: "type_text", text: "hello" }, { action: "press_key", key: "Return" }
  ] });
  if (stop === "unknown") await assert.rejects(pending, /已收到 1 步回执.*第 2 步执行情况未知/);
  else {
    const reply = await pending;
    assert.equal(reply.data.completedCount, stop === "refused" ? 1 : 2);
    assert.equal(reply.data.stoppedAt, 1);
    assert.equal(reply.data.doNotRepeat, true);
  }
  assert.deepEqual(f.calls, ["click", "type_text"]);
  if (stop === "pause") assert.equal(f.controller.status().state, "paused");
});

test("a partially completed scroll stops a sequence without dispatching the next input", async () => {
  const f = fixture(true);
  f.setObserve(async () => { const reply = frame(); reply.data.elements = [{ element_token: "e1", role: "AXScrollArea" }]; return reply; });
  await f.controller.observe("s", target);
  f.setAction(async () => ({ data: { effect: "unverifiable", route: "ax-page", outcome: "partial", completedPages: 1, warning: "observe before continuing" }, images: [] }));
  const reply = await f.controller.sequence("s", { ...target, captureId: "c1", actions: [
    { action: "scroll", elementToken: "e1", direction: "down", pages: 2 }, { action: "type_text", text: "must not be sent" }
  ] });
  assert.deepEqual(f.calls, ["scroll"]);
  assert.equal(reply.data.completedCount, 0);
  assert.equal(reply.data.stoppedAt, 0);
  assert.equal(reply.data.stopReason, "partial_action");
  assert.equal(reply.data.doNotRepeat, true);
  const steps = reply.data.steps as { receipt: { outcome: string; completedPages: number } }[];
  assert.equal(steps[0]?.receipt.outcome, "partial");
  assert.equal(steps[0]?.receipt.completedPages, 1);
  assert.equal(reply.images.length, 1, "the fresh screenshot remains available for verification");
});

test("a partial scroll retains its receipt if the post-action observation fails", async () => {
  const f = fixture(true);
  const first = frame(); first.data.elements = [{ element_token: "e1", role: "AXScrollArea" }];
  f.setObserve(async () => first);
  await f.controller.observe("s", target);
  f.setObserve(async () => { throw new Error("capture_failed"); });
  f.setAction(async () => ({ data: { effect: "unverifiable", outcome: "partial", completedPages: 1 }, images: [] }));
  const reply = await f.controller.sequence("s", { ...target, captureId: "c1", actions: [
    { action: "scroll", elementToken: "e1", direction: "down", pages: 2 }, { action: "type_text", text: "must not be sent" }
  ] });
  assert.deepEqual(f.calls, ["scroll"]);
  assert.equal(reply.data.completedCount, 0);
  assert.equal(reply.data.stopReason, "partial_action");
  assert.equal(reply.data.observationRequired, true);
  assert.equal(reply.data.doNotRepeat, true);
  assert.equal((reply.data.action as { completedPages: number }).completedPages, 1);
  assert.equal(reply.images.length, 0);
});

test("连续动作先校验全部步骤且不自动升级前台，原有单动作校验未覆盖后续无效参数", async () => {
  const f = fixture(true);
  await f.controller.observe("s", target);
  const request = { ...target, captureId: "c1", actions: [{ action: "click" as const, x: 1, y: 1 }, { action: "click" as const, x: 2, y: 2 }] };
  assert.throws(() => f.controller.sequence("s", request), /首步之后/);
  assert.throws(() => f.controller.sequence("s", { ...request, actions: Array.from({ length: 6 }, () => ({ action: "press_key" as const, key: "Return" })) }), /5/);
  assert.throws(() => f.controller.sequence("s", { ...request, delivery: "foreground", actions: [request.actions[0]!] }), /[Uu]nrecognized/);
  assert.equal(f.calls.length, 0);
});

test("文字等待超时撤销旧凭据且不自动输入，普通观察成功用例没有等待截止边界", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(true);
  await f.controller.observe("s", target);
  const read = deferred();
  f.setObserve(async () => { read.resolve(); return frame(); });
  const pending = f.controller.observe("s", { ...target, waitFor: { text: "未出现", timeoutMs: 250 } });
  await read.promise;
  await new Promise<void>(resolve => setImmediate(resolve));
  t.mock.timers.tick(250);
  const result = await pending;
  assert.deepEqual(result.data.wait, { matched: false, attempts: 1, reason: "timeout" });
  assert.equal(result.data.observationRequired, true);
  await assert.rejects(f.controller.act("s", { ...target, captureId: "c1", action: "press_key", key: "Return" }), /capture_target/);
  assert.equal(f.calls.length, 0);
});

test("连续动作总时限中断在途输入并保留已完成步数，立即返回的驱动覆盖不到请求悬挂", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(true);
  await f.controller.observe("s", target);
  const entered = deferred();
  let count = 0;
  f.setAction(async (_session, _action, signal) => {
    if (++count === 1) return { data: { effect: "confirmed" }, images: [] };
    entered.resolve();
    return await new Promise<DriverReply>((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
  });
  const pending = f.controller.sequence("s", { ...target, captureId: "c1", actions: [
    { action: "click", x: 1, y: 1 }, { action: "type_text", text: "hello" }, { action: "press_key", key: "Return" }
  ] });
  const rejection = assert.rejects(pending, /已收到 1 步回执.*第 2 步执行情况未知/);
  await entered.promise;
  t.mock.timers.tick(15_000);
  await rejection;
  assert.deepEqual(f.calls, ["click", "type_text"]);
  assert.equal(f.controller.status().state, "ready", "结果未知不锁定后续输入");
});

test("文字等待被接管时立即退出且不恢复控制，超时用例没有用户中断", async () => {
  const f = fixture(true);
  const read = deferred();
  f.setObserve(async () => { read.resolve(); return frame(); });
  const pending = f.controller.observe("s", { ...target, waitFor: { text: "未出现", timeoutMs: 1_000 } });
  const rejection = assert.rejects(pending, /aborted|invalidated/i);
  await read.promise;
  f.controller.control("takeover");
  await rejection;
  assert.equal(f.controller.status().state, "taken-over");
  assert.equal(f.calls.length, 0);
});
test("observation options reach the driver and remain in post-action verification, not target identity", async () => {
  const f = fixture(true);
  const observations: unknown[] = [];
  const request = { ...target, depth: 3, screenshotMaxWidth: 320, interactiveOnly: false };
  f.setObserve(async (_session, input) => { observations.push(input); return frame(); });
  await f.controller.observe("s", request);
  assert.deepEqual(f.controller.currentCapture()?.target, target);
  await f.controller.act("s", { ...target, action: "press_key", captureId: "c1", key: "Return" });
  assert.deepEqual(observations, [request, request]);
  for (const options of [{ depth: 0 }, { depth: 21 }, { screenshotMaxWidth: 0 }, { interactiveOnly: "false" }, { extra: true }]) {
    assert.throws(() => f.controller.observe("s", { ...target, ...options } as never));
  }
  assert.equal(observations.length, 2, "invalid options cannot reach the driver");
});
test("disabled and permission/missing/version failures do not admit calls", async () => {
  const f = fixture();
  await assert.rejects(f.controller.observe("s", target), /disabled/);
  for (const message of ["driver_missing", "driver_version_mismatch", "permission_required"]) {
    const failed = fixture(); failed.setStart(async () => { throw new Error(message); });
    await failed.controller.enable();
    await assert.rejects(failed.controller.list("s"), new RegExp(message));
    assert.equal(failed.controller.status().state, "ready", "startup failure must retain the enabled intent");
    assert.equal(failed.controller.status().diagnostic, message);
    assert.deepEqual(failed.lifecycle, ["start"], "startup failure cannot dispatch the requested operation");
    failed.setStart(async () => undefined);
    await failed.controller.list("s");
    assert.equal(failed.controller.status().diagnostic, undefined);
  }
});
test("restored enabled intent and explicit enable are cold until an admitted first call", async () => {
  const restored = fixture(true);
  assert.equal(restored.controller.status().state, "ready");
  assert.deepEqual(restored.lifecycle, [], "restoring intent cannot start a driver or capture a frame");
  await Promise.all([restored.controller.list("s"), restored.controller.list("s"), restored.controller.observe("s", target)]);
  assert.deepEqual(restored.lifecycle, ["start", "list", "list", "observe"], "concurrent first calls share one lazy startup");
  const enabled = fixture();
  await enabled.controller.enable(); await enabled.controller.enable();
  assert.equal(enabled.controller.status().state, "ready");
  assert.deepEqual(enabled.lifecycle, [], "enable only arms the capability");
  await enabled.controller.list("s");
  assert.deepEqual(enabled.lifecycle, ["start", "list"]);
});
test("missing intent, pre-cancelled calls and paused or taken-over control cannot start the driver", async () => {
  const disabled = fixture();
  await assert.rejects(disabled.controller.list("s"), /computer_disabled/u);
  assert.deepEqual(disabled.lifecycle, []);
  const restored = fixture(true);
  const signal = AbortSignal.abort();
  await assert.rejects(restored.controller.list("s", undefined, signal), /abort/iu);
  assert.deepEqual(restored.lifecycle, []);
  for (const control of ["pause", "takeover"] as const) {
    restored.controller.control(control);
    await restored.controller.enable();
    await assert.rejects(restored.controller.list("s"), new RegExp(control === "pause" ? "computer_paused" : "computer_taken-over"));
    assert.deepEqual(restored.lifecycle, []);
  }
});
test("rearming cannot admit a request queued while the capability was disabled", async () => {
  const f = fixture();
  const denied = assert.rejects(f.controller.list("old"), /disabled|invalidated/u);
  await f.controller.enable();
  await denied;
  assert.deepEqual(f.lifecycle, []);
  assert.equal(f.controller.status().owner, undefined);
  await f.controller.list("new");
  assert.equal(f.controller.status().owner, "new");
});
test("cancelled startup rejects promptly and its late completion cannot dispatch input", { timeout: 2_000 }, async () => {
  const f = fixture(true);
  const entered = deferred(); const ready = deferred();
  f.setStart(async () => { entered.resolve(); await ready.promise; });
  const controller = new AbortController();
  const request = f.controller.observe("s", target, controller.signal);
  const rejected = assert.rejects(request, /abort|cancel/iu);
  try {
    await withTimeout(entered.promise);
    controller.abort();
    await withTimeout(rejected);
    assert.equal(f.controller.status().state, "ready", "request cancellation cannot clear persisted enabled intent");
    ready.resolve();
    await waitFor(() => f.lifecycle.includes("stop"));
    assert.deepEqual(f.lifecycle.filter(call => call === "observe" || call === "list"), []);
    assert.deepEqual(f.calls, []);
  } finally { ready.resolve(); await request.catch(() => undefined); }
});
test("disable during startup invalidates queued calls and late startup cannot re-enable", { timeout: 2_000 }, async () => {
  const f = fixture(true);
  const entered = deferred(); const ready = deferred();
  f.setStart(async () => { entered.resolve(); await ready.promise; });
  const request = f.controller.observe("s", target);
  const rejected = assert.rejects(request, /abort|cancel|invalidated/iu);
  try {
    await withTimeout(entered.promise);
    const queued = assert.rejects(f.controller.list("s"), /invalidated/u);
    await withTimeout(f.controller.disable());
    assert.equal(f.controller.status().state, "disabled");
    await withTimeout(rejected); await withTimeout(queued);
    const disabled = f.controller.status();
    ready.resolve();
    await waitFor(() => f.lifecycle.filter(call => call === "stop").length >= 2);
    assert.deepEqual(f.controller.status(), disabled);
    assert.deepEqual(f.lifecycle.filter(call => call === "observe" || call === "list"), []);
    assert.deepEqual(f.calls, []);
  } finally { ready.resolve(); await request.catch(() => undefined); }
});
test("takeover during startup cannot be undone by a late SDK callback", { timeout: 2_000 }, async () => {
  const f = fixture(true);
  const entered = deferred(); const ready = deferred();
  f.setStart(async () => { entered.resolve(); await ready.promise; });
  const request = f.controller.observe("s", target);
  const rejected = assert.rejects(request, /abort|cancel|invalidated/iu);
  try {
    await withTimeout(entered.promise);
    f.controller.control("takeover");
    await withTimeout(rejected);
    const takenOver = f.controller.status();
    ready.resolve();
    await waitFor(() => f.lifecycle.includes("stop"));
    assert.deepEqual(f.controller.status(), takenOver);
    await assert.rejects(f.controller.list("s"), /taken-over/u);
    assert.deepEqual(f.lifecycle.filter(call => call === "observe" || call === "list"), []);
  } finally { ready.resolve(); await request.catch(() => undefined); }
});
test("a new admitted request waits for cancelled startup cleanup before restarting", { timeout: 2_000 }, async () => {
  const f = fixture(true);
  const entered = deferred(); const ready = deferred();
  f.setStart(async () => { entered.resolve(); await ready.promise; });
  const signal = new AbortController();
  const first = f.controller.list("s", undefined, signal.signal);
  const rejected = assert.rejects(first, /abort|cancel/iu);
  let next: Promise<DriverReply> | undefined;
  try {
    await withTimeout(entered.promise); signal.abort(); await withTimeout(rejected);
    next = f.controller.list("s");
    f.setStart(async () => undefined); ready.resolve();
    await withTimeout(next);
    assert.deepEqual(f.lifecycle, ["start", "stop", "start", "list"], "the cancelled startup cannot stop or dispatch the replacement operation");
    assert.equal(f.controller.status().state, "ready");
  } finally { ready.resolve(); await first.catch(() => undefined); await next?.catch(() => undefined); }
});
test("crash requires explicit rearm and clears the first-start cache", async () => {
  const f = fixture(true);
  await f.controller.list("old"); f.controller.crashed();
  await assert.rejects(f.controller.list("new"), /disabled/u);
  assert.equal(f.controller.status().lastOutcome, "unknown");
  assert.deepEqual(f.lifecycle, ["start", "list"]);
  await f.controller.enable();
  assert.deepEqual(f.lifecycle, ["start", "list"], "rearm must remain cold");
  await f.controller.list("new");
  assert.deepEqual(f.lifecycle, ["start", "list", "start", "list"]);
});
test("exact session and target; the window's latest observation stays usable until replaced", async () => {
  const f = fixture(); await f.controller.enable();
  await f.controller.observe("s", target);
  await assert.rejects(f.controller.observe("other-session", target), /owner/);
  await assert.rejects(f.controller.act("s", { ...other, action: "click", captureId: "c1", x: 1, y: 2 }), /capture/);
  await assert.rejects(f.controller.act("s", { ...target, action: "click", captureId: "c1", x: 100, y: 2 }), /bounds/);
  const reply = await f.controller.act("s", { ...target, action: "click", captureId: "c1", x: 1, y: 2 });
  assert.equal(reply.data.status, "completed"); assert.equal(reply.images.length, 1);
  f.advance();
  assert.equal((await f.controller.act("s", { ...target, action: "click", x: 1, y: 2 })).data.status, "completed", "观察不过期，capture_id 可省略");
  await assert.rejects(f.controller.act("s", { ...other, action: "click", x: 1, y: 2 }), /capture/, "其他窗口仍须先观察");
});
test("background refusal is preserved without foreground retry; unverifiable is not success", async () => {
  const f = fixture(); await f.controller.enable(); await f.controller.observe("s", target);
  f.setAction(async () => ({ data: { effect: "refused", code: "background_unavailable" }, images: [] }));
  const result = await f.controller.act("s", { ...target, action: "press_key", captureId: "c1", key: "Enter" });
  assert.equal(result.data.status, "refused"); assert.deepEqual(f.calls, ["press_key"]);
  f.setAction(async () => ({ data: { effect: "unverifiable" }, images: [] }));
  await f.controller.observe("s", target);
  assert.equal((await f.controller.act("s", { ...target, action: "press_key", captureId: "c1", key: "Enter" })).data.status, "unverified");
});
test("pause/takeover abort the SDK, drop late frames, invalidate queued actions", async () => {
  const f = fixture(); await f.controller.enable(); await f.controller.observe("s", target);
  let release!: () => void; let seenSignal: AbortSignal | undefined;
  f.setAction(async (_session, _action, signal) => { seenSignal = signal; await new Promise<void>(resolve => { release = resolve; }); return { data: { effect: "confirmed" }, images: [] }; });
  const first = f.controller.act("s", { ...target, action: "click", captureId: "c1", x: 1, y: 2 });
  await new Promise(resolve => setImmediate(resolve));
  const queued = f.controller.act("s", { ...target, action: "press_key", captureId: "c1", key: "Enter" });
  f.controller.control("takeover"); assert.equal(seenSignal?.aborted, true); release();
  const late = await first; assert.equal(late.data.status, "completed"); assert.equal(late.data.workflowInterrupted, true); await assert.rejects(queued, /invalidated/);
  assert.equal(f.controller.status().state, "taken-over"); assert.deepEqual(f.calls, ["click"]);
  f.controller.control("resume"); await assert.rejects(f.controller.act("s", { ...target, action: "click", captureId: "c1", x: 1, y: 2 }), /capture/);
});
test("disconnect/crash outcome is unknown, no automatic replay, preview close/reopen", async () => {
  const f = fixture(); await f.controller.enable(); f.controller.setPreview(true); await f.controller.observe("s", target);
  assert.equal(f.previews.length, 1); f.controller.setPreview(false); assert.equal(f.previews.at(-1), undefined);
  f.controller.setPreview(true); assert.equal(f.previews.length, 2);
  f.setAction(async () => { throw new Error("connection closed"); });
  await assert.rejects(f.controller.act("s", { ...target, action: "click", captureId: "c1", x: 1, y: 2 }), /unknown/);
  assert.equal(f.controller.status().state, "ready"); assert.equal(f.controller.status().lastOutcome, "unknown");
  const lifecycle = [...f.lifecycle];
  await f.controller.list("s");
  assert.deepEqual(f.lifecycle, [...lifecycle, "list"], "discovery cannot replay input or restart the driver");
  assert.deepEqual(f.calls, ["click"], "结果未知的输入不会被自动重放");
  f.controller.control("resume"); await f.controller.observe("s", target); assert.notEqual(f.previews.at(-1), undefined);
  await f.controller.disable(); assert.equal(f.controller.status().owner, undefined);
});

test("late failure belongs to its old generation after stop/reopen", async () => {
  const f = fixture(); await f.controller.enable(); await f.controller.observe("old", target);
  let fail!: () => void;
  f.setAction(async () => { await new Promise<void>((_resolve, reject) => { fail = () => reject(new Error("old connection failed")); }); return { data: {}, images: [] }; });
  const old = f.controller.act("old", { ...target, action: "click", captureId: "c1", x: 1, y: 2 });
  await new Promise(resolve => setImmediate(resolve));
  await f.controller.disable(); await f.controller.enable();
  const reopened = f.controller.status(); fail();
  await assert.rejects(old, /unknown/);
  assert.deepEqual(f.controller.status(), reopened);
  await f.controller.observe("new", target);
  assert.equal(f.controller.status().owner, "new");
});
test("confirmed input preserves completion when verification is interrupted and blocks next input", async () => {
  const f = fixture(); await f.controller.enable(); await f.controller.observe("s", target);
  let release!: () => void; let observedSignal: AbortSignal | undefined;
  f.setObserve(async (_session, _target, signal) => { observedSignal = signal; await new Promise<void>(resolve => { release = resolve; }); return frame(); });
  const action = f.controller.act("s", { ...target, action: "click", captureId: "c1", x: 1, y: 2 });
  await new Promise(resolve => setImmediate(resolve));
  f.controller.control("takeover"); assert.equal(observedSignal?.aborted, true); release();
  const result = await action;
  assert.equal(result.data.status, "completed"); assert.deepEqual(result.data.observation, { available: false, reason: "computer_verification_interrupted: This operation was aborted" });
  assert.equal(result.errorCode, undefined); assert.equal(result.data.doNotRepeat, true); assert.deepEqual(result.images, []);
  assert.equal(f.controller.status().state, "taken-over");
  await assert.rejects(f.controller.act("s", { ...target, action: "click", captureId: "c1", x: 1, y: 2 }), /taken-over/);
});

test("verification refusal does not turn confirmed delivery into an input failure", async () => {
  const f = fixture(); await f.controller.enable(); await f.controller.observe("s", target);
  f.setObserve(async () => ({ data: {}, images: [], errorCode: "capture_generation_mismatch" }));
  const result = await f.controller.act("s", { ...target, action: "click", captureId: "c1", x: 1, y: 2 });
  assert.equal(result.data.status, "completed"); assert.equal(result.errorCode, undefined);
  assert.equal(result.data.doNotRepeat, true); assert.equal(f.controller.status().state, "unknown");
  assert.deepEqual(result.data.observation, { available: false, reason: "capture_generation_mismatch" });
});

function deferred(): { promise: Promise<void>; resolve(): void } {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
async function withTimeout<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<T>((_resolve, reject) => { timer = setTimeout(() => reject(new Error("Controller lifecycle event timed out.")), 500); })]);
  } finally { if (timer !== undefined) clearTimeout(timer); }
}
async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = Date.now() + 500;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("Controller lifecycle event timed out.");
    await new Promise<void>(resolve => setImmediate(resolve));
  }
}

test("approval changes cancel waiting observations before screenshot dispatch", async () => {
  const entered = deferred(); const release = deferred(); let screenshots = 0;
  const driver: ComputerDriver = { start: async () => undefined, stop: async () => undefined,
    list: async () => ({ data: { apps: [] }, images: [] }),
    observe: async () => { screenshots++; return frame(); }, act: async () => ({ data: { effect: "confirmed" }, images: [] }) };
  const controller = new ComputerUseController(driver, { enabled: true, authorize: async () => { entered.resolve(); await release.promise; return "test.notes"; } });
  const request = controller.observe("s", target);
  const rejected = assert.rejects(request, /abort|invalidated/iu);
  await entered.promise;
  controller.authorizationChanged();
  release.resolve(); await rejected;
  assert.equal(screenshots, 0);
});

test("PID reuse cannot deliver an old application's captured input even when both apps are authorized", async () => {
  let appId = "test.notes"; let inputs = 0;
  const driver: ComputerDriver = { start: async () => undefined, stop: async () => undefined,
    list: async () => ({ data: { apps: [] }, images: [] }), observe: async () => frame(),
    act: async () => { inputs++; return { data: { effect: "confirmed" }, images: [] }; } };
  const controller = new ComputerUseController(driver, { enabled: true, authorize: async () => appId });
  await controller.observe("s", target); appId = "test.other";
  await assert.rejects(controller.act("s", { ...target, captureId: "c1", action: "press_key", key: "Enter" }), /capture_app_identity_changed/);
  assert.equal(inputs, 0);
});

test("the preview lights up with activity, times out on its own, and re-arms on the next action", async () => {
  const visible: boolean[] = [];
  const calls: string[] = [];
  const driver: ComputerDriver = {
    start: async () => undefined, stop: async () => undefined,
    list: async () => ({ data: { apps: [] }, images: [] }),
    observe: async () => ({ data: { capture_id: "c1", pid: 1, window_id: 10, screenshot_width: 100, screenshot_height: 100, screenshot_frame_valid: true, elements: [] }, images: [{ mimeType: "image/jpeg", dataBase64: "aGVsbG8=" }] }),
    act: async (...args) => { calls.push(args[1].action); return { data: { effect: "confirmed" }, images: [] }; }
  };
  const controller = new ComputerUseController(driver, {
    enabled: true,
    refreshPreview: async () => undefined,
    setPreviewVisible: shown => visible.push(shown),
    previewIdleMs: 40
  });
  const target = { pid: 1, windowId: "10" };
  try {
    controller.setPreview(true);
    assert.deepEqual(visible, [true], "打开时应当立刻显示");
    assert.equal(controller.status().preview, true);

    await new Promise(resolve => setTimeout(resolve, 90));
    assert.deepEqual(visible, [true, false], "停手后监督窗应自动收起");
    assert.equal(controller.status().preview, true, "自动收起不能改掉用户的开关");

    await controller.observe("s", target);
    await controller.act("s", { ...target, action: "press_key", captureId: "c1", key: "Return" });
    assert.deepEqual(visible, [true, false, true], "新动作应把监督窗重新亮起");

    controller.setPreview(false);
    assert.equal(controller.status().preview, false);
    assert.equal(visible[visible.length - 1], false);
    await new Promise(resolve => setTimeout(resolve, 90));
    const afterClose = visible.length;
    assert.equal(visible[afterClose - 1], false, "关掉之后不该再被定时器翻出来");
  } finally {
    controller.setPreview(false);
  }
});

test("the audit trail records the app, the action arguments without typed text, and why it failed", async () => {
  const f = fixture(); await f.controller.enable();
  await f.controller.observe("s", target);

  await f.controller.act("s", { ...target, action: "press_key", captureId: "c1", key: "Return" });
  await f.controller.act("s", { ...target, action: "type_text", text: "密码 secret", inputMethod: "unicode" });
  const ok = f.controller.audit();
  assert.equal(ok.length, 2, "操作日志默认开启");
  assert.deepEqual(ok[0]?.args, { key: "Return" });
  assert.deepEqual(ok[1]?.args, { text: { length: 9 }, inputMethod: "unicode" }, "输入的文字只记长度");
  assert.equal(JSON.stringify(ok).includes("secret"), false);

  f.setAction(async () => ({ data: { effect: "refused", code: "background_unavailable" }, images: [] }));
  await f.controller.observe("s", target);
  await f.controller.act("s", { ...target, action: "click", captureId: "c1", x: 1, y: 2 });
  const refused = f.controller.audit().at(-1);
  assert.equal(refused?.outcome, "refused");
  assert.equal(refused?.errorCode, "background_unavailable", "失败原因要能直接看出");
});

test("screenshot drag endpoints stay inside the observed frame while screen-space can be negative", async () => {
  const { controller, calls } = fixture(true);
  await controller.observe("s", target);
  const drag = { ...target, captureId: "c1", action: "drag" as const, x1: -1, y1: 0, x2: 10, y2: 10 };
  await assert.rejects(controller.act("s", drag), /capture_coordinates_out_of_bounds/);
  assert.deepEqual(calls, []);
  await assert.rejects(controller.act("s", { ...drag, x1: 0, y2: 80 }), /capture_coordinates_out_of_bounds/);
  await controller.act("s", { ...drag, coordinateSpace: "screen" });
  assert.deepEqual(calls, ["drag"]); await controller.disable();
});

test("结果未知后该窗口的观察仍可用于下一步输入，用户主动暂停仍必须由用户恢复", async () => {
  const f = fixture(true);
  await f.controller.observe("s", target);
  f.setAction(async () => { throw new Error("connection closed"); });
  await assert.rejects(f.controller.act("s", { ...target, action: "click", captureId: "c1", x: 1, y: 2 }), /unknown/);
  assert.equal(f.controller.status().state, "ready");
  f.setAction(async () => ({ data: { effect: "confirmed" }, images: [] }));
  assert.equal((await f.controller.act("s", { ...target, action: "press_key", key: "Return" })).data.status, "completed", "不必重新观察");
  assert.deepEqual(f.calls, ["click", "press_key"], "结果未知的输入不会被自动重放");
  f.controller.control("pause");
  await assert.rejects(f.controller.observe("s", target), /paused/);
  await f.controller.disable();
});
