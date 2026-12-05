import assert from "node:assert/strict";
import { test } from "node:test";
import { createRemoteScreenSession, ScreenSendWindow, type RemoteRtcHost, type RemoteRtcSignal, type RemoteScreenHost, type RemoteScreenInput } from "../src/remote/screen.js";
import { createDesktopRemoteScreenHost } from "../src/desktop/electron/main/remoteScreenHost.js";

test("closing a peer during indicator registration withdraws the indicator without starting capture", async () => {
  const registering = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const shown = new Set<string>();
  let captures = 0;
  const host: RemoteScreenHost = {
    agentWindow: () => ({ label: "Fixture" }),
    capture: async () => { captures++; return undefined; },
    requestControl: async () => ({ allowed: false, always: false }),
    status: async () => ({ stopEpoch: 0, localActive: false }),
    input: async () => {},
    indicator: async (key, text) => {
      if (text) { registering.resolve(); await finish.promise; shown.add(key); }
      else shown.delete(key);
      return { stopEpoch: 0 };
    }
  };
  const session = createRemoteScreenSession(host, { name: "Fixture", controlAlwaysAllowed: () => false, rememberControl() {} }, () => {});
  const starting = session.start("agent");
  await registering.promise;
  const closing = session.close();
  finish.resolve();
  await assert.rejects(starting, /replaced/);
  await closing;
  assert.equal(session.target, undefined);
  assert.equal(captures, 0);
  assert.equal(shown.size, 0);
});

test("a busy native screenshot skips one frame and leaves the remote screen active", async () => {
  let attempts = 0;
  const emitted: unknown[] = [];
  const timers: Array<() => void> = [];
  const host = createDesktopRemoteScreenHost({
    daemonCommand: async () => ({ data: { stop_epoch: 0, local_active: false }, images: [] }),
    capturePreview: async () => {
      if (++attempts === 1) throw new Error("capture_busy: previous screenshot is still running");
      return { data: { width: 1, height: 1 }, images: [{ mimeType: "image/jpeg", dataBase64: "/9j/2Q==" }] };
    }
  }, () => ({ pid: 42, windowId: "900", label: "Fixture" }));
  const session = createRemoteScreenSession(host, { name: "Fixture", controlAlwaysAllowed: () => false, rememberControl() {} }, value => emitted.push(value), {
    setTimer: callback => { timers.push(callback); return () => {}; }
  });
  try {
    await session.start("agent");
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(emitted, []);
    assert.equal(session.target, "agent");
    timers.shift()!();
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(attempts, 2);
    assert.deepEqual(emitted.map(value => (value as { t: string }).t), ["screen"]);
  } finally { await session.close(); }
});

function harness(options: { agent?: string; consent?: { allowed: boolean; always: boolean; timedOut?: boolean }; always?: boolean; rtc?: RemoteRtcHost } = {}) {
  let time = 0;
  const timers: Array<() => void> = [];
  const pushed: Array<Record<string, unknown>> = [];
  const calls = { consent: 0, remembered: 0, inputs: [] as RemoteScreenInput[], indicators: [] as Array<[string, string | undefined]> };
  const state = { image: "frame-a", stopEpoch: 0, localActive: false, agent: options.agent as string | undefined, always: options.always ?? false };
  const host: RemoteScreenHost = {
    agentWindow: () => state.agent ? { label: state.agent } : undefined,
    capture: async (target) => target === "agent" && !state.agent ? undefined
      : { image: { mimeType: "image/jpeg", dataBase64: state.image }, width: 1280, height: 800, label: target === "agent" ? state.agent! : "整个桌面" },
    requestControl: async () => { calls.consent += 1; return options.consent ?? { allowed: false, always: false }; },
    indicator: async (key, text) => { calls.indicators.push([key, text]); return { stopEpoch: state.stopEpoch }; },
    status: async () => ({ stopEpoch: state.stopEpoch, localActive: state.localActive }),
    input: async (event) => { calls.inputs.push(event); },
    rtc: options.rtc
  };
  const session = createRemoteScreenSession(host, {
    name: "think 的 iPhone",
    controlAlwaysAllowed: () => state.always,
    rememberControl: () => { calls.remembered += 1; state.always = true; }
  }, value => { pushed.push(value as Record<string, unknown>); }, {
    now: () => time,
    setTimer: (callback) => { timers.push(callback); return () => { const index = timers.indexOf(callback); if (index >= 0) timers.splice(index, 1); }; }
  });
  const settle = async (): Promise<void> => { for (let i = 0; i < 10; i++) await new Promise(resolve => setImmediate(resolve)); };
  const step = async (ms = 400): Promise<void> => { time += ms; const due = timers.splice(0); for (const callback of due) callback(); await settle(); };
  const frames = () => pushed.filter(value => value.t === "screen");
  return { session, state, calls, pushed, frames, settle, step };
}

