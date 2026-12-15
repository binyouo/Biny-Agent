import assert from "node:assert/strict";
import { test } from "node:test";
import { createHostTestStores } from "./helpers/hostStores.js";

const base = {
  name: "日报",
  triggerType: "cron" as const,
  schedule: { cron: "0 9 * * *", timezone: "Asia/Shanghai" },
  executionTemplate: { prompt: "写日报" }
};

test("editing an automation changes its plan while keeping its identity and past runs", async () => {
  const { automationStore: store } = await createHostTestStores();
  store.create({ automationId: "daily", ...base });
  const forced = store.forceFire("daily");
  store.completeFire(store.claimFire(forced.fireId)!.fireId, "run-1");
  const stale = store.forceFire("daily", "2099-01-01T00:00:00.000Z");

  const updated = store.update("daily", { ...base, name: "晚报", schedule: { cron: "0 21 * * *", timezone: "Asia/Shanghai" }, executionTemplate: { prompt: "写晚报", sessionId: "s1" } });
  assert.equal(updated.automationId, "daily");
  assert.equal(updated.name, "晚报");
  assert.equal(updated.status, "active");
  assert.equal(updated.schedule.cron, "0 21 * * *");
  assert.deepEqual(updated.executionTemplate, { prompt: "写晚报", sessionId: "s1" });
  // 21:00 上海时间 = 13:00 UTC。
  assert.match(updated.nextFireAt ?? "", /T13:00:00\.000Z$/u);
  const fires = store.listPending("daily");
  assert.deepEqual(fires.map(fire => fire.fireId), [forced.fireId], "the completed run stays; the unclaimed fire from the old plan is dropped");
  assert.equal(fires.some(fire => fire.fireId === stale.fireId), false);

  // 再次修改（内容不同）不会与之前的身份事件冲突。
  assert.equal(store.update("daily", { ...base, name: "早报" }).name, "早报");
});

test("editing a paused automation keeps it paused and resuming uses the new plan", async () => {
  const { automationStore: store } = await createHostTestStores();
  store.create({ automationId: "daily", ...base });
  store.pause("daily");
  const updated = store.update("daily", { ...base, schedule: { cron: "30 7 * * *", timezone: "UTC" } });
  assert.equal(updated.status, "paused");
  assert.equal(updated.nextFireAt, undefined);
  const resumed = store.resume("daily");
  assert.equal(resumed.status, "active");
  assert.match(resumed.nextFireAt ?? "", /T07:30:00\.000Z$/u);
});

test("an invalid edit is rejected and leaves the automation unchanged", async () => {
  const { automationStore: store } = await createHostTestStores();
  store.create({ automationId: "daily", ...base });
  assert.throws(() => store.update("daily", { ...base, schedule: { cron: "not a cron" } }));
  assert.equal(store.get("daily")?.schedule.cron, "0 9 * * *");
  assert.throws(() => store.update("missing", base), /does not exist/u);
});

test("调整时间和移动会话都保留任务的结束条件", async () => {
  const { automationStore: store } = await createHostTestStores();
  const limits = { maxFires: 3, expiresAt: "2099-01-01T00:00:00Z" };
  store.create({ automationId: "bounded", ...base, ...limits });
  for (const change of [{ schedule: { cron: "30 7 * * *" } }, { executionTemplate: { prompt: "写日报", sessionId: "s1" } }]) {
    const next = store.update("bounded", { ...base, ...change });
    assert.deepEqual({ maxFires: next.maxFires, expiresAt: next.expiresAt }, limits);
  }
});

test("任务在达标后删除自己，仍交回本次结论", async () => {
  const { AutomationScheduler } = await import("../src/runtime/AutomationScheduler.js");
  const { automationStore: store } = await createHostTestStores();
  store.create({ automationId: "price", ...base });
  const results: string[] = [];
  const runtime = {
    getSnapshot: () => ({ info: { sessionId: "price-run" }, state: { kind: "idle" } }),
    submitPrompt: () => ({ runId: "r1", completion: Promise.resolve().then(() => {
      store.delete("price");
      return { status: "completed", output: "价格已经低于目标" };
    }) })
  } as unknown as import("../src/runtime/InteractiveAgentRuntime.js").InteractiveRuntimeHandle;
  const scheduler = new AutomationScheduler({
    getStore: () => store, getRuntime: () => runtime, createFreshRuntime: async () => runtime,
    onIsolatedRunFinished: async (_automation, _fire, outcome) => { results.push(outcome.output); }
  });
  try {
    assert.equal((await scheduler.runNow("price")).status, "completed");
    assert.deepEqual(results, ["价格已经低于目标"]);
    assert.equal(store.get("price"), undefined);
  } finally { scheduler.stop(); }
});

