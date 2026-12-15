import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { searchConversationHistory } from "../src/session/searchHistory.js";
import { SessionSearchIndex } from "../src/session/searchIndex.js";
import { SessionRecorder } from "../src/session/recorder.js";
import { ensureAgentDirs } from "../src/session/store.js";

const root = await mkdtemp(path.join(os.tmpdir(), "biny-history-session-"));
const old = process.env.BINY_AGENT_DIR;
process.env.BINY_AGENT_DIR = root;
const index = new SessionSearchIndex();
try {
  await ensureAgentDirs(root);
  for (const sessionId of ["main", "other"]) {
    const recorder = new SessionRecorder(root, sessionId);
    try {
      await recorder.recordAndFlush({ type: "user_message", content: `续租邮件周五前回复房东 ${sessionId}` });
      await recorder.recordAndFlush({ type: "assistant_message", content: "好，我记着续租的事。" });
    } finally { await recorder.close(); }
  }
  const all = await searchConversationHistory(index, "续租", { limit: 20 });
  assert.deepEqual([...new Set(all.hits.map(hit => hit.sessionId))].sort(), ["main", "other"]);
  const main = await searchConversationHistory(index, "续租", { limit: 20, sessionId: "main" });
  assert.ok(main.hits.length > 0, "the chosen conversation still matches");
  assert.ok(main.hits.every(hit => hit.sessionId === "main"), "other conversations are left out");
  assert.equal((await searchConversationHistory(index, "续租", { sessionId: "missing" })).hits.length, 0);
  await assert.rejects(searchConversationHistory(index, "续租", { literal: true, sessionId: "main" }), /cannot be limited to one session/u);
} finally {
  await index.close();
  if (old === undefined) delete process.env.BINY_AGENT_DIR; else process.env.BINY_AGENT_DIR = old;
  await rm(root, { recursive: true, force: true });
}
console.log("history search session tests passed");
