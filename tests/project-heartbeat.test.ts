import assert from "node:assert/strict";
import { test } from "node:test";
import { HeartbeatScheduler } from "../src/agent/context/heartbeat.js";
import { defaultConfig } from "../src/config/schema.js";
import { ProjectHeartbeat } from "../src/runtime/ProjectHeartbeat.js";

const config = { ...defaultConfig.heartbeat, enabled: true };
const idle = { companion: async () => true, run: async () => undefined };

test("closing the session that runs a heartbeat hands the same run to another session", async () => {
  const heartbeat = new ProjectHeartbeat();
  const started = Promise.withResolvers<void>();
  const ran: string[] = [];
  const first = heartbeat.register(config, { companion: async () => true, run: async (_prompt, signal) => {
    ran.push("first"); started.resolve();
    await new Promise<void>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason as Error), { once: true }));
  } });
  const second = heartbeat.register(config, { companion: async () => true, run: async () => { ran.push("second"); } });
  try {
    const run = heartbeat.triggerNow();
    await started.promise;
    assert.equal(first.running(), true);
    assert.equal(second.running(), false);
    await first.release();
    await run;
    assert.deepEqual(ran, ["first", "second"]);
    assert.equal(first.running(), false);
  } finally { await second.release(); heartbeat.close(); }
});

test("one project schedules the heartbeat and passes it on when it has no sessions left", async t => {
  const starts: HeartbeatScheduler[] = [];
  t.mock.method(HeartbeatScheduler.prototype, "start", function (this: HeartbeatScheduler) { starts.push(this); });
  const one = new ProjectHeartbeat(); const two = new ProjectHeartbeat();
  const a = one.register(config, idle); const b = one.register(config, idle); const c = two.register(config, idle);
  try {
    assert.equal(starts.length, 1, "sessions and projects in one process share one schedule");
    await a.release();
    assert.equal(starts.length, 1, "the remaining session keeps the existing schedule");
    await b.release();
    assert.equal(starts.length, 2);
    assert.notEqual(starts[1], starts[0]);
  } finally { await c.release(); one.close(); two.close(); }
});
