import { BrowserDecisionStore } from "../runtime/BrowserDecisionStore.js";
import { realpath } from "node:fs/promises";
import { projectSessionsDir } from "../config/paths.js";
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
    () => BrowserDecisionStore.forgetSession(persistenceRoot, sessionId),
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
