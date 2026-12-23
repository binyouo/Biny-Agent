import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { RuntimeHostEventJournal, type RuntimeHostJournalRecord } from "../src/runtime/host/journal.js";

const prompt = "很长的提示词".repeat(200);
function row(sequence: number, status = "running", type = "assistant.delta"): RuntimeHostJournalRecord {
  return { sequence, update: {
    event: { type, sessionId: "session", runId: "run", timestamp: "2026-12-22T10:00:00Z", text: `片段${String(sequence)}` },
    snapshot: { revision: sequence, info: { sessionId: "session" }, permissionMode: "ask", state: { kind: "runs", activeRun: { input: prompt, status } } }
  } as unknown as RuntimeHostJournalRecord["update"] };
}

async function fixture(run: (file: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-journal-batching-"));
  try { await run(path.join(root, "events.jsonl")); } finally { await rm(root, { recursive: true, force: true }); }
}
const linesOf = async (file: string): Promise<string[]> => (await readFile(file, "utf8")).trimEnd().split("\n");
async function reload(file: string, limit = 100) {
  const journal = new RuntimeHostEventJournal(file, limit);
  const loaded = await journal.initialize();
  assert.equal(journal.status(loaded.sequence).state, "healthy");
  await journal.close();
  return loaded;
}

test("repeated snapshots are stored once and replay unchanged, including after a rewrite", async () => {
  await fixture(async (file) => {
    const history = [1, 2, 3].map((sequence) => row(sequence));
    const journal = new RuntimeHostEventJournal(file, 6);
    await journal.initialize();
    await journal.persist(3, () => history);
    history.push(row(4, "waiting_permission"), row(5, "waiting_permission"));
    await journal.persist(5, () => history);
    const stored = await linesOf(file);
    assert.deepEqual(stored.map((line) => line.includes(prompt)), [true, false, false, true, false]);
    assert.deepEqual((await reload(file, 6)).records, history);

    history.push(row(6, "waiting_permission"), row(7, "waiting_permission"));
    history.splice(0, history.length - 6);
    await journal.persist(7, () => history);
    assert.equal((await linesOf(file))[0]!.includes(prompt), true, "a rewritten file never starts from a missing snapshot");
    assert.deepEqual((await reload(file, 6)).records, history);
    await journal.close();
  });
});

test("a restarted journal appends to records written in full by earlier versions", async () => {
  await fixture(async (file) => {
    const history = [1, 2].map((sequence) => row(sequence));
    await writeFile(file, history.map((item) => JSON.stringify(item)).join("\n") + "\n");
    const journal = new RuntimeHostEventJournal(file, 100);
    const { records } = await journal.initialize();
    assert.deepEqual(records, history);
    records.push(row(3), row(4));
    await journal.persist(4, () => records);
    await journal.close();
    assert.deepEqual((await reload(file)).records, [...history, row(3), row(4)]);
  });
});

test("a snapshot reference without its base invalidates the window but keeps the sequence", async () => {
  await fixture(async (file) => {
    await writeFile(file, JSON.stringify({ sequence: 9, update: { snapshot: { revision: 9 } } }) + "\n");
    const journal = new RuntimeHostEventJournal(file, 100);
    assert.deepEqual(await journal.initialize(), { sequence: 9, records: [] });
    assert.equal(journal.status(9).state, "degraded");
    await journal.close();
  });
});

test("streamed events wait for a batch, but an immediate event or close flushes them", async () => {
  await fixture(async (file) => {
    const history: RuntimeHostJournalRecord[] = [];
    const journal = new RuntimeHostEventJournal(file, 100);
    await journal.initialize();
    for (let sequence = 1; sequence <= 3; sequence++) { history.push(row(sequence)); journal.persistSoon(sequence, () => history); }
    await assert.rejects(readFile(file), { code: "ENOENT" }, "streamed events are not written one by one");
    history.push(row(4, "completed", "run.completed"));
    await journal.persist(4, () => history);
    assert.equal((await linesOf(file)).length, 4, "an immediate write carries the pending stream");
    history.push(row(5));
    journal.persistSoon(5, () => history);
    await journal.close();
    assert.deepEqual((await reload(file)).records, history);
  });
});

test("a pending batch is written without further events", async () => {
  await fixture(async (file) => {
    const journal = new RuntimeHostEventJournal(file, 100);
    await journal.initialize();
    journal.persistSoon(1, () => [row(1)]);
    const deadline = Date.now() + 5_000;
    while (journal.status(1).persistedSequence !== 1 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(journal.status(1).persistedSequence, 1);
    await journal.close();
  });
});
