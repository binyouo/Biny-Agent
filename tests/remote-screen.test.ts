import assert from "node:assert/strict";
import { test } from "node:test";
import { createRemoteScreenSession, createRtcInputReader, liveEncoding, remoteScreenInputSchema, ScreenSendWindow, type RemoteRtcHost, type RemoteRtcSignal, type RemoteRtcStream, type RemoteScreenHost, type RemoteScreenInput } from "../src/remote/screen.js";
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

// 200 KiB 的画面：两帧未确认（400 KiB）就超出 256 KiB 的初始窗口。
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
      // 信令可能在 open 返回前就发出。
      emit({ kind: "offer", sdp: "v=0 offer", iceServers: [] });
      return { answer: async sdp => { answers.push(sdp); }, ice: async candidate => { candidates.push(candidate); }, update: async () => {}, close: async () => { closed++; } };
    }
  };
  const { session, state, pushed, frames, settle, step } = harness({ agent: "Safari", rtc });
  assert.deepEqual(await session.start("agent", "original", { audio: true }, { w: 1179, h: 2556 }), { target: "agent", label: "Safari", rtc: true });
  await settle();
  assert.deepEqual(requested, { target: "agent", quality: "original", view: { w: 1179, h: 2556 }, audio: true });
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
  assert.deepEqual(await session.start("agent", "hd", { audio: false }), { target: "agent", label: "Safari", rtc: true });
  await settle();
  assert.deepEqual(pushed.filter(value => value.t === "rtc"), [{ t: "rtc", kind: "state", state: "closed", error: "no capture" }]);
  assert.equal(frames().length, 1);
  await session.close();
});

// 预期按规则手算：短边先受档位上限，再受手机显示像素（不低于 360）限制，整体不超过 3840×2160，差 4% 以内不缩放。
test("live video resolution follows the quality preset, the phone's displayed pixels and the 4K ceiling", () => {
  const mac = { w: 3024, h: 1964 };
  assert.deepEqual(liveEncoding(mac, "original"), { edge: 3024, fps: 30, maxBitrate: 12_000_000, startBitrate: 4_000_000, minBitrate: 1_000_000, preferFramerate: false });
  // 3024 × 1080 / 1964 = 1662.9
  assert.deepEqual(liveEncoding(mac, "hd"), { edge: 1663, fps: 30, maxBitrate: 8_000_000, startBitrate: 4_000_000, minBitrate: 1_000_000, preferFramerate: false });
  // 竖着拿的 iPhone 1179 宽：缩到正好铺满手机的宽度。
  assert.equal(liveEncoding(mac, "original", { w: 1179, h: 2556 }).edge, 1179);
  // 放大三倍后手机要的像素超过原尺寸：回到原尺寸。
  assert.equal(liveEncoding(mac, "original", { w: 3537, h: 7668 }).edge, 3024);
  const fiveK = { w: 5120, h: 2880 };
  assert.equal(liveEncoding(fiveK, "original").edge, 3840, "never above 4K");
  assert.deepEqual(liveEncoding(fiveK, "smooth"), { edge: 1280, fps: 60, maxBitrate: 4_000_000, startBitrate: 4_000_000, minBitrate: 1_000_000, preferFramerate: true });
  assert.equal(liveEncoding({ w: 1920, h: 1080 }, "original", { w: 200, h: 100 }).edge, 640, "the short edge never drops below 360");
  assert.equal(liveEncoding({ w: 1920, h: 1080 }, "original", { w: 1866, h: 1050 }).edge, 1920, "within 4% of the source the picture is not scaled");
});

