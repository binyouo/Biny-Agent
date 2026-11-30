/** 输入框下方后台 Shell 任务条的纯展示与排序逻辑。 */
import type { BackgroundProcessSnapshot, BackgroundProcessState } from "../../../../../runtime/agentEvents.js";

export function isBackgroundProcessActive(state: BackgroundProcessState): boolean {
  return state === "starting" || state === "running";
}

export function sortBackgroundProcesses(processes: readonly BackgroundProcessSnapshot[]): BackgroundProcessSnapshot[] {
  return [...processes].sort((left, right) => {
    const leftActive = isBackgroundProcessActive(left.state) ? 0 : 1;
    const rightActive = isBackgroundProcessActive(right.state) ? 0 : 1;
    if (leftActive !== rightActive) return leftActive - rightActive;
    return right.startedAt.localeCompare(left.startedAt);
  });
}

export function formatBackgroundProcessDuration(startedAt: string, exitedAt: string | undefined, nowMs: number): string {
  const startMs = Date.parse(startedAt);
  if (!Number.isFinite(startMs)) return "";
  const endMs = exitedAt ? Date.parse(exitedAt) : nowMs;
  const elapsedSeconds = Math.max(0, Math.floor(((Number.isFinite(endMs) ? endMs : nowMs) - startMs) / 1_000));
  if (elapsedSeconds < 60) return `${elapsedSeconds}s`;
  const minutes = Math.floor(elapsedSeconds / 60);
  const seconds = elapsedSeconds % 60;
  if (minutes < 60) return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const remainMinutes = minutes % 60;
  return remainMinutes > 0 ? `${hours}h ${remainMinutes}m` : `${hours}h`;
}

export function backgroundTaskSummaryText(processes: readonly BackgroundProcessSnapshot[]): {
  label: string;
  runningCount: number;
  failedCount: number;
} {
  const runningCount = processes.filter((item) => isBackgroundProcessActive(item.state)).length;
  const failedCount = processes.filter((item) => item.state === "failed").length;
  if (runningCount > 0) {
    return { label: `${runningCount} 个后台任务运行中`, runningCount, failedCount };
  }
  if (failedCount > 0) {
    return { label: `${failedCount} 个后台任务失败`, runningCount, failedCount };
  }
  return { label: `${processes.length} 个后台任务已结束`, runningCount, failedCount };
}
