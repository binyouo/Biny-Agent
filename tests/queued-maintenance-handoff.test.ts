import assert from "node:assert/strict";
import { setImmediate as nextTurn } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import type { AgentSession } from "../src/agent/AgentSession.js";
import type { AgentSessionEvent } from "../src/agent/types.js";
import type { CommandRuntime } from "../src/runtime/CommandRuntime.js";
import { InteractiveAgentRuntime } from "../src/runtime/InteractiveAgentRuntime.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function fixture(t: TestContext, lifecycle?: { capture(): void; close(): void }) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const gates = new Map<string, ReturnType<typeof deferred<void>>>();
  const calls: { input: string; options: Parameters<AgentSession["prompt"]>[1] }[] = [];
  const errors: unknown[] = [];
  const userInputRuns: ({ sessionId: string; runId: string } | undefined)[] = [];
  let sessionId = "session-a";
  let infoError = false;
  let recordingError = false;
  const saving: { gate?: Promise<void> } = {};
  const agent = {
    saveQueuedMessage: async () => { await saving.gate; },
    updateSavedQueuedMessage: async () => {},
    getInfo: () => {
      if (infoError) throw new Error("inert info failure");
      return { workspaceRoot: "/inert", sessionId, sessionFile: "/inert/session.jsonl",
        provider: "inert", modelLabel: "inert", reasoningLabel: "off", modelAlias: "inert", thinking: "off" as const };
    },
    getPermissionMode: () => "ask" as const,
    async *prompt(input, options): AsyncGenerator<AgentSessionEvent> {
      calls.push({ input, options });
      await gates.get(input)?.promise;
      if (options?.abortSignal?.aborted) throw options.abortSignal.reason;
      yield { type: "done", content: "inert", outcome: { status: "completed", stopReason: "model_stop", steps: 1, output: "inert" } };
    },
    contextStatus: async () => ({ loadedInstructions: [], instructionBytes: 0, instructionCapBytes: 0,
      snapshotDirty: false, repoMapDirty: false, repoMapEntries: 0, activePaths: [],
      recentActivity: { paths: [], summaries: [] }, compaction: { summaryPresent: false, compactedMessages: 0 },
      budget: { maxTokens: 100, usedTokens: 0, omitted: [], autoCompacted: false },
      memoryEnabled: false, memoryInjectedSummaries: [] }),
    recordError: (error: unknown) => { errors.push(error); if (recordingError) throw new Error("inert recorder failure"); }
  } satisfies Pick<AgentSession, "getInfo" | "getPermissionMode" | "prompt" | "contextStatus" | "recordError" | "saveQueuedMessage" | "updateSavedQueuedMessage">;
  const commands = {
    agent, refreshSkills: async () => {}, setSubagentParentRunId: () => {}, close: async () => { lifecycle?.close(); },
    captureRunResourceSnapshot: () => { lifecycle?.capture(); },
    setUserInputRun: (run?: { sessionId: string; runId: string }) => { userInputRuns.push(run); }
  } satisfies Pick<CommandRuntime, "refreshSkills" | "setSubagentParentRunId" | "close" | "setUserInputRun" | "captureRunResourceSnapshot"> & { agent: typeof agent };
  const runtime = new InteractiveAgentRuntime(commands as unknown as CommandRuntime);
  const hold = (input: string) => { const gate = deferred<void>(); gates.set(input, gate); return gate; };
  return { runtime, agent, calls, errors, userInputRuns, hold, saving,
    changeSession: () => { sessionId = "session-b"; },
    failInfo: () => { infoError = true; recordingError = true; },
    restoreInfo: () => { infoError = false; recordingError = false; } };
}

type Fixture = ReturnType<typeof fixture>;

