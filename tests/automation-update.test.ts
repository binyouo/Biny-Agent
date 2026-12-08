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
