import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { ActivityStore } from "../src/activity/store.js";
import { MemoryStorage } from "../src/agent/context/memoryStorage.js";
import { RuntimeEventAuthority } from "../src/runtime/RuntimeAuthority.js";
import { LocalReferenceGraph } from "../src/session/referenceGraph.js";
import { SessionSearchStore } from "../src/session/searchIndexStore.js";
import { TemporalMemoryIndex } from "../src/session/temporalMemory.js";
import { ThreadBriefStore } from "../src/session/threadBriefStore.js";
import { ToolOptimizationStore } from "../src/session/toolOptimizationStore.js";

const openers = 4, rounds = 12;

// 桌面、Runtime Host、记忆进程和命令行会各自打开这些库。
const stores: Record<string, (root: string) => Promise<void>> = {
  async memory(root) {
    const storage = new MemoryStorage(root, { agentDir: root });
    try { await storage.recordRecallUsage(["missing"]); } finally { storage.close(); }
  },
  async activity(root) {
    const store = new ActivityStore();
    try { await store.open("", root); } finally { await store.close(); }
  },
  async runtime(root) {
    process.env.BINY_AGENT_DIR = root;
    (await RuntimeEventAuthority.open(root)).close();
  },
  async search(root) {
    const store = new SessionSearchStore(root);
    try { store.status(); } finally { store.close(); }
  },
  async temporal(root) {
    const index = new TemporalMemoryIndex(root) as unknown as { open(): Promise<unknown>; close(): void };
    try { await index.open(); } finally { index.close(); }
  },
  async references(root) {
    const graph = new LocalReferenceGraph(root, undefined as never) as unknown as { open(): unknown; close(): void };
    try { graph.open(); } finally { graph.close(); }
  },
  async briefs(root) {
    const store = new ThreadBriefStore(root);
    try { await store.open(); } finally { store.close(); }
  },
  async optimization(root) {
    new ToolOptimizationStore(path.join(root, "optimization.sqlite")).close();
  }
};

if (!isMainThread) {
  const { name, roots, gate } = workerData as { name: string; roots: string[]; gate: Int32Array };
  const errors: string[] = [];
  for (const [round, root] of roots.entries()) {
    // 每一轮都等所有线程到齐，再同时第一次打开。
    if (Atomics.add(gate, round, 1) === openers - 1) Atomics.notify(gate, round);
    else for (let count; (count = Atomics.load(gate, round)) < openers;) Atomics.wait(gate, round, count, 1_000);
    await stores[name]!(root).catch((error: unknown) => { errors.push(String(error)); });
  }
  parentPort!.postMessage(errors);
} else {
  for (const name of Object.keys(stores)) test(`同时第一次打开同一个库时都能成功：${name}`, { timeout: 60_000 }, async (t) => {
    const roots = await Promise.all(Array.from({ length: rounds }, async () => await realpath(await mkdtemp(path.join(os.tmpdir(), "biny-first-open-")))));
    t.after(() => Promise.all(roots.map((root) => rm(root, { recursive: true, force: true }))));
    const gate = new Int32Array(new SharedArrayBuffer(4 * rounds));
    const errors = await Promise.all(Array.from({ length: openers }, () => new Promise<string[]>((resolve, reject) => {
      new Worker(fileURLToPath(import.meta.url), { workerData: { name, roots, gate } }).once("message", resolve).once("error", reject);
    })));
    assert.deepEqual(errors.flat(), []);
  });
}
