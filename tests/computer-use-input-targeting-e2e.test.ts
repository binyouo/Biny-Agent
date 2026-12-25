import assert from "node:assert/strict";
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { NativeProcessDriver } from "../src/computer/nativeDriver.js";

interface Fixture { pid: number; big: number; small: number; x: number; y: number; ask(command: string): Promise<{ log: string[]; minimized: boolean; active: boolean }> }

test("input and observation stay on the requested window of a background app", {
  skip: process.platform !== "darwin" || process.env.BINY_TEST_COMPUTER_UI !== "1" ? "set BINY_TEST_COMPUTER_UI=1 on macOS" : false, timeout: 120_000
}, async t => {
  // macOS 的套接字路径上限约 104 字节，不能放进默认的临时目录。
  const root = await mkdtemp("/tmp/biny-cit-"), executable = path.join(root, "fixture"), children: ChildProcess[] = [];
  const driver = new NativeProcessDriver(() => undefined, { socketDir: root });
  t.after(async () => { for (const child of children) child.kill(); await driver.dispose(); await rm(root, { recursive: true, force: true }); });
  execFileSync("xcrun", ["swiftc", "-swift-version", "5", fileURLToPath(new URL("fixtures/computer-use-input-targeting.swift", import.meta.url)), "-o", executable], { timeout: 60_000 });
  const start = async (): Promise<Fixture> => {
    const child = spawn(executable, [], { stdio: ["pipe", "pipe", "ignore"] }); children.push(child);
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const next = async () => JSON.parse(String((await lines.next()).value));
    return { ...await next(), ask: async command => { child.stdin.write(`${command}\n`); return await next(); } };
  };
  const app = await start(), other = await start();
  const input = async (command: string, args: Record<string, unknown>, target = app) => {
    const reply = await driver.actRaw(command, { window_id: target.small, ...args }, target.pid);
    await delay(300);
    return reply.errorCode;
  };
  const point = { x: app.x, y: app.y, coord_space: "screen" };
  await delay(500);

  await t.test("a click reaches the small window over a larger one, once", async () => {
    assert.equal(await input("click", point), undefined);
    assert.equal(await input("click", point), undefined);
    assert.deepEqual((await app.ask("state")).log, ["down small", "down small"]);
    assert.equal(await input("click", { ...point, window_id: app.big }), undefined);
    assert.match(await input("click", { ...point, x: app.x - 200 }) ?? "", /window_unavailable/);
    await delay(6_000);
    assert.deepEqual((await app.ask("state")).log, ["down big"], "releasing the focus guard must not replay earlier clicks");
  });
  await t.test("a reference from another app or window is refused", async () => {
    const seen = await driver.observeRaw({ pid: app.pid, window_id: app.small, no_shot: true });
    const ref = (seen.data.elements as { ref: string; role: string; title?: string }[]).find(item => item.role === "AXButton" && item.title === "Press")!.ref;
    assert.match(await input("click", { ref }, other) ?? "", /ref_target_mismatch/);
    assert.match(await input("perform_secondary_action", { ref, secondary_action: "AXPress" }, other) ?? "", /ref_target_mismatch/);
    assert.match(await input("click", { ref, window_id: app.big }) ?? "", /ref_target_mismatch/);
    assert.deepEqual((await app.ask("state")).log, []);
    assert.equal(await input("click", { ref }), undefined);
    assert.deepEqual((await app.ask("state")).log, ["press"]);
  });
  await t.test("Return is delivered without activating the app", async () => {
    assert.equal(await input("press_key", { key: "Return" }), undefined);
    assert.match(await input("press_key", { key: "Return", window_id: app.big }) ?? "", /window_unavailable/);
    const state = await app.ask("state");
    assert.deepEqual(state.log, ["return"]); assert.equal(state.active, false);
  });
  await t.test("observing a minimized window leaves it minimized", async () => {
    await app.ask("minimize"); await delay(1_500);
    const seen = await driver.observeRaw({ pid: app.pid, window_id: app.small });
    await delay(500);
    assert.equal((await app.ask("state")).minimized, true);
    assert.equal(seen.data.minimized, true); assert.match(String(seen.data.screenshot_error), /^window_minimized/);
  });
});
