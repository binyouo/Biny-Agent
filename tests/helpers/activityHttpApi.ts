import type { AgentConfigStore } from "../../src/config/store.js";
import { loadToolModel } from "../../src/llm/toolModel.js";
import type { EmbeddingModelRuntime } from "../../src/llm/embedding/types.js";
import type { ActivityAnalyzerDeps } from "../../src/activity/analyzer.js";
import type { ActivityHttpApiDependencies, ActivityPermissionStatus } from "../../src/activity/httpServer.js";
import type { ActivityRecorderService } from "../../src/desktop/electron/main/ActivityRecorderService.js";

export function createDesktopActivityHttpDependencies(options: {
  agentDir?: string;
  activity: ActivityRecorderService;
  configStore: AgentConfigStore;
  writeMemories?: ActivityAnalyzerDeps["writeMemories"];
  onAnalyzed?: ActivityAnalyzerDeps["onAnalyzed"];
  getEmbeddingRuntime?: () => Promise<EmbeddingModelRuntime | undefined>;
  getPermissions?: () => ActivityPermissionStatus | Promise<ActivityPermissionStatus>;
  openPermissions?: (pane: "screen-recording" | "accessibility") => Promise<void>;
}): ActivityHttpApiDependencies {
  return {
    agentDir: options.agentDir,
    loadSettings: () => options.activity.runtimeSettingsSnapshot(),
    setConfig: (patch) => options.activity.updateRuntimeSettings(patch),
    getModel: async () => await loadToolModel(options.configStore),
    getRuntimeSnapshot: () => options.activity.snapshot(),
    isCaptureRunning: () => options.activity.httpCaptureStatus().running,
    getFrontmost: () => options.activity.httpCaptureStatus().frontmost,
    getPermissions: options.getPermissions,
    getOperationSignal: () => options.activity.getOperationSignal(),
    start: async () => await options.activity.startRuntime(),
    stop: async () => {
      await options.activity.stopRuntime();
      return { running: false };
    },
    clear: async () => await options.activity.clear(),
    writeMemories: options.writeMemories,
    onAnalyzed: options.onAnalyzed,
    getEmbeddingRuntime: options.getEmbeddingRuntime,
    openPermissions: options.openPermissions
  };
}