test("个人例行任务等待审批时暂停执行计时，进度事件不会续期", async t => {
  const { AutomationScheduler, approvalTimeoutMessage } = await import("../src/runtime/AutomationScheduler.js");
  const { automationStore: store } = await createHostTestStores();
  store.create({ automationId: "wait", ...base });
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.now() });
  const started = Promise.withResolvers<void>();
  const finished = Promise.withResolvers<{ status: "cancelled" }>();
  let update = () => {};
  let submitted = false;
  let cancelled = false;
  const runtime = {
    getSnapshot: () => ({ info: { sessionId: "waiting" }, state: submitted
      ? { kind: "runs", pendingPermission: { requestId: "approval" } } : { kind: "idle" } }),
    subscribe: (listener: () => void) => { update = listener; started.resolve(); return () => {}; },
    submitPrompt: () => { submitted = true; return { runId: "wait-run", completion: finished.promise }; },
    cancelRun: () => { cancelled = true; finished.resolve({ status: "cancelled" }); return true; }
  } as unknown as import("../src/runtime/InteractiveAgentRuntime.js").InteractiveRuntimeHandle;
  const scheduler = new AutomationScheduler({
    getStore: () => store, getRuntime: () => runtime, createFreshRuntime: async () => runtime,
    prepareIsolatedRun: async () => ({ approvalTimeoutMs: 86_400_000 })
  });
  try {
    const fire = scheduler.runNow("wait");
    await started.promise;
    t.mock.timers.tick(86_399_999);
    update();
    await Promise.resolve();
    assert.equal(cancelled, false);
    t.mock.timers.tick(1);
    assert.equal((await fire).error, approvalTimeoutMessage);
    assert.equal(cancelled, true);
  } finally { scheduler.stop(); }
});

test("改名或改绑对话不推迟下次触发，也不丢掉已排队的运行", async t => {
  const { automationStore: store } = await createHostTestStores();
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2030, 0, 1) });
  const plan = { ...base, triggerType: "interval" as const, schedule: { intervalMs: 90_000, jitterMs: 350 } };
  const created = store.create(plan);
  const queued = store.forceFire(created.automationId);
  t.mock.timers.tick(45_000);
  const updated = store.update(created.automationId, {
    ...plan, name: "晚报", schedule: { jitterMs: 350, intervalMs: 90_000 },
    executionTemplate: { prompt: "写晚报", sessionId: "other" }
  });
  assert.equal(updated.nextFireAt, created.nextFireAt);
  assert.deepEqual(store.getFire(queued.fireId), queued);
});

test("一次性任务执行后改名不会再次触发", async t => {
  const { automationStore: store } = await createHostTestStores();
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2030, 0, 1) });
  const plan = { ...base, triggerType: "once" as const, schedule: {} };
  const created = store.create(plan);
  const [first] = store.claimDue();
  store.completeFire(store.claimFire(first!.fireId)!.fireId, "run");
  t.mock.timers.tick(1_000);
  store.update(created.automationId, { ...plan, name: "已执行" });
  assert.deepEqual(store.claimDue(), []);
  assert.equal(store.listPending(created.automationId).length, 1);
});

test("改期后旧计划的延后运行不会提前执行，已提交的运行仍可完成", async () => {
  const { automationStore: store } = await createHostTestStores();
  const { automationId } = store.create(base);
  const busy = store.forceFire(automationId, "2020-01-01T00:00:00Z");
  const submitted = store.forceFire(automationId, "2020-01-02T00:00:00Z");
  store.claimFire(busy.fireId);
  store.deferFire(busy.fireId, new Date(0));
  store.claimFire(submitted.fireId);
  store.bindFireRun(submitted.fireId, "run");
  store.update(automationId, { ...base, triggerType: "once", schedule: { at: "2099-01-01T00:00:00Z" } });
  assert.deepEqual(store.claimDue(), []);
  assert.equal(store.completeFire(submitted.fireId, "run").status, "completed");
});

