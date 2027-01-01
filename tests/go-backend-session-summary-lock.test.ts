import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFileSync, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { projectSessionsDir } from "../src/config/paths.js";
import { GoBackend } from "../src/runtime/goBackend/backend.js";
import { createGoSessionSummarizer } from "../src/runtime/goBackend/sessionSummary.js";
import { readSessionCatalogRecord, updateSessionCatalogMetadata } from "../src/session/catalog.js";
import { ensureAgentDirs } from "../src/session/store.js";

const serverScript = fileURLToPath(new URL("./go-backend-client-server.mjs", import.meta.url));
const writerScript = fileURLToPath(new URL("./helpers/catalogWriter.ts", import.meta.url));
const limit = { timeout: 60_000, skip: process.platform === "win32" && "Windows 上不发 session.summary" };
/** 开关打开后，持有目录记录的锁的时间最多比关着时多这么久。别的写入最多等这把锁 5 秒。 */
const maxExtraMs = 2_000;

/** 本进程新建目录记录并持锁，另一个进程同时更新同一条记录。server 缺省时不用 Go。 */
async function contend(context: TestContext, server: object | undefined, growing: boolean) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "go-session-summary-lock-")));
  const root = path.join(base, "root");
  await fs.mkdir(root);
  const previous = process.env.BINY_AGENT_DIR;
  process.env.BINY_AGENT_DIR = path.join(base, "agent");
  const backend = server && new GoBackend({
    settings: { enabled: true, modules: { usageScan: false, workspaceScan: false, searchProjection: false, sessionSummary: true }, binaryPath: process.execPath },
    args: [serverScript, JSON.stringify({ sessionSummary: { hang: true }, ...server })]
  });
  let growth: NodeJS.Timeout | undefined;
  let refresh: Promise<void> | undefined;
  let writer: ReturnType<typeof spawn> | undefined;
  try {
    await ensureAgentDirs(root);
    const sessions = projectSessionsDir(root);
    const file = path.join(sessions, "one.jsonl");
    await fs.writeFile(file, '{"type":"user_message","content":"q","time":"2026-01-01T00:00:00.000Z"}\n');
    writer = spawn(process.execPath, ["--import", import.meta.resolve("tsx"), writerScript, root, "one"], { stdio: ["pipe", "pipe", "inherit"] });
    const output = createInterface({ input: writer.stdout! })[Symbol.asyncIterator]();
    assert.equal((await output.next()).value, "ready");
    if (growing) growth = setInterval(() => { appendFileSync(file, '{"type":"error","message":"m"}\n'); }, 700);
    const summarize = backend && createGoSessionSummarizer(backend);
    // 持锁方在锁里第一次问 Go 或者读文件时，才放另一个进程去等这把锁。
    let released: Promise<unknown> | undefined;
    const release = async (): Promise<void> => {
      writer!.stdin!.end("go\n");
      assert.equal((await output.next()).value, "started");
      await delay(100);
    };
    const probe = await fs.open(file);
    const prototype = Object.getPrototypeOf(probe) as typeof probe;
    await probe.close();
    const read = prototype.read as (...values: unknown[]) => Promise<unknown>;
    context.mock.method(prototype, "read", async function (this: unknown, ...values: unknown[]) {
      await (released ??= release());
      return await read.apply(this, values);
    } as never);
    const started = performance.now();
    const holding = updateSessionCatalogMetadata(root, "one", { title: "held" }, undefined, {
      summarizeFile: summarize && (async request => { await (released ??= release()); return await summarize(request); }), onIndexRefresh: completion => { refresh = completion; }
    }).then(() => "ok", (error: unknown) => (error as Error).message).then(outcome => ({ outcome, ms: Math.round(performance.now() - started) }));
    const holder = await holding;
    const other = JSON.parse((await output.next()).value as string) as { outcome: string; ms: number };
    const record = await readSessionCatalogRecord(root, "one");
    context.diagnostic(`${server ? "Go" : "没有 Go"}：持锁方 ${holder.outcome} ${String(holder.ms)} ms，另一个进程 ${other.outcome} ${String(other.ms)} ms`);
    return { holder, other, record };
  } finally {
    context.mock.restoreAll();
    clearInterval(growth);
    writer?.kill();
    await backend?.close();
    await refresh;
    if (previous === undefined) delete process.env.BINY_AGENT_DIR; else process.env.BINY_AGENT_DIR = previous;
    await fs.rm(base, { recursive: true, force: true });
  }
}

for (const [name, server, growing] of [
  ["Go 不回应，文件在变长", {}, true], ["Go 握手用了 4 秒，之后不回应", { helloDelayMs: 4_000 }, false], ["Go 不回应，文件不变", {}, false]
] as const) {
  test(`${name}：持有目录记录的锁的时间有上限，另一个进程的写入成功`, limit, async context => {
    const off = await contend(context, undefined, growing);
    const on = await contend(context, server, growing);
    for (const { holder, other, record } of [off, on]) {
      assert.deepEqual([holder.outcome, other.outcome], ["ok", "ok"]);
      assert.ok(other.ms >= 50, "另一个进程没有等锁");
      assert.deepEqual([record?.title, record?.pinned], ["held", true]);
    }
    assert.ok(on.holder.ms - off.holder.ms <= maxExtraMs, `持锁时间多了 ${String(on.holder.ms - off.holder.ms)} ms`);
  });
}