test("synchronous close during run admission drains the admitted writer", { timeout: 5_000 }, async t => {
  let closing: Promise<void> | undefined;
  let resourcesClosed = false;
  const f = fixture(t, {
    capture: () => { closing = f.runtime.close(); },
    close: () => { resourcesClosed = true; }
  });
  const writer = f.hold("first");
  const run = f.runtime.submitPrompt("first");
  try {
    await nextTurn();
    assert.equal(resourcesClosed, false, "admission must own completion before callbacks can close the runtime");
    assert.throws(() => f.runtime.submitPrompt("second"), /closed/u);
  } finally {
    writer.resolve();
    await run.completion;
    await closing;
  }
  assert.equal(resourcesClosed, true);
});
for (const mode of ["exclusive", "background"] as const) {
  test(`synchronous close during ${mode} admission drains its writer`, { timeout: 5_000 }, async t => {
    let resourcesClosed = false;
    let closing: Promise<void> | undefined;
    let executionSignal: AbortSignal | undefined;
    const f = fixture(t, { capture: () => {}, close: () => { resourcesClosed = true; } });
    const gate = deferred<void>();
    const unsubscribe = f.runtime.subscribe(({ snapshot }) => {
      if (snapshot.state.kind === "maintenance") closing = f.runtime.close();
    });
    const execute = (signal: AbortSignal) => { executionSignal = signal; return gate.promise; };
    const completion = mode === "exclusive"
      ? f.runtime.runExclusiveOperation("compact", execute)
      : f.runtime.startBackgroundOperation("compact", signal => ({ completion: execute(signal) })).completion;
    try {
      await nextTurn();
      assert.equal(resourcesClosed, false, "maintenance admission must own completion before publishing state");
      assert.equal(executionSignal?.aborted, true, "close must reach the admitted operation's cancellation controller");
    } finally {
      unsubscribe();
      gate.resolve();
      await completion;
      await closing;
    }
    assert.equal(resourcesClosed, true);
  });
}

async function queueAfterRun(f: Fixture) {
  const gate = f.hold("first");
  const run = f.runtime.submitPrompt("first", [], { allowUserInput: true }, undefined, { tools: ["PlanStatus"], skills: "none" });
  const queued = await f.runtime.enqueue("queued");
  gate.resolve();
  await run.completion;
  return queued.messageId;
}

function compact(f: Fixture) {
  const gate = deferred<void>();
  const completion = f.runtime.runExclusiveOperation("compact", async () => await gate.promise);
  const settled = completion.then(() => undefined, (error: unknown) => error);
  return { gate, completion, settled };
}

for (const fail of [false, true]) {
  test(`queue survives ordinary compact ${fail ? "failure" : "success"}`, async (t) => {
    const f = fixture(t);
    await queueAfterRun(f);
    const operation = compact(f);
    t.mock.timers.tick(100);
    await nextTurn();
    assert.deepEqual(f.calls.map((call) => call.input), ["first"]);
    assert.equal(f.runtime.getSnapshot().queuedMessages?.length, 1);
    if (fail) operation.gate.reject(new Error("compact failed")); else operation.gate.resolve();
    await operation.settled;
    await nextTurn();
    assert.deepEqual(f.calls.map((call) => call.input), ["first", "queued"]);
    assert.deepEqual(f.calls[1]?.options?.capabilitySelection, { tools: ["PlanStatus"], skills: "none" });
    assert.equal(f.calls[1]?.options?.emotionAnalysis, false);
    assert.equal(f.errors.length, 0);
    assert.equal(f.userInputRuns.filter((run) => run !== undefined).length, 2);
    await f.runtime.waitForIdle();
    await f.runtime.close();
  });
}

test("waitForIdle includes the retained queue owner and queued run", async (t) => {
  const f = fixture(t);
  await queueAfterRun(f);
  const queued = f.hold("queued");
  const operation = compact(f);
  t.mock.timers.tick(100);
  let idle = false;
  const waiting = f.runtime.waitForIdle().then(() => { idle = true; });
  await nextTurn();
  assert.equal(idle, false);
  operation.gate.resolve();
  await operation.settled;
  await nextTurn();
  assert.equal(f.calls.length, 2);
  assert.equal(idle, false);
  queued.resolve();
  await waiting;
  assert.equal(idle, true);
  await f.runtime.close();
});

test("consecutive compact waits for the latest operation without another timer", async (t) => {
  const f = fixture(t);
  await queueAfterRun(f);
  const first = compact(f);
  const secondGate = deferred<void>();
  let second: Promise<void> | undefined;
  const unsubscribe = f.runtime.subscribe(({ snapshot }) => {
    if (snapshot.state.kind !== "idle") return;
    unsubscribe();
    second = f.runtime.runExclusiveOperation("compact", async () => await secondGate.promise);
  });
  t.mock.timers.tick(100);
  await nextTurn();
  first.gate.resolve();
  await first.settled;
  await nextTurn();
  assert.ok(second);
  assert.equal(f.calls.length, 1);
  secondGate.resolve();
  await second;
  await nextTurn();
  assert.deepEqual(f.calls.map((call) => call.input), ["first", "queued"]);
  await f.runtime.close();
});

