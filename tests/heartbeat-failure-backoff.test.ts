import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { HeartbeatScheduler } from "../src/agent/context/heartbeat.js";
import { removeTestRoot } from "./helpers/memoryOwnerCleanup.js";

test("scheduled heartbeats back off after consecutive failures and resume their cadence after a success", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-heartbeat-backoff-"));
  let now = new Date(2026, 8, 22, 9, 0);
  let tick: (() => void) | undefined;
  let fail = true;
  const runs: string[] = [];
  const scheduler = new HeartbeatScheduler({
    configDir: root, enabled: true, now: () => now,
    schedule: { intervalMinutes: 30, activeHoursStart: 0, activeHoursEnd: 23 },
    timers: { setInterval: (callback) => { tick = callback; return 0 as unknown as ReturnType<typeof setInterval>; }, clearInterval: () => undefined },
    run: async () => {
      runs.push(`${now.getHours()}:${String(now.getMinutes()).padStart(2, "0")}`);
      if (fail) throw new Error("getaddrinfo ENOTFOUND relay.invalid");
    }
  });
  const fireAt = async (hour: number, minute: number) => {
    now = new Date(2026, 8, 22, hour, minute);
    tick!();
    // tick 会写状态文件，负载高时需要的事件循环轮数不固定；按真实时间设硬超时。
    const deadline = performance.now() + 5_000;
    while (scheduler.status().running) {
      assert.ok(performance.now() < deadline, "heartbeat tick did not settle");
      await nextTurn();
    }
  };
  try {
    scheduler.start();
    await fireAt(9, 0);
    await fireAt(9, 30);
    await fireAt(10, 0);
    for (const [hour, minute] of [[10, 30], [11, 0], [11, 30], [12, 0], [12, 30], [13, 0], [13, 30]] as const) await fireAt(hour, minute);
    fail = false;
    await fireAt(14, 0);
    await fireAt(14, 30);
    assert.deepEqual(runs, ["9:00", "10:00", "12:00", "14:00", "14:30"], "30 → 60 → 120 minute backoff, capped, reset by success");
    assert.equal(scheduler.status().lastError, undefined);
  } finally {
    scheduler.stop();
    await removeTestRoot(root, { recursive: true, force: true });
  }
});