test("watching Biny's window needs Biny to be operating one", async () => {
  const { session, calls } = harness();
  await assert.rejects(session.start("agent"), /没有在操作电脑上的窗口/u);
  assert.deepEqual(calls.indicators, []);
});

const picture = (fill: number): string => Buffer.alloc(200 * 1024, fill).toString("base64");

test("agent window frames are sent as raw JPEG bytes only when they change, and wait while unconfirmed bytes fill the window", async () => {
  const { session, state, calls, frames, settle, step } = harness({ agent: "Safari" });
  state.image = picture(1);
  assert.deepEqual(await session.start("agent"), { target: "agent", label: "Safari" });
  await settle();
  assert.deepEqual(calls.indicators.map(([, text]) => text), ["「think 的 iPhone」正在看 Biny 操作的 Safari 窗口"]);
  assert.ok(calls.indicators[0]?.[0]);
  assert.deepEqual(frames().map(frame => [frame.seq, frame.target, frame.label, frame.image]), [[1, "agent", "Safari", { mimeType: "image/jpeg" }]]);
  assert.deepEqual(frames()[0]?.b, Buffer.alloc(200 * 1024, 1), "the picture travels as bytes, not base64");
  await step();
  assert.equal(frames().length, 1, "an unchanged picture is not sent again");
  state.image = picture(2); await step();
  state.image = picture(3); await step();
  assert.equal(frames().length, 2, "a third frame waits while 400 KiB are unconfirmed");
  session.ack(1);
  await step();
  assert.deepEqual(frames().map(frame => frame.seq), [1, 2, 3]);
  await assert.rejects(session.input({ kind: "click", x: 0.5, y: 0.5 }), /只有在远程控制整台电脑时/u);
  assert.deepEqual(calls.inputs, []);
});

test("the send window grows only when it was full and round trips stay near the minimum, and shrinks when they slow down", () => {
  let time = 0;
  const window = new ScreenSendWindow(() => time);
  assert.equal(window.bytes, 256 * 1024);
  window.onSent(256 * 1024);
  assert.equal(window.hasRoom(), false);
  time = 50;
  window.onAck(256 * 1024);
  assert.equal(window.bytes, 384 * 1024, "a full window acknowledged at the minimum round trip grows by half");
  window.onSent(100 * 1024);
  time = 100;
  window.onAck(100 * 1024);
  assert.equal(window.bytes, 384 * 1024, "a window that was never full does not grow");
  window.onSent(100 * 1024);
  time = 400;
  window.onAck(100 * 1024);
  assert.equal(window.bytes, 275_251, "a round trip beyond twice the minimum plus 50 ms shrinks to 70 %");
  window.onSent(100 * 1024);
  time = 800;
  window.onAck(100 * 1024);
  assert.equal(window.bytes, 256 * 1024, "never below 256 KiB");
});

test("controlling the whole computer asks on the computer unless this phone is always allowed", async () => {
  const denied = harness({ consent: { allowed: false, always: false } });
  await assert.rejects(denied.session.start("desktop"), /拒绝了这次远程控制/u);
  assert.equal(denied.calls.consent, 1);
  assert.deepEqual(denied.calls.indicators, [], "nothing is shown or captured after a refusal");
  assert.equal(denied.frames().length, 0);

  const timedOut = harness({ consent: { allowed: false, always: false, timedOut: true } });
  await assert.rejects(timedOut.session.start("desktop"), /30 秒内没有人处理/u);

  const allowed = harness({ consent: { allowed: true, always: true } });
  await allowed.session.start("desktop");
  await allowed.settle();
  assert.equal(allowed.calls.remembered, 1);
  assert.equal(allowed.frames()[0]?.label, "整个桌面");
  const indicator = allowed.calls.indicators.at(-1);
  assert.ok(indicator?.[0]);
  assert.equal(indicator[1], "「think 的 iPhone」正在控制这台电脑");
  await allowed.session.input({ kind: "click", x: 0.25, y: 0.75, clicks: 2 });
  assert.deepEqual(allowed.calls.inputs, [{ kind: "click", x: 0.25, y: 0.75, clicks: 2 }]);
  await allowed.session.stop();
  assert.deepEqual(allowed.calls.indicators.at(-1), [indicator[0], undefined]);
  await allowed.session.start("desktop");
  assert.notEqual(allowed.calls.indicators.at(-1)?.[0], indicator[0]);
  assert.equal(allowed.calls.consent, 1, "an always-allowed phone is not asked again");
});

