/** node --import tsx benchmarks/date-reference-detail.ts [otherProjects] [activeSessions] */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { projectSessionsDir } from "../src/config/paths.js";
import { DateReferenceDetailService } from "../src/session/dateReferenceDetail.js";
import { TemporalMemoryIndex } from "../src/session/temporalMemory.js";

const others = Number(process.argv[2] ?? 1000);
const active = Number(process.argv[3] ?? 8);
const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "biny-date-bench-")));
process.env.BINY_AGENT_DIR = root;
const project = { id: "target", path: path.join(root, "target") };
const range = { startDate: "2026-10-03", endDate: "2026-10-04", timeZone: "UTC" };
const time = "2026-10-03T04:05:06Z";
try {
  for (let i = 0; i <= others; i++) {
    const directory = projectSessionsDir(i === 0 ? project.path : path.join(root, String(i)));
    await mkdir(directory, { recursive: true });
    for (let j = 0; j < (i === 0 ? active : 1); j++) {
      await writeFile(path.join(directory, `thread-${String(j)}.jsonl`), JSON.stringify({
        type: "user_message", messageId: "m1", content: `project ${String(i)} session ${String(j)}`, time
      }) + "\n");
    }
  }
  const index = new TemporalMemoryIndex(root, { extractFacts: async source => [{
    title: "work", quote: source.text, state: "planned", eventDate: range.startDate, dueDate: null, completedDate: null
  }] });
  try { await index.indexSessionFile("thread-0", path.join(projectSessionsDir(project.path), "thread-0.jsonl")); }
  finally { index.close(); }
  const expected = Array.from({ length: active }, (_, i) => ({
    projectId: project.id, sessionId: `thread-${String(i)}`, messageId: "m1", time, quote: `project 0 session ${String(i)}`
  })).sort((a, b) => a.sessionId.localeCompare(b.sessionId));
  const times: number[] = [];
  // Desktop 每次打开日期详情都创建独立 service，SQLite 数据保留。
  for (let run = 0; run < 8; run++) {
    const start = performance.now();
    const service = new DateReferenceDetailService(root);
    const result = await service.query(range, [project]);
    service.close();
    times.push(performance.now() - start);
    assert.deepEqual(result.conversations, expected.slice(0, 100));
    assert.deepEqual(result.facts.map(fact => fact.quote), ["project 0 session 0"]);
    assert.deepEqual(result.hasMore, { conversations: active > 100, facts: false, scheduled: false, runs: false });
  }
  console.log(JSON.stringify({ others, active, firstMs: times[0], medianMs: times.slice(1).sort((a, b) => a - b)[3], times }));
} finally { await rm(root, { recursive: true, force: true }); }