test("changing quality, size or sound while watching adjusts live video in place without asking the computer again", async () => {
  const opened: Array<{ request: unknown; closed: boolean; updates: unknown[] }> = [];
  const rtc: RemoteRtcHost = {
    open: async (request) => {
      const entry = { request, closed: false, updates: [] as unknown[] };
      opened.push(entry);
      return { answer: async () => {}, ice: async () => {}, update: async next => { entry.updates.push(next); }, close: async () => { entry.closed = true; } } satisfies RemoteRtcStream;
    }
  };
  const { session, calls, settle } = harness({ consent: { allowed: true, always: false }, rtc });
  await session.start("desktop", "hd", { audio: false }, { w: 1179, h: 2556 });
  await settle();
  assert.equal(calls.consent, 1);

  await session.update({ quality: "original" });
  await session.update({ view: { w: 3537, h: 7668 } });
  assert.deepEqual(opened[0]?.updates, [{ quality: "original", view: { w: 1179, h: 2556 } }, { quality: "original", view: { w: 3537, h: 7668 } }]);

  await session.update({ audio: true });
  await settle();
  assert.equal(opened.length, 2, "sound needs a new capture");
  assert.equal(opened[0]?.closed, true);
  assert.deepEqual(opened[1]?.request, { target: "desktop", quality: "original", view: { w: 3537, h: 7668 }, audio: true });
  assert.equal(calls.consent, 1, "the computer is not asked again");
  assert.equal(session.target, "desktop");
  await session.close();
  await assert.rejects(session.update({ quality: "smooth" }), /已经结束/u);
});

test("phone input runs in order, keeps only the latest queued move and merges queued scrolls", async () => {
  const { session, calls } = harness({ always: true });
  await session.start("desktop");
  // 同一拍里到达的操作：第一条在电脑上执行时，其余的在它后面排队。
  const sent = [
    session.input({ kind: "down", x: 0.1, y: 0.1 }),
    session.input({ kind: "move", x: 0.2, y: 0.2 }),
    session.input({ kind: "move", x: 0.3, y: 0.3 }),
    session.input({ kind: "move", x: 0.4, y: 0.4 }),
    session.input({ kind: "up", x: 0.4, y: 0.4 }),
    session.input({ kind: "scroll", x: 0.5, y: 0.5, dx: 0, dy: 10 }),
    session.input({ kind: "scroll", x: 0.6, y: 0.6, dx: 2, dy: 5 })
  ];
  await Promise.all(sent);
  assert.deepEqual(calls.inputs, [
    { kind: "down", x: 0.1, y: 0.1 },
    { kind: "move", x: 0.4, y: 0.4 },
    { kind: "up", x: 0.4, y: 0.4 },
    { kind: "scroll", x: 0.6, y: 0.6, dx: 2, dy: 15 }
  ]);
  await session.close();
});

test("a mouse press and release carry the click count so a double click from a real mouse is a double click", () => {
  assert.equal(remoteScreenInputSchema.safeParse({ kind: "down", x: 0.5, y: 0.5, clicks: 2 }).success, true);
  assert.equal(remoteScreenInputSchema.safeParse({ kind: "up", x: 0.5, y: 0.5, button: "left", clicks: 3 }).success, true);
  assert.equal(remoteScreenInputSchema.safeParse({ kind: "down", x: 0.5, y: 0.5, clicks: 4 }).success, false);
  assert.equal(remoteScreenInputSchema.safeParse({ kind: "up", x: 0.5, y: 0.5, clicks: 0 }).success, false);
});

test("a button still held when the session ends is released on the computer", async () => {
  const { session, calls } = harness({ always: true });
  await session.start("desktop");
  await session.input({ kind: "down", x: 0.2, y: 0.3, button: "left" });
  await session.input({ kind: "move", x: 0.6, y: 0.7 });
  await session.stop();
  assert.deepEqual(calls.inputs.at(-1), { kind: "up", x: 0.6, y: 0.7, button: "left" });

  await session.start("desktop");
  await session.input({ kind: "down", x: 0.2, y: 0.3 });
  await session.input({ kind: "up", x: 0.2, y: 0.3 });
  const count = calls.inputs.length;
  await session.close();
  assert.equal(calls.inputs.length, count, "nothing extra after the button was released");
});

