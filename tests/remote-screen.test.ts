import assert from "node:assert/strict";
import { test } from "node:test";
import { createRemoteScreenSession, type RemoteScreenHost, type RemoteScreenInput } from "../src/remote/screen.js";

function harness(options: { agent?: string; consent?: { allowed: boolean; always: boolean; timedOut?: boolean }; always?: boolean } = {}) {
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
    input: async (event) => { calls.inputs.push(event); }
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
  // 推进一拍：触发当前排队的计时器，等它取完帧并排好下一拍。
  const step = async (ms = 400): Promise<void> => { time += ms; const due = timers.splice(0); for (const callback of due) callback(); await settle(); };
  const frames = () => pushed.filter(value => value.t === "screen");
  return { session, state, calls, pushed, frames, settle, step };
}

test("watching Biny's window needs Biny to be operating one", async () => {
  const { session, calls } = harness();
  await assert.rejects(session.start("agent"), /没有在操作电脑上的窗口/u);
  assert.deepEqual(calls.indicators, []);
});

test("agent window frames are sent only when they change and at most two wait for the phone", async () => {
  const { session, state, calls, frames, settle, step } = harness({ agent: "Safari" });
  assert.deepEqual(await session.start("agent"), { target: "agent", label: "Safari" });
  await settle();
  assert.deepEqual(calls.indicators, [["think 的 iPhone#1", "「think 的 iPhone」正在看 Biny 操作的 Safari 窗口"]]);
  assert.deepEqual(frames().map(frame => [frame.seq, frame.target, frame.label, frame.dataBase64 ?? (frame.image as { dataBase64: string }).dataBase64]), [[1, "agent", "Safari", "frame-a"]]);
  await step();
  assert.equal(frames().length, 1, "an unchanged picture is not sent again");
  state.image = "frame-b"; await step();
  state.image = "frame-c"; await step();
  assert.equal(frames().length, 2, "a third frame waits until the phone confirms one");
  session.ack(1);
  await step();
  assert.deepEqual(frames().map(frame => frame.seq), [1, 2, 3]);
  await assert.rejects(session.input({ kind: "click", x: 0.5, y: 0.5 }), /只有在远程控制整台电脑时/u);
  assert.deepEqual(calls.inputs, []);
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
  assert.deepEqual(allowed.calls.indicators.at(-1), ["think 的 iPhone#1", "「think 的 iPhone」正在控制这台电脑"]);
  await allowed.session.input({ kind: "click", x: 0.25, y: 0.75, clicks: 2 });
  assert.deepEqual(allowed.calls.inputs, [{ kind: "click", x: 0.25, y: 0.75, clicks: 2 }]);
  await allowed.session.stop();
  await allowed.session.start("desktop");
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
  assert.deepEqual(stopped.calls.indicators.at(-1), ["think 的 iPhone#1", undefined]);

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
  assert.deepEqual(closing.calls.indicators.at(-1), ["think 的 iPhone#1", undefined]);
  assert.ok(!closing.pushed.some(value => value.t === "screen.end"), "a closed channel gets no message");
});
