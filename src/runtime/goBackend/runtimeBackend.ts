import type { GoBackendConfig } from "../../config/schema.js";
import type { WorkspaceScanner } from "../../workspace/workspaceScan.js";
import { GoBackend, type GoBackendOptions } from "./backend.js";
import { GoBackendFallbackLog } from "./fallbackLog.js";
import { createGoWorkspaceScanner } from "./workspaceScan.js";

/** 供一个运行时使用的 Go 后端。运行时关闭时必须调用 close，它等待子进程退出并写完回退记录。 */
export function openRuntimeGoBackend(settings: GoBackendConfig, logDirectory: string, options: Omit<GoBackendOptions, "settings" | "onFallback"> = {}): { scanWorkspace: WorkspaceScanner; close: () => Promise<void> } {
  const log = new GoBackendFallbackLog(logDirectory);
  const backend = new GoBackend({ ...options, settings, onFallback: fallback => log.record(fallback) });
  return {
    scanWorkspace: createGoWorkspaceScanner(backend),
    close: async () => {
      try { await backend.close(); }
      finally { await log.close(); }
    }
  };
}