test("input over the live video data channel gets the same checks, and failures come back as one notice", async () => {
  let deliver!: (event: unknown) => void;
  const rtc: RemoteRtcHost = {
    open: async (_request, _signal, input) => {
      deliver = input;
      return { answer: async () => {}, ice: async () => {}, update: async () => {}, close: async () => {} };
    }
  };
  const { session, state, calls, pushed, settle } = harness({ always: true, rtc });
  await session.start("desktop", "hd", { audio: false });
  await settle();
  deliver({ kind: "click", x: 0.5, y: 0.5, button: "right" });
  deliver({ kind: "click", x: 2, y: 0.5 });
  deliver({ kind: "shell", command: "rm" });
  await settle();
  assert.deepEqual(calls.inputs, [{ kind: "click", x: 0.5, y: 0.5, button: "right" }], "malformed events are dropped");

  state.localActive = true;
  deliver({ kind: "text", text: "a" });
  deliver({ kind: "text", text: "b" });
  await settle();
  assert.deepEqual(pushed.filter(value => value.t === "screen.notice"), [{ t: "screen.notice", message: "电脑这边有人正在使用，手机操作已暂停。" }]);
  assert.equal(calls.inputs.length, 1);
  await session.close();

  const agent = harness({ agent: "Safari", rtc });
  await agent.session.start("agent", "hd", { audio: false });
  await agent.settle();
  deliver({ kind: "click", x: 0.5, y: 0.5 });
  await agent.settle();
  assert.deepEqual(agent.calls.inputs, [], "watching Biny's window never accepts input");
  await agent.session.close();
});

test("the data channel reader drops late pointer moves and anything that is not an operation", () => {
  const events: unknown[] = [];
  const read = createRtcInputReader(event => events.push(event));
  read("motion", JSON.stringify({ seq: 2, event: { kind: "move", x: 0.2, y: 0.2 } }));
  read("motion", JSON.stringify({ seq: 1, event: { kind: "move", x: 0.1, y: 0.1 } }));
  read("motion", JSON.stringify({ event: { kind: "move", x: 0.3, y: 0.3 } }));
  read("input", JSON.stringify({ event: { kind: "click", x: 0.5, y: 0.5 } }));
  read("input", "not json");
  read("other", JSON.stringify({ event: { kind: "click", x: 0.5, y: 0.5 } }));
  read("input", "x".repeat(120_001));
  assert.deepEqual(events, [{ kind: "move", x: 0.2, y: 0.2 }, { kind: "click", x: 0.5, y: 0.5 }]);
});

test("the display stays awake while any phone is watching, even when withdrawing the indicator fails", async () => {
  const awake: boolean[] = [];
  let failRemoval = false;
  const host = createDesktopRemoteScreenHost({
    daemonCommand: async (_cmd, args) => {
      if (failRemoval && !args?.text) throw new Error("helper_disconnected");
      return { data: { stop_epoch: 0 }, images: [] };
    },
    capturePreview: async () => ({ data: {}, images: [] })
  }, () => undefined, on => awake.push(on));
  await host.indicator("a", "watching");
  await host.indicator("b", "controlling");
  await host.indicator("a", undefined);
  assert.deepEqual(awake, [true]);
  failRemoval = true;
  await assert.rejects(host.indicator("b", undefined));
  assert.deepEqual(awake, [true, false]);
});

test("a phone that starts watching while another stops keeps the display awake", async () => {
  const awake: boolean[] = [];
  let releaseStart: (() => void) | undefined;
  const host = createDesktopRemoteScreenHost({
    daemonCommand: async (_cmd, args) => {
      if (args?.key === "a" && args.text) await new Promise<void>(resolve => { releaseStart = resolve; });
      return { data: { stop_epoch: 0 }, images: [] };
    },
    capturePreview: async () => ({ data: {}, images: [] })
  }, () => undefined, on => awake.push(on));
  await host.indicator("b", "watching");
  const starting = host.indicator("a", "watching");
  await host.indicator("b", undefined);
  releaseStart!();
  await starting;
  assert.deepEqual(awake, [true, false, true], "the display is kept awake again once the second phone is watching");
});