test("a newer admitted run invalidates the old owner even after pausing", async (t) => {
  const f = fixture(t);
  await queueAfterRun(f);
  const gate = f.hold("newer");
  const newer = f.runtime.submitPrompt("newer");
  await nextTurn();
  assert.equal(f.runtime.cancelRun(newer.runId, "paused"), true);
  gate.resolve();
  await newer.completion;
  t.mock.timers.tick(100);
  await nextTurn();
  assert.deepEqual(f.calls.map((call) => call.input), ["first", "newer"]);
  assert.equal(f.runtime.getSnapshot().queuedMessages?.length, 1);
  await f.runtime.close();
});

test("a rejected submission does not invalidate the maintenance handoff", async (t) => {
  const f = fixture(t);
  await queueAfterRun(f);
  const operation = compact(f);
  assert.throws(() => f.runtime.submitPrompt("rejected"), /compaction/);
  t.mock.timers.tick(100);
  await nextTurn();
  operation.gate.resolve();
  await operation.settled;
  await nextTurn();
  assert.deepEqual(f.calls.map((call) => call.input), ["first", "queued"]);
  await f.runtime.close();
});

for (const action of ["remove", "close", "session-change", "getInfo-failure"] as const) {
  test(`${action} while the queue owner waits does not send stale input`, async (t) => {
    const f = fixture(t);
    const messageId = await queueAfterRun(f);
    const operation = compact(f);
    t.mock.timers.tick(100);
    await nextTurn();
    let closing: Promise<void> | undefined;
    if (action === "remove") await f.runtime.removeQueuedRunMessage(messageId);
    if (action === "close") closing = f.runtime.close();
    if (action === "session-change") f.changeSession();
    if (action === "getInfo-failure") f.failInfo();
    operation.gate.resolve();
    await operation.settled;
    await nextTurn();
    assert.deepEqual(f.calls.map((call) => call.input), ["first"]);
    assert.equal(f.runtime.getSnapshot().queuedMessages?.length, action === "remove" ? 0 : 1);
    if (action === "getInfo-failure") {
      assert.equal(f.errors.length, 1);
      assert.ok(f.errors[0] instanceof Error);
      assert.equal(f.errors[0].message, "inert info failure");
      f.restoreInfo();
    }
    await f.runtime.waitForIdle();
    await (closing ?? f.runtime.close());
  });
}

test("send-now still admits queued work without ticking the delay", async (t) => {
  const f = fixture(t);
  const gate = f.hold("first");
  const first = f.runtime.submitPrompt("first");
  await f.runtime.enqueue("queued");
  await nextTurn();
  const sending = f.runtime.sendQueuedRunMessagesNow();
  gate.resolve();
  await sending;
  await first.completion;
  await nextTurn();
  assert.deepEqual(f.calls.map((call) => call.input), ["first", "queued"]);
  await f.runtime.waitForIdle();
  await f.runtime.close();
});

test("an old timer neither dispatches nor clears a newer queue owner", async (t) => {
  const f = fixture(t);
  await queueAfterRun(f);
  t.mock.timers.tick(50);
  const newer = f.runtime.submitPrompt("newer", [], undefined, undefined, { tools: ["TaskStatus"], skills: "none" });
  await newer.completion;
  let idle = false;
  const waiting = f.runtime.waitForIdle().then(() => { idle = true; });
  t.mock.timers.tick(50);
  await nextTurn();
  assert.deepEqual(f.calls.map((call) => call.input), ["first", "newer"]);
  assert.equal(idle, false);
  assert.equal(f.runtime.getSnapshot().queuedMessages?.length, 1);
  t.mock.timers.tick(50);
  await nextTurn();
  assert.deepEqual(f.calls.map((call) => call.input), ["first", "newer", "queued"]);
  assert.deepEqual(f.calls[2]?.options?.capabilitySelection, { tools: ["TaskStatus"], skills: "none" });
  await waiting;
  assert.equal(idle, true);
  await f.runtime.close();
});