test("local use on the computer pauses phone input", async () => {
  const { session, state, calls } = harness({ always: true });
  await session.start("desktop");
  state.localActive = true;
  await assert.rejects(session.input({ kind: "text", text: "hi" }), /有人正在使用/u);
  assert.deepEqual(calls.inputs, []);
});

test("the session ends when stopped on the computer, when the phone stops confirming, and on close", async () => {
  const stopped = harness({ agent: "Safari" });
  await stopped.session.start("agent");
  await stopped.settle();
  stopped.state.stopEpoch = 1;
  await stopped.step();
  assert.deepEqual(stopped.pushed.at(-1), { t: "screen.end", reason: "stopped_on_computer" });
  assert.deepEqual(stopped.calls.indicators.at(-1), [stopped.calls.indicators[0]![0], undefined]);

  const idle = harness({ agent: "Safari" });
  await idle.session.start("agent");
  await idle.settle();
  await idle.step(61_000);
  assert.deepEqual(idle.pushed.at(-1), { t: "screen.end", reason: "phone_inactive" });

  const gone = harness({ agent: "Safari" });
  await gone.session.start("agent");
  await gone.settle();
  gone.state.agent = undefined;
  await gone.step();
  assert.deepEqual(gone.pushed.at(-1), { t: "screen.end", reason: "agent_window_gone" });

  const closing = harness({ agent: "Safari" });
  await closing.session.start("agent");
  await closing.session.close();
  assert.deepEqual(closing.calls.indicators.at(-1), [closing.calls.indicators[0]![0], undefined]);
  assert.ok(!closing.pushed.some(value => value.t === "screen.end"), "a closed channel gets no message");
});

test("live video is offered alongside frames, replaces them once connected, and frames resume when it fails", async () => {
  let signal!: (value: RemoteRtcSignal) => void;
  let requested: unknown;
  const answers: string[] = [];
  const candidates: unknown[] = [];
  let closed = 0;
  const rtc: RemoteRtcHost = {
    open: async (request, emit) => {
      requested = request;
      signal = emit;
      emit({ kind: "offer", sdp: "v=0 offer", iceServers: [] });
      return { answer: async sdp => { answers.push(sdp); }, ice: async candidate => { candidates.push(candidate); }, close: async () => { closed++; } };
    }
  };
  const { session, state, pushed, frames, settle, step } = harness({ agent: "Safari", rtc });
  assert.deepEqual(await session.start("agent", "high", { audio: true }), { target: "agent", label: "Safari", rtc: true });
  await settle();
  assert.deepEqual(requested, { target: "agent", quality: "high", audio: true });
  assert.deepEqual(pushed.filter(value => value.t === "rtc"), [{ t: "rtc", kind: "offer", sdp: "v=0 offer", iceServers: [] }], "the offer reaches the phone");
  assert.equal(frames().length, 1, "frames are sent while live video is still connecting");

  await session.rtcAnswer("v=0 answer");
  await session.rtcCandidate({ candidate: "candidate:1 1 udp 1 192.168.1.5 50000 typ host", sdpMid: "0", sdpMLineIndex: 0 });
  assert.deepEqual(answers, ["v=0 answer"]);
  assert.equal(candidates.length, 1);

  signal({ kind: "state", state: "connected" });
  state.image = "frame-b";
  await step();
  await step(60_000);
  assert.equal(frames().length, 1, "no frames while live video is connected, and the connection counts as the phone still watching");
  assert.equal(session.target, "agent");

  signal({ kind: "state", state: "failed", error: "ICE failed" });
  await settle();
  assert.deepEqual(pushed.filter(value => value.t === "rtc").at(-1), { t: "rtc", kind: "state", state: "closed", error: "ICE failed" });
  assert.equal(closed, 1, "the failed stream is released");
  await step();
  assert.equal(frames().length, 2, "frames resume after live video fails");
  await assert.rejects(session.rtcAnswer("late"), /已经结束/u);

  await session.close();
});

test("a host that cannot start live video leaves the phone on frames", async () => {
  const rtc: RemoteRtcHost = { open: async () => { throw new Error("no capture"); } };
  const { session, pushed, frames, settle } = harness({ agent: "Safari", rtc });
  assert.deepEqual(await session.start("agent", "balanced", { audio: false }), { target: "agent", label: "Safari", rtc: true });
  await settle();
  assert.deepEqual(pushed.filter(value => value.t === "rtc"), [{ t: "rtc", kind: "state", state: "closed", error: "no capture" }]);
  assert.equal(frames().length, 1);
  await session.close();
});