for (const reschedule of [false, true]) {
  test(`会话准备期间${reschedule ? "改期" : "改绑"}，不得向旧会话发送过时指令`, async t => {
    const { AutomationScheduler } = await import("../src/runtime/AutomationScheduler.js");
    const { automationStore: store } = await createHostTestStores();
    t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2030, 0, 1) });
    const plan = { ...base, triggerType: "once" as const, schedule: {}, executionTemplate: { prompt: "old", sessionId: "a" } };
    const { automationId } = store.create(plan);
    const sent: string[] = [];
    const runtime = (sessionId: string) => ({
      getSnapshot: () => ({ info: { sessionId }, state: { kind: "idle" } }),
      submitPrompt: (prompt: string) => {
        sent.push(sessionId + "/" + prompt);
        return { runId: "run", completion: Promise.resolve({ status: "completed" }) };
      }
    }) as unknown as import("../src/runtime/InteractiveAgentRuntime.js").InteractiveRuntimeHandle;
    const scheduler = new AutomationScheduler({
      getStore: () => store, getRuntime: () => runtime("primary"),
      createFreshRuntime: async id => runtime(id!)
    });
    t.after(() => scheduler.stop());
    const pending = scheduler.tick();
    assert.equal(store.listPending(automationId)[0]?.status, "running");
    store.update(automationId, { ...plan, schedule: reschedule ? { at: "2099-01-01T00:00:00Z" } : {},
      executionTemplate: { prompt: "new", sessionId: "b" } });
    await pending;
    assert.deepEqual(sent, []);
    t.mock.timers.tick(60_000);
    await scheduler.tick();
    assert.deepEqual(sent, reschedule ? [] : ["b/new"]);
    assert.equal(store.listPending(automationId).some(fire => fire.status === "running"), false);
  });
}

test("内存中仍排队的旧触发在改期后不能再领取，也不会打断调度", async () => {
  const { automationStore: store } = await createHostTestStores();
  const { automationId } = store.create(base);
  const queued = store.forceFire(automationId);
  store.update(automationId, { ...base, schedule: { cron: "30 7 * * *" } });
  assert.equal(store.claimFire(queued.fireId), undefined);
});

test("同一毫秒的两次手动执行不冲突，也不占用一次性任务的计划时间", async t => {
  const { automationStore: store } = await createHostTestStores();
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2030, 0, 1) });
  const { automationId, nextFireAt } = store.create({ ...base, triggerType: "once", schedule: {} });
  for (const run of ["one", "two"]) {
    const manual = store.forceFire(automationId);
    store.completeFire(store.claimFire(manual.fireId)!.fireId, run);
  }
  const due = store.claimDue();
  assert.deepEqual(due.map(fire => [fire.status, fire.scheduledAt]), [["pending", nextFireAt]]);
  assert.equal(store.listPending(automationId).length, 3);
});

test("立即运行在提交前被改期撤销，不返回不存在的待执行记录", async t => {
  const { AutomationScheduler } = await import("../src/runtime/AutomationScheduler.js");
  const { automationStore: store } = await createHostTestStores();
  const { automationId } = store.create(base);
  const runtime = { getSnapshot: () => ({ info: { sessionId: "fresh" }, state: { kind: "idle" } }) } as unknown as import("../src/runtime/InteractiveAgentRuntime.js").InteractiveRuntimeHandle;
  const scheduler = new AutomationScheduler({ getStore: () => store, getRuntime: () => runtime, createFreshRuntime: async () => runtime });
  t.after(() => scheduler.stop());
  const pending = scheduler.runNow(automationId);
  store.update(automationId, { ...base, schedule: { cron: "0 10 * * *" } });
  await assert.rejects(pending, /cancelled/u);
  assert.deepEqual(store.listPending(automationId), []);
});
