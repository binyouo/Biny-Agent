import type { GoBackendConfig } from "../../config/schema.js";
import type { SessionFileSummarizer } from "../../session/events.js";
import type { SessionSearchBatchProjector } from "../../session/searchProjection.js";
import type { ReadPageProvider } from "../../tools/types.js";
import type { WorkspaceScanner } from "../../workspace/workspaceScan.js";
import { GoBackend, type GoBackendOptions } from "./backend.js";
import { GoBackendFallbackLog } from "./fallbackLog.js";
import { createGoPageReader } from "./readPage.js";
import { createGoSearchProjector } from "./searchProjection.js";
import { createGoSessionSummarizer } from "./sessionSummary.js";
import { createGoWorkspaceScanner } from "./workspaceScan.js";

export interface RuntimeGoBackend {
  scanWorkspace: WorkspaceScanner;
  projectSearchBatch: SessionSearchBatchProjector;
  readPage: ReadPageProvider;
  summarizeSessionFile: SessionFileSummarizer;
  close: () => Promise<void>;
}

/**
 * 供一个运行时使用的 Go 后端，各模块共用同一个子进程。
 * 运行时关闭时必须调用 close，它等待子进程退出并写完回退记录。
 */
export function openRuntimeGoBackend(settings: GoBackendConfig, logDirectory: string, options: Omit<GoBackendOptions, "settings" | "onFallback"> = {}): RuntimeGoBackend {
  const log = new GoBackendFallbackLog(logDirectory);
  const backend = new GoBackend({ ...options, settings, onFallback: fallback => log.record(fallback) });
  return {
    scanWorkspace: createGoWorkspaceScanner(backend),
    projectSearchBatch: createGoSearchProjector(backend),
    readPage: createGoPageReader(backend),
    summarizeSessionFile: createGoSessionSummarizer(backend),
    close: async () => {
      try { await backend.close(); }
      finally { await log.close(); }
    }
  };
}
