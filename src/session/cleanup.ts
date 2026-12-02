import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { projectSessionsDir, workspaceAgentDir } from "../config/paths.js";
import { deleteSessionCatalogRecord } from "./catalog.js";
import { deleteInterruptedTurn } from "./turnStore.js";
import { RecipeStateStore } from "./recipes.js";
import { deleteSessionFile, SessionNotFoundError } from "./store.js";
import { SessionSearchIndex } from "./searchIndex.js";
import { openSessionSummaryProjection } from "./summaryProjection.js";

export async function deleteSessionArtifacts(persistenceRoot: string, sessionId: string): Promise<void> {
  let firstError: unknown;
  let sourcePath: string | undefined;
  try {
    await deleteSessionFile(persistenceRoot, sessionId, {
      beforeTombstoneMove: async ({ filePath }) => { sourcePath = filePath; }
    });
  } catch (error) {
    if (!(error instanceof SessionNotFoundError)) throw error;
    firstError = error;
  }
  for (const step of [
    () => deleteLegacyBrowserChoices(persistenceRoot, sessionId),
    () => deleteSessionCatalogRecord(persistenceRoot, sessionId),
    async () => {
      const projection = await openSessionSummaryProjection(persistenceRoot, false);
      try { projection?.forget(`${sessionId}.jsonl`); }
      finally { projection?.close(); }
    },
    () => deleteInterruptedTurn(persistenceRoot, sessionId),
    async () => await new RecipeStateStore(persistenceRoot).clear(sessionId),
    async () => await new SessionSearchIndex().forgetSession(sessionId, sourcePath
      ? { sourcePath }
      : { sourceRoot: projectSessionsDir(await realpath(persistenceRoot)) })
  ]) {
    try {
      await step();
    } catch (error) {
      firstError ??= error;
    }
  }
  if (firstError !== undefined) throw firstError;
}

// 支持从写入浏览器选择表的旧版本升级期间，删除会话时也要清理选择记录。
async function deleteLegacyBrowserChoices(root: string, sessionId: string): Promise<void> {
  const file = path.join(workspaceAgentDir(await realpath(root)), "runtime.sqlite");
  try {
    if (!(await lstat(file)).isFile() || await realpath(file) !== file) {
      throw new Error("运行时数据库路径无效。");
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  const db = new DatabaseSync(file, { timeout: 5000 });
  try {
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='browser_decisions'").get()) {
      db.prepare("DELETE FROM browser_decisions WHERE session_id=?").run(sessionId);
    }
  } finally {
    db.close();
  }
}
