import type { ActivitySettings } from "./settings.js";
import type { ActivityStore } from "./store.js";

export interface ActivityOperation {
  signal: AbortSignal;
  checkpoint(): Promise<void>;
}

export function createActivityOperation(
  store: ActivityStore,
  settings: ActivitySettings,
  loadSettings: () => Promise<ActivitySettings>,
  parentSignal?: AbortSignal
): ActivityOperation {
  const cancelled = new AbortController();
  const signal = parentSignal ? AbortSignal.any([parentSignal, cancelled.signal]) : cancelled.signal;
  const revision = store.clearRevision();
  const scope = privacyScope(settings);
  return {
    signal,
    async checkpoint() {
      signal.throwIfAborted();
      try {
        if (store.clearRevision() !== revision) throw new Error("cleared");
        const current = await loadSettings();
        if (store.clearRevision() !== revision || privacyScope(current) !== scope) throw new Error("changed");
      } catch {
        cancelled.abort(new DOMException("Activity 数据或采集设置已改变，请重新发起操作。", "AbortError"));
      }
      signal.throwIfAborted();
    }
  };
}

function privacyScope(settings: ActivitySettings): string {
  return JSON.stringify([
    settings.outputDirectory, settings.enabled,
    [...settings.sensitiveApplications].sort()
  ]);
}
