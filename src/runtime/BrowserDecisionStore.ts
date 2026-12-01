import { randomUUID } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { workspaceAgentDir } from "../config/paths.js";
import { DatabaseSync } from "node:sqlite";
import { decisionSchema, type BrowserDecision, type BrowserDecisionOffer } from "../agent/browserDecision.js";
import { redactSecrets, redactSensitiveValue } from "../utils/secrets.js";

export interface DecisionDelivery { sourceRunId: string; runId: string; messageId: string; input: string }
export class BrowserDecisionStore {
  constructor(private readonly db: DatabaseSync, private readonly sessionId: string) {}

  static initialize(db: DatabaseSync): void {
    db.exec(`CREATE TABLE IF NOT EXISTS browser_decisions (
      source_run TEXT PRIMARY KEY, session_id TEXT NOT NULL, decision TEXT NOT NULL, opened INTEGER NOT NULL DEFAULT 0,
      option_id TEXT, note TEXT, run_id TEXT, message_id TEXT, input TEXT, failure TEXT, delivered INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS browser_decisions_session ON browser_decisions(session_id);
    CREATE INDEX IF NOT EXISTS browser_decisions_pending ON browser_decisions(session_id) WHERE delivered=0 AND run_id IS NOT NULL;`);
  }

  static async forgetSession(root: string, sessionId: string): Promise<void> {
    const file = path.join(workspaceAgentDir(await realpath(root)), "runtime.sqlite");
    try { if (!(await lstat(file)).isFile() || await realpath(file) !== file) throw new Error("运行时数据库路径无效。"); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
    const db = new DatabaseSync(file, { timeout: 5000 });
    try {
      if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='browser_decisions'").get()) {
        db.prepare("DELETE FROM browser_decisions WHERE session_id=?").run(sessionId);
      }
    } finally { db.close(); }
  }

  static pendingSessions(db: DatabaseSync): string[] {
    return db.prepare("SELECT DISTINCT session_id FROM browser_decisions WHERE delivered=0 AND run_id IS NOT NULL AND failure IS NULL")
      .all().map(row => String(row.session_id));
  }

  failed(runId: string, reason: string): void {
    this.db.prepare("UPDATE browser_decisions SET failure=? WHERE session_id=? AND run_id=?").run(reason, this.sessionId, runId);
  }

  latest(): BrowserDecisionOffer | undefined {
    const row = this.db.prepare("SELECT source_run, decision FROM browser_decisions WHERE session_id=? ORDER BY rowid DESC LIMIT 1").get(this.sessionId);
    if (row) return { runId: String(row.source_run), decision: decisionSchema.parse(JSON.parse(String(row.decision))) };
  }

  offer(runId: string, decision: BrowserDecision): void {
    this.db.prepare("INSERT INTO browser_decisions(source_run, session_id, decision) VALUES (?, ?, ?) ON CONFLICT(source_run) DO NOTHING")
      .run(runId, this.sessionId, JSON.stringify(decisionSchema.parse(redactSensitiveValue(decision))));
  }

  claimOpen(runId: string): boolean {
    return this.db.prepare("UPDATE browser_decisions SET opened=1 WHERE source_run=? AND session_id=? AND opened=0 AND option_id IS NULL")
      .run(runId, this.sessionId).changes === 1;
  }

  pick(sourceRunId: string, optionId: string, note: string): DecisionDelivery {
    const current = this.latest();
    if (current?.runId !== sourceRunId) throw new Error("方案已更新，请重新打开。");
    if (note.length > 2000) throw new Error("备注最多支持 2000 个字符。");
    const choice = current.decision.options.find(item => item.id === optionId);
    if (!choice) throw new Error("选项无效，请重新打开。");
    const cleanNote = redactSecrets(note.trim());
    const input = `我选择「${choice.title}」。\n${choice.detail}${cleanNote ? `\n\n补充：${cleanNote}` : ""}`;
    this.db.prepare(`UPDATE browser_decisions SET option_id=?, note=?, input=?, run_id=?, message_id=?
      WHERE source_run=? AND session_id=? AND option_id IS NULL`).run(optionId, cleanNote, input, randomUUID(), randomUUID(), sourceRunId, this.sessionId);
    const row = this.db.prepare("SELECT * FROM browser_decisions WHERE session_id=? AND source_run=?").get(this.sessionId, sourceRunId);
    if (!row || row.option_id !== optionId || row.note !== cleanNote) throw new Error("此方案已经提交。");
    if (row.failure) throw new Error(String(row.failure));
    return { sourceRunId, runId: String(row.run_id), messageId: String(row.message_id), input: String(row.input) };
  }

  pending(): DecisionDelivery[] {
    return this.db.prepare("SELECT source_run, run_id, message_id, input FROM browser_decisions WHERE session_id=? AND delivered=0 AND run_id IS NOT NULL AND failure IS NULL ORDER BY rowid")
      .all(this.sessionId).map(row => ({ sourceRunId: String(row.source_run), runId: String(row.run_id), messageId: String(row.message_id), input: String(row.input) }));
  }

  receipt(runId: string): "queued" | "sent" {
    const row = this.db.prepare("SELECT delivered, failure FROM browser_decisions WHERE session_id=? AND run_id=?").get(this.sessionId, runId);
    if (!row) throw new Error("此选择记录已移除。");
    if (row.failure) throw new Error(String(row.failure));
    return row.delivered === 1 ? "sent" : "queued";
  }

  delivered(runId: string): void {
    this.db.prepare("UPDATE browser_decisions SET delivered=1 WHERE session_id=? AND run_id=?").run(this.sessionId, runId);
  }
}
