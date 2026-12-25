export type ActivityModelRuntime = "builtin-llama.cpp" | "provider";

export type ActivityStorageTier = "ephemeral" | "standard" | "important";

export type ActivitySnapshotStorageTier = "hot" | "warm" | "cold";

export type ActivitySource = "event" | "screenshot_fallback";

export type ActivityEventType =
  | "click"
  | "keypress"
  | "app_focus"
  | "browser_visit"
  | "window_title"
  | "lock"
  | "unlock"
  | "system";

export type ActivityServiceState =
  | "stopped"
  | "paused"
  | "running"
  | "permission_required"
  | "unavailable"
  | "error";

export interface ActivityAnalysisSnapshot {
  pending: number;
  failed: number;
  latestFailure?: { model?: string; error?: string };
}

export interface ActivityRuntimeSnapshot {
  state: ActivityServiceState;
  collectorAvailable: boolean;
  screenRecordingGranted: boolean;
  accessibilityGranted: boolean;
  fallbackAvailable: boolean;
  screenLocked: boolean;
  sessions: number;
  events: number;
  fallbackCaptures: number;
  storageBytes: number;
  recentSessions: ActivitySessionSummary[];
  analysis?: ActivityAnalysisSnapshot;
  currentSessionId?: string;
  currentApplication?: string;
  error?: string;
}

export interface ActivitySessionSummary {
  id: string;
  startedAt: string;
  endedAt?: string;
  snapshotCount: number;
  eventCount: number;
  applications: string[];
  analysisTitle?: string;
  analysisDescription?: string;
  analysisStatus?: string;
  analysisError?: string;
}
