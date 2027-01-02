import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { maxSessionEventLineBytes } from "../src/session/limits.js";
import { SessionSearchStore, sessionSearchDatabaseFileName } from "../src/session/searchIndexStore.js";
import { projectSessionSearchBatch, type SessionSearchProjectionRow } from "../src/session/searchProjection.js";

interface ProjectionCase {
  name: string;
  input: { text: string } | { base64: string };
  expected: { rows: SessionSearchProjectionRow[] };
}

const directory = fileURLToPath(new URL("./fixtures/go-contract/search-projection/", import.meta.url));
const cases = readdirSync(directory).filter(file => file.endsWith(".json")).sort()
  .map(file => JSON.parse(readFileSync(path.join(directory, file), "utf8")) as ProjectionCase);
const bytesOf = ({ input }: ProjectionCase) => "text" in input ? Buffer.from(input.text, "utf8") : Buffer.from(input.base64, "base64");
/**
 * 比较库里保存的字节，不比较读回来的文字：Node 22 的 node:sqlite 读取文字时在 U+0000 处截断，保存的字节与 Node 26 相同。
 * SQLite 按 UTF-8 保存文字，单独的代理项写入时变成 U+FFFD。
 */
const stored = (text: string) => Buffer.from(text, "utf8").toString("hex").toUpperCase();
const optional = (text?: string) => text === undefined ? { type: "null", hex: "" } : { type: "text", hex: stored(text) };

async function indexedRows(files: { sessionId: string; bytes: Buffer }[]): Promise<Map<string, { counts: number; rows: unknown[] }>> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-search-projection-"));
  const index = new SessionSearchStore(root);
  const result = new Map<string, { counts: number; rows: unknown[] }>();
  try {
    for (const { sessionId, bytes } of files) {
      const file = path.join(root, `${sessionId}.jsonl`);
      await writeFile(file, bytes);
      result.set(sessionId, { counts: await index.indexSessionFile(sessionId, file), rows: [] });
    }
    index.close();
    const database = new DatabaseSync(path.join(root, "search", sessionSearchDatabaseFileName));
    try {
      const select = database.prepare(
        "SELECT typeof(message_id) AS id_type, hex(CAST(message_id AS BLOB)) AS id, role, typeof(time) AS time_type, hex(CAST(time AS BLOB)) AS time, " +
        "hex(CAST(body AS BLOB)) AS body, hex(CAST(tokens AS BLOB)) AS tokens FROM session_transcripts WHERE session_id = ? ORDER BY rowid"
      );
      for (const [sessionId, entry] of result) entry.rows = select.all(sessionId).map(row => ({ ...row }));
    } finally {
      database.close();
    }
    return result;
  } finally {
    index.close();
    await rm(root, { recursive: true, force: true });
  }
}

const asStored = (rows: SessionSearchProjectionRow[]) => rows.map(row => {
  const id = optional(row.messageId);
  const time = optional(row.time);
  return { id_type: id.type, id: id.hex, role: row.role, time_type: time.type, time: time.hex, body: stored(row.content), tokens: stored(row.tokens) };
});

test("索引写入的行与契约样例的 expected 相同", async () => {
  assert.ok(cases.length > 0);
  const indexed = await indexedRows(cases.map(contract => ({ sessionId: contract.name, bytes: bytesOf(contract) })));
  for (const contract of cases) {
    const entry = indexed.get(contract.name)!;
    assert.equal(entry.counts, contract.expected.rows.length, contract.name);
    assert.deepEqual(entry.rows, asStored(contract.expected.rows), contract.name);
  }
});

test("一批行的纯函数与索引对同一个文件得到相同的行，包括跨批和超长的行", async () => {
  const line = (content: string, messageId: string) => `${JSON.stringify({ type: "user_message", content, messageId })}\n`;
  // 超过 128 个事件和 256 KiB，索引会分成多批；纯函数一次处理。
  const many = Buffer.from(Array.from({ length: 400 }, (_value, index) => index % 7 === 3 ? "damaged\n" : line(`第${String(index)}条消息 message ${"x".repeat(index * 5)}`, `m${String(index)}`)).join(""));
  const oversized = Buffer.from(line("before", "a") + line("y".repeat(maxSessionEventLineBytes), "too-long") + line("after", "b") + line("not terminated", "c").slice(0, -1));
  const indexed = await indexedRows([{ sessionId: "many", bytes: many }, { sessionId: "oversized", bytes: oversized }]);
  for (const [sessionId, bytes] of [["many", many], ["oversized", oversized]] as const) {
    const { rows } = projectSessionSearchBatch(bytes);
    assert.deepEqual(indexed.get(sessionId)!.rows, asStored(rows), sessionId);
  }
  assert.equal(indexed.get("many")!.rows.length, 343);
  assert.deepEqual(projectSessionSearchBatch(oversized).rows.map(row => [row.line, row.messageId]), [[1, "a"], [3, "b"]]);
});
