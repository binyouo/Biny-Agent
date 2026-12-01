import assert from "node:assert/strict";
import fsSync from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { SessionRecorder, type SessionEvent } from "../src/session/recorder.js";
import { ensureAgentDirs } from "../src/session/store.js";

// JSONL 是事实来源；SQLite 投影只能写已被 fsync 覆盖的事件，并保持事件序号顺序。
async function fixture(fail?: (event: SessionEvent) => boolean) {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-projection-durability-"));
  await ensureAgentDirs(root);
  const projected: number[] = [];
  const recorder = new SessionRecorder(root, undefined, undefined, {
    appendSessionEvent({ runtime, event }) {
      if (fail?.(event as SessionEvent)) throw new Error("injected projection failure");
      projected.push(runtime.eventSeq);
    }
  });
  recorder.setRuntimeContext({ runId: "run", turnId: "turn" });
  return { root, recorder, projected, async close() { await recorder.close(); await rm(root, { recursive: true, force: true }); } };
}

test("buffered events are projected after the next fsync, in event order with flushed events", async () => {
  const f = await fixture();
  try {
    f.recorder.record({ type: "user_message", content: "first" });
    f.recorder.record({ type: "error", message: "second" });
    assert.deepEqual(f.projected, []);
    await f.recorder.recordAndFlush({ type: "error", message: "third" });
    assert.deepEqual(f.projected, [1, 2, 3]);
  } finally { await f.close(); }
});

test("an event appended while a flush is in flight waits for a flush that covers it", async (t) => {
  const f = await fixture();
  const original = fsSync.fsync;
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let requested = 0;
  const mocked = t.mock.method(fsSync, "fsync", (descriptor: number, callback: (error: NodeJS.ErrnoException | null) => void) => {
    requested += 1;
    if (requested === 1) { void held.then(() => original(descriptor, callback)); return; }
    original(descriptor, callback);
  });
  syncBuiltinESMExports();
  try {
    f.recorder.record({ type: "user_message", content: "covered" });
    const covering = f.recorder.flush();
    f.recorder.record({ type: "error", message: "appended during the flush" });
    const deadline = Date.now() + 5_000;
    while (requested === 0) {
      if (Date.now() > deadline) throw new Error("the first fsync was never requested");
      await new Promise((resolve) => setImmediate(resolve));
    }
    release();
    await covering;
    assert.deepEqual(f.projected, [1]);
    await f.recorder.flush();
    assert.deepEqual(f.projected, [1, 2]);
  } finally {
    release();
    mocked.mock.restore();
    syncBuiltinESMExports();
    await f.close();
  }
});

test("a failed buffered projection does not fail an unrelated flushed write", async () => {
  const f = await fixture((event) => event.type === "error" && event.message === "buffered");
  try {
    f.recorder.record({ type: "error", message: "buffered" });
    await f.recorder.recordAndFlush({ type: "user_message", content: "unrelated" });
    assert.deepEqual(f.projected, [2]);
  } finally { await f.close(); }
});

test("a flushed write still reports the failure of its own projection", async () => {
  const f = await fixture((event) => event.type === "user_message");
  try {
    await assert.rejects(f.recorder.recordAndFlush({ type: "user_message", content: "own failure" }), /injected projection failure/u);
    await f.recorder.recordAndFlush({ type: "error", message: "next" });
    assert.deepEqual(f.projected, [2]);
  } finally { await f.close(); }
});

test("close projects events that were still buffered", async () => {
  const f = await fixture();
  f.recorder.record({ type: "user_message", content: "buffered until close" });
  assert.deepEqual(f.projected, []);
  await f.close();
  assert.deepEqual(f.projected, [1]);
});