test("queued messages keep their own options and only merge when the options match", { timeout: 5_000 }, async t => {
  const f = fixture(t);
  const gate = f.hold("first");
  const run = f.runtime.submitPrompt("first", [], undefined, undefined, { tools: ["PlanStatus"], skills: "none" }, undefined, true);
  const read = { promptContext: "from the quick window", capabilitySelection: { tools: ["Read"], skills: "none" as const }, fastMode: false };
  const queued = [];
  for (const [input, options] of [["a", read], ["b", structuredClone(read)], ["c", {}]] as const) {
    queued.push((await f.runtime.enqueue(input, [], undefined, options)).messageId);
  }
  const messages: { messageId: string; queuedMessageIds?: string[] }[] = [];
  f.runtime.subscribe(({ event }) => { if (event?.type === "message.user" && "queuedMessageIds" in event) messages.push(event); });
  gate.resolve();
  await run.completion;
  t.mock.timers.tick(100);
  while (f.calls.length < 2 || f.runtime.getSnapshot().state.kind !== "idle") await nextTurn();
  assert.deepEqual(f.calls.slice(1).map(({ input }) => input), ["a\n\nb"], "不同选项的消息留到下一轮");
  assert.deepEqual(f.runtime.getSnapshot().queuedMessages?.map((message) => message.content), ["c"]);
  t.mock.timers.tick(100);
  await f.runtime.waitForIdle();
  assert.deepEqual(f.calls.slice(1).map(({ input, options }) => [input, options?.promptContext, options?.capabilitySelection, options?.fastMode]), [
    ["a\n\nb", read.promptContext, read.capabilitySelection, false],
    ["c", undefined, { tools: ["Read"], skills: "none" }, false]
  ], "没有指定选项的沿用上一轮");
  assert.deepEqual(messages.map(({ messageId, queuedMessageIds }) => [messageId, queuedMessageIds]), [
    [queued[0], queued.slice(0, 2)], [queued[2], queued.slice(2)]
  ]);
});

test("goals and messages queued behind an unattended turn stay the user's own words", { timeout: 5_000 }, async t => {
  const f = fixture(t);
  const admitted: unknown[] = [], shown: unknown[] = [];
  Object.assign(f.agent, { admitUserMessage: async (input: string, { source }: { source?: string }) => { admitted.push([input, source]); } });
  f.runtime.subscribe(({ event }) => { if (event?.type === "message.user") shown.push([event.content, "source" in event ? event.source : undefined]); });
  const gate = f.hold("scheduled");
  const scheduled = f.runtime.submitPrompt("scheduled", [], { continuationSource: "automation:daily" });
  await f.runtime.enqueue("mine");
  gate.resolve();
  await scheduled.completion;
  t.mock.timers.tick(100);
  await f.runtime.waitForIdle();
  await f.runtime.submitPrompt("objective", [], { continuationSource: "goal:g1:start" }).completion;
  const expected = [["scheduled", "auto"], ["mine", undefined], ["objective", undefined]];
  assert.deepEqual([admitted, shown], [expected, expected]);
  assert.deepEqual(f.calls.map(({ options }) => options?.source), ["auto", "auto", "auto"], "执行档位不变");
});

test("a queued message that cannot be saved is refused instead of kept only in memory", { timeout: 5_000 }, async t => {
  const f = fixture(t);
  const gate = f.hold("first");
  const run = f.runtime.submitPrompt("first");
  f.saving.gate = Promise.reject(new Error("disk full"));
  await assert.rejects(f.runtime.enqueue("queued"), /disk full/u);
  assert.equal(f.runtime.getSnapshot().queuedMessages?.length, 0);
  gate.resolve();
  await run.completion;
  t.mock.timers.tick(100);
  await f.runtime.waitForIdle();
  assert.deepEqual(f.calls.map(({ input }) => input), ["first"]);
});

test("a message already handed to the next turn survives a late save failure", { timeout: 5_000 }, async t => {
  const f = fixture(t);
  const gate = f.hold("first");
  const run = f.runtime.submitPrompt("first");
  const save = deferred<void>();
  f.saving.gate = save.promise;
  const queued = f.runtime.enqueue("queued");
  gate.resolve();
  await run.completion;
  t.mock.timers.tick(100);
  await f.runtime.waitForIdle();
  save.reject(new Error("too late"));
  await queued;
  assert.deepEqual(f.calls.map(({ input }) => input), ["first", "queued"]);
});
