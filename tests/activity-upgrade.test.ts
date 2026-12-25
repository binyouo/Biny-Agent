import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { ActivityStore } from "../src/activity/store.js";

const tables = ["activity_sessions", "activity_events", "activity_snapshots", "activity_ocr_frames", "activity_summaries"];

/** 逐表读出全部内容；新版本增加的列不参与比较。 */
function dump(file: string, columns?: Map<string, string[]>): { columns: Map<string, string[]>; rows: Record<string, unknown[]> } {
  const database = new DatabaseSync(file);
  try {
    const kept = columns ?? new Map(tables.map((table) => [table,
      (database.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map(({ name }) => name)]));
    return { columns: kept, rows: Object.fromEntries(tables.map((table) =>
      [table, database.prepare(`SELECT ${kept.get(table)!.join(", ")} FROM ${table} ORDER BY rowid`).all()])) };
  } finally {
    database.close();
  }
}

test("records written before the upgrade are all kept", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-activity-upgrade-"));
  const records = path.join(root, "records");
  const file = path.join(root, "agent.sqlite");
  let store = new ActivityStore();
  try {
    await store.open(records, root);
    const failed: string[] = [];
    let screenshot = "";
    for (let day = 1; day <= 40; day++) {
      const at = Date.UTC(2026, 9, 1) + day * 24 * 60 * 60_000;
      const time = (minutes: number): string => new Date(at + minutes * 60_000).toISOString();
      const id = store.startSession(time(0));
      store.recordEvent({ sessionId: id, occurredAt: time(1), eventType: "click", application: "Editor", bundleId: "com.example.editor" });
      store.recordEvent({ sessionId: id, occurredAt: time(2), eventType: "browser_visit", application: "Arc", url: `https://example.test/${day}`, windowTitle: `Page ${day}` });
      const capture = await store.recordFallbackCapture({ sessionId: id, occurredAt: time(3), eventType: "heartbeat", rawOcrText: `screen text ${day}`, jpeg: Buffer.from(`jpeg-${day}`) });
      screenshot = capture.snapshotPath!;
      for (const source of store.listOcrEmbeddingSources("model")) store.upsertOcrEmbedding(source.id, "model", new Float32Array([1, day]), time(4));
      store.endSession(id, time(10));
      if (day % 10 === 0) {
        store.recordAnalysisStatus(id, "failed", { model: "tool", error: "boom", analyzedAt: time(11) });
        failed.push(id);
      }
    }
    await store.close();

    // 退回升级前的表结构。
    const database = new DatabaseSync(file);
    database.exec(`
      ALTER TABLE activity_sessions DROP COLUMN analysis_attempts;
      ALTER TABLE activity_sessions DROP COLUMN analysis_retry_at;
      DROP INDEX activity_ocr_frames_embedded_time_idx;
    `);
    database.close();
    const before = dump(file);
    assert.equal(before.rows.activity_sessions!.length, 40);
    assert.equal(before.rows.activity_snapshots!.length, 40);
    assert.equal(before.rows.activity_ocr_frames!.length, 40);

    store = new ActivityStore();
    await store.open(records, root);
    assert.deepEqual(dump(file, before.columns).rows, before.rows, "升级只加列，不改动任何旧记录");
    assert.equal((await readFile(path.join(records, screenshot))).toString(), "jpeg-40");
    assert.equal(store.search("screen text 7").length > 0, true);
    assert.deepEqual(new Set(store.listRetryableFailedSessions(Date.now(), 5, 100)), new Set(failed), "以前失败的分析也会重试");
    await store.close();

    // 再次打开不重复升级。
    store = new ActivityStore();
    await store.open(records, root);
    assert.deepEqual(dump(file, before.columns).rows, before.rows);
  } finally {
    await store.close();
    await rm(root, { recursive: true, force: true });
  }
});
