import { access, readFile } from "node:fs/promises";
import { existsSync, watch, type FSWatcher } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import path from "node:path";
import { spawn, execFile, type ChildProcessWithoutNullStreams } from "node:child_process";
import { promisify } from "node:util";
import { ActivityCaptureEngine, type ActivityFrame } from "../../../activity/captureEngine.js";
import { ActivityNativeClient } from "./ActivityNativeClient.js";
import { desktopCaptureSchedule } from "../../../computer/captureSchedule.js";
import { createInterface, type Interface } from "node:readline";
import type { AgentConfigStore } from "../../../config/store.js";
import { globalAgentDir } from "../../../config/paths.js";
import { activitySettingsSchema, type ActivitySettings } from "../../../activity/settings.js";
import { ConfigRevisionConflictError } from "../../../config/versioned.js";
import { ActivityStore, type ActivitySearchResult } from "../../../activity/store.js";
import { redactActivityText } from "../../../activity/redaction.js";
import { createActivityOperation } from "../../../activity/operation.js";
import {
  analyzeActivitySession,
  analyzePendingActivitySessions,
  buildActivityReport,
  formatActivityDailyNote,
  type ActivityAnalyzerDeps,
  type ActivityReportResult
} from "../../../activity/analyzer.js";
import { buildActivitySummary, refreshActivitySummaryWithNarrative } from "../../../activity/summary.js";
import { narrateActivityReport } from "../../../activity/reportNarrative.js";
import { loadToolModel } from "../../../llm/toolModel.js";
import { generateActivitySuggestions, type ActivitySuggestionsResult } from "../../../activity/suggestions.js";
import { ActivityAnalysisScheduler } from "../../../activity/analysisScheduler.js";
import { ActivityModelBackoff } from "../../../activity/modelBackoff.js";
import { ActivityEmbeddingScheduler } from "../../../activity/embeddingScheduler.js";
import { precomputeActivityEmbeddings } from "../../../activity/semanticSearch.js";
import { writeDailyActivityNote } from "../../../activity/dailyNotes.js";
import {
  AppleScriptHelper, AppleScriptTimeoutError, BROWSER_POLL_TIMEOUT_MS, FRONT_WINDOW_TIMEOUT_MS, PRIVATE_WINDOW_MARK,
  getBrowserAppleScript, helperEnv, reportsPrivateWindows, runAppleScript, type FrontWindow
} from "../../../activity/alma/browserAppleScript.js";
import { invalidCustomRules, redactPII } from "../../../activity/alma/piiRedactor.js";
import { capturePace, DEEP_IDLE_MS, NO_POWER_LIMITS, parsePmset, type CapturePace, type PowerState } from "../../../activity/alma/recorderPolicy.js";
import type { ActivityRuntimeSnapshot, ActivityServiceState } from "../../../activity/types.js";
import type { EmbeddingModelRuntime } from "../../../llm/embedding/types.js";
import type {
  DesktopActivityApplication,
  DesktopActivitySessionDetail,
  DesktopActivitySettingsPatch,
  DesktopActivitySettingsUpdate,
  DesktopSystemSettingsPane
} from "../../protocol.js";

interface InputEventMessage {
  type: "event";
  occurredAt: string;
  eventType: string;
  application?: string;
  bundleId?: string;
  windowTitle?: string;
  url?: string;
  text?: string;
  mouseEventType?: string;
  mouseButton?: string;
  keyCode?: number;
  keyModifiers?: number;
  mouseX?: number;
  mouseY?: number;
  inputEventCount?: number;
  inputEventFirstAt?: string;
  fallbackReason?: string;
  titleSource?: "browser" | "window";
}

interface CaptureMessage {
  type: "capture";
  occurredAt: string;
  eventType?: string;
  application?: string;
  bundleId?: string;
  windowTitle?: string;
  text?: string;
  jpegBase64: string;
  ocrText?: string;
  inputEventCount?: number;
  fallbackReason?: string;
  captureTrigger?: string;
  width?: number;
  height?: number;
  captureId?: string;
  contentHash?: string;
  histogram?: number[];
  histogramChange?: number;
  pixelDiff?: number;
  privacyEpoch?: number;
}

interface OcrMessage {
  type: "ocr";
  captureId: string;
  ocrText?: string;
}

interface InputStatusMessage {
  type: "status";
  status: string;
  screenRecordingGranted: boolean;
  accessibilityGranted: boolean;
  fallbackAvailable?: boolean;
  screenLocked?: boolean;
  /** 距上次任意键鼠操作的毫秒数，不需要辅助功能权限。 */
  systemIdleMs?: number;
  currentApplication?: string;
  error?: string;
}

interface InputErrorMessage {
  type: "error";
  message: string;
}

type InputMessage = InputEventMessage | InputStatusMessage | InputErrorMessage;
type PersistableInputMessage = InputEventMessage;

const STORE_SNAPSHOT_TTL_MS = 30_000;

export interface ActivityRecorderServiceOptions {
  captureTimers?: {setInterval:typeof setInterval;clearInterval:typeof clearInterval};
  sessionIdleTimers?: {setTimeout:typeof setTimeout;clearTimeout:typeof clearTimeout};
  now?: () => number;
  readFrontmostBundle?: () => Promise<string | undefined>;
  hasScreenRecordingPermission?: () => Promise<boolean>;
  readBrowser?: (script:string) => Promise<string>;
  readFrontWindow?: (bundleId: string) => Promise<FrontWindow | null>;
  readPower?: () => Promise<PowerState>;
  encodeFrame?: (bytes: Buffer, quality: number) => Promise<ActivityFrame>;
  recompressSnapshot?: import("../../../activity/store.js").ActivitySnapshotCompressor;
  configStore: AgentConfigStore;
  agentDir?: string;
  inputMonitorPath: string | undefined;
  emit?: (snapshot: ActivityRuntimeSnapshot) => void;
  getEmbeddingRuntime?: () => Promise<EmbeddingModelRuntime | undefined>;
  captureDesktopScreen?: (maxWidth: number) => Promise<Buffer>;
  embeddingSchedulerTimers?: import("../../../activity/embeddingScheduler.js").ActivityEmbeddingSchedulerTimers;
  embeddingInitialDelayMs?: number;
  embeddingSweepIntervalMs?: number;
  dailySummaryTimers?: import("../../../activity/analysisScheduler.js").ActivityAnalysisSchedulerTimers;
  dailySummaryInitialDelayMs?: number;
  dailySummaryIntervalMs?: number;
  writeDailyNote?: typeof writeDailyActivityNote;
  writeMemories?: ActivityAnalyzerDeps["writeMemories"];
  onAnalyzed?: ActivityAnalyzerDeps["onAnalyzed"];
}

type ActivityCaptureOperation =
  | { kind: "frame"; epoch: number }
  | { kind: "ocr"; captureId: string; signal: AbortSignal; clearRevision: string };

export class ActivityRecorderService {
  private readonly captureTimerScheduler: {setInterval:typeof setInterval;clearInterval:typeof clearInterval};
  private readonly sessionIdleTimers: {setTimeout:typeof setTimeout;clearTimeout:typeof clearTimeout};
  private readonly now: () => number;
  private readonly readFrontmostBundle: () => Promise<string | undefined>;
  private readonly hasScreenRecordingPermission: () => Promise<boolean>;
  private readonly independentCaptureAvailable: boolean;
  private readonly readBrowser: (script:string) => Promise<string>;
  private readonly readFrontWindow: ((bundleId: string) => Promise<FrontWindow | null>) | undefined;
  private readonly readPower: () => Promise<PowerState>;
  private readonly browserHelper?: AppleScriptHelper;
  private power: PowerState = NO_POWER_LIMITS;
  private systemIdleMs = 0;
  private readonly store = new ActivityStore();
  private readonly configStore: AgentConfigStore;
  private readonly agentDir: string;
  private readonly inputMonitorPath: string | undefined;
  private readonly emit: ((snapshot: ActivityRuntimeSnapshot) => void) | undefined;
  private readonly nativeClient?: ActivityNativeClient;
  private readonly captureEngine?: ActivityCaptureEngine;
  private readonly recompressSnapshot?: import("../../../activity/store.js").ActivitySnapshotCompressor;
  private captureTimers: ReturnType<typeof setInterval>[] = [];
  private captureTimer?: ReturnType<typeof setTimeout>;
  private keypressFlushTimer?: ReturnType<typeof setTimeout>;
  private typingTimer?: ReturnType<typeof setTimeout>;
  private pendingKey?: InputEventMessage;
  private pendingTrigger?: string;
  private captureOperation: ActivityCaptureOperation | undefined;
  private frameCount = 0;
  /** 当前画面的文字已经写进这个活动会话。 */
  private ocrReadSession: string | undefined;
  private captureEpoch = 0;
  private foregroundBundle?: string;
  private foregroundTitle?: string;
  private lastSensitiveEventAt = -Infinity;
  private sensitiveMarkerQueued = false;
  private browserLastVisit?: string;
  private browserPollRequest?: object;
  private browserPollFailures = new Map<string, number>();
  private browserPollDisabled = new Set<string>();
  private child?: ChildProcessWithoutNullStreams;
  private output?: Interface;
  private sessionId?: string;
  private recordingRevision?: string;
  private configWatcher?: FSWatcher;
  private configRefreshTimer?: ReturnType<typeof setTimeout>;
  private sessionIdleTimer?: ReturnType<typeof setTimeout>;
  private sessionIdleEpoch = 0;
  private snapshotRotationInitialTimer?: ReturnType<typeof setTimeout>;
  private snapshotRotationTimer?: ReturnType<typeof setInterval>;
  private snapshotRotation?: { controller: AbortController; task: Promise<void> };
  private settings?: ActivitySettings;
  private persistedActivitySettings?: ActivitySettings;
  private runtimeConfig?: ActivitySettings;
  private runtimeRunning = false;
  private currentApplication?: string;
  private state: ActivityServiceState = "stopped";
  private error?: string;
  private screenRecordingGranted = false;
  private accessibilityGranted = false;
  private fallbackAvailable = false;
  private screenLocked = false;
  private dailySummaryInFlight = false;
  private lastInputAt?: number;
  private operationTail = Promise.resolve();
  private stopEpoch = 0;
  private analysisAbort = new AbortController();
  private readonly analysisScheduler: ActivityAnalysisScheduler;
  /** 会话分析与日报共用同一工具模型，失败退避也共用，避免两路各自撞墙。 */
  private readonly modelBackoff: ActivityModelBackoff;
  private readonly embeddingScheduler: ActivityEmbeddingScheduler;
  private readonly getEmbeddingRuntime: (() => Promise<EmbeddingModelRuntime | undefined>) | undefined;
  private readonly dailySummaryTimers: import("../../../activity/analysisScheduler.js").ActivityAnalysisSchedulerTimers;
  private readonly dailySummaryInitialDelayMs: number;
  private readonly dailySummaryIntervalMs: number;
  private readonly writeDailyNote: typeof writeDailyActivityNote;
  private readonly writeMemories: ActivityAnalyzerDeps["writeMemories"];
  private readonly onAnalyzed: ActivityAnalyzerDeps["onAnalyzed"];
  private dailySummaryInitialTimer?: ReturnType<typeof setTimeout>;
  private dailySummaryTimer?: ReturnType<typeof setTimeout>;
  private inputMonitorStopping = false;
  private bufferedInputMessages: PersistableInputMessage[] = [];
  private pendingOcrCaptures = new Map<string, string>();
  /** 写错或执行超时的脱敏规则。状态上报会清空 error，所以单独保存。 */
  private redactRuleProblem?: string;
  private storeSnapshotCache?: {
    at: number;
    data: ReturnType<ActivityStore["snapshot"]>;
  };

  constructor(options: ActivityRecorderServiceOptions) {
    this.captureTimerScheduler = options.captureTimers ?? {setInterval,clearInterval};
    this.sessionIdleTimers = options.sessionIdleTimers ?? {setTimeout,clearTimeout};
    this.now = options.now ?? Date.now;
    this.modelBackoff = new ActivityModelBackoff(this.now);
    this.readFrontmostBundle = options.readFrontmostBundle ?? readMacFrontmostBundle;
    this.hasScreenRecordingPermission = options.hasScreenRecordingPermission ?? checkMacScreenRecordingPermission;
    this.independentCaptureAvailable = process.platform === "darwin"
      || (options.readFrontmostBundle !== undefined && options.hasScreenRecordingPermission !== undefined);
    const browserHelperPath = options.inputMonitorPath && path.join(path.dirname(options.inputMonitorPath), "activity-browser-tab");
    if (process.platform === "darwin" && browserHelperPath && existsSync(browserHelperPath)) this.browserHelper = new AppleScriptHelper(browserHelperPath);
    const browserHelper = this.browserHelper;
    this.readBrowser = options.readBrowser ?? (async script => browserHelper
      ? await browserHelper.run(script, BROWSER_POLL_TIMEOUT_MS)
      : await runAppleScript(script, BROWSER_POLL_TIMEOUT_MS));
    this.readFrontWindow = options.readFrontWindow
      ?? (browserHelper && (async bundleId => await browserHelper.frontWindow(bundleId, FRONT_WINDOW_TIMEOUT_MS)));
    this.readPower = options.readPower ?? readMacPower;
    this.configStore = options.configStore;
    this.agentDir = options.agentDir ?? globalAgentDir();
    this.inputMonitorPath = options.inputMonitorPath;
    this.recompressSnapshot = options.recompressSnapshot;
    if (options.encodeFrame && (options.captureDesktopScreen || options.inputMonitorPath)) {
      const client = options.inputMonitorPath
        ? new ActivityNativeClient(path.dirname(options.inputMonitorPath), path.join(this.agentDir, ".activity-capture"))
        : undefined;
      this.nativeClient = client;
      this.captureEngine = new ActivityCaptureEngine({
        now: this.now,
        native: (width, quality) => client?.capture(width, quality) ?? Promise.reject(new Error("Native capture unavailable")),
        appshot: async width => {
          const bundle = this.foregroundBundle;
          if (!client || !bundle) throw new Error("appshot_frontmost_unavailable");
          return await client.captureAppshot(width, bundle, this.settings?.sensitiveApplications ?? []);
        },
        desktop: options.captureDesktopScreen,
        frame: options.encodeFrame
      });
    }
    this.emit = options.emit;
    this.getEmbeddingRuntime = options.getEmbeddingRuntime;
    this.dailySummaryTimers = options.dailySummaryTimers ?? {
      setTimeout: (callback, ms) => setTimeout(callback, ms),
      clearTimeout: (handle) => clearTimeout(handle)
    };
    this.dailySummaryInitialDelayMs = options.dailySummaryInitialDelayMs ?? 120_000;
    this.dailySummaryIntervalMs = options.dailySummaryIntervalMs ?? 15 * 60 * 1_000;
    this.writeDailyNote = options.writeDailyNote ?? writeDailyActivityNote;
    this.writeMemories = options.writeMemories;
    this.onAnalyzed = options.onAnalyzed;
    this.analysisScheduler = new ActivityAnalysisScheduler({
      run: () => this.runAnalysisSweep(),
      isUserActive: () => this.isUserActive()
    });
    this.embeddingScheduler = new ActivityEmbeddingScheduler({
      run: () => this.runEmbeddingSweep(),
      isUserActive: () => this.isUserActive(),
      initialDelayMs: options.embeddingInitialDelayMs,
      sweepIntervalMs: options.embeddingSweepIntervalMs,
      timers: options.embeddingSchedulerTimers
    });
  }

  async initialize(): Promise<void> {
    await this.enqueue(() => this.loadSettingsAndWatch());
  }

  async refresh(): Promise<void> {
    this.analysisAbort.abort();
    await this.enqueue(() => this.loadSettingsAndWatch());
  }

  async stop(): Promise<void> {
    this.stopEpoch++;
    this.stopBackgroundResources();
    const failures: unknown[] = [];
    try {
      await this.enqueue(async () => {
        this.stopBackgroundResources();
        await this.stopInternal();
      });
    } catch (error) { failures.push(error); }
    try { await this.nativeClient?.stop(); } catch (error) { failures.push(error); }
    if (failures.length) throw new AggregateError(failures, "Activity 清理失败");
  }

  private stopBackgroundResources(): void {
    this.configWatcher?.close();
    this.configWatcher = undefined;
    if (this.configRefreshTimer) clearTimeout(this.configRefreshTimer);
    this.configRefreshTimer = undefined;
    this.analysisScheduler.stop();
    this.embeddingScheduler.stop();
    this.analysisAbort.abort();
    this.snapshotRotation?.controller.abort();
  }

  snapshot(forceRefresh = true): ActivityRuntimeSnapshot {
    return structuredClone(this.createSnapshot(forceRefresh));
  }

  async retryFailedAnalysis(): Promise<{ queued: number; snapshot: ActivityRuntimeSnapshot }> {
    return await this.enqueue(async () => {
      if (!await loadToolModel(this.configStore)) throw new Error("暂无可用工具模型，请先在通用设置中选择工具模型。");
      const queued = this.store.retryFailedAnalysis();
      this.invalidateStoreSnapshot();
      const snapshot = this.snapshot();
      this.emit?.(snapshot);
      return { queued, snapshot };
    });
  }

  /** 用当前工具模型重新分析一个已结束的会话。失败时抛出原因，已有的成功结果保留。 */
  async reanalyzeSession(sessionId: string): Promise<ActivityRuntimeSnapshot> {
    const signal = this.analysisAbort.signal;
    const model = await loadToolModel(this.configStore);
    if (!model) throw new Error("暂无可用工具模型，请先在通用设置中选择工具模型。");
    const settings = await this.runtimeSettingsSnapshot();
    const store = new ActivityStore();
    await store.open(settings.outputDirectory, this.agentDir);
    try {
      const operation = createActivityOperation(store, settings, () => this.runtimeSettingsSnapshot(), signal);
      const outcome = await analyzeActivitySession({ store, model, ...operation, writeMemories: this.writeMemories, onAnalyzed: this.onAnalyzed }, sessionId, true);
      if (outcome.status === "error") throw new Error(`重新分析失败：${redactActivityText(outcome.error) ?? "模型没有返回可用的结果"}`);
      if (outcome.status === "skipped") {
        throw new Error(outcome.reason === "session_not_ended" ? "会话还没有结束或已被清理。" : "会话内容刚刚有变化，请再试一次。");
      }
    } finally {
      await store.close();
      this.invalidateStoreSnapshot();
      this.publish();
    }
    return this.snapshot();
  }

  httpCaptureStatus(): { running: boolean; frontmost: { bundleId: string | null; appName: string | null } } {
    const bundleId = this.foregroundBundle ?? null;
    return {
      running: this.child !== undefined || this.captureTimers.length > 0,
      frontmost: {
        bundleId,
        appName: this.currentApplication && this.currentApplication !== bundleId ? this.currentApplication : null
      }
    };
  }

  private async loadSettingsAndWatch(): Promise<void> {
    let config = await this.configStore.load();
    const watcher = this.watchConfig();
    try {
      if (watcher) config = await this.configStore.load();
      this.persistedActivitySettings = config.activity;
      this.runtimeConfig = config.activity;
      this.runtimeRunning = config.activity.enabled;
      await this.applySettings(config.activity);
    } catch (error) {
      if (watcher && this.configWatcher === watcher) {
        watcher.close();
        this.configWatcher = undefined;
        if (this.configRefreshTimer) clearTimeout(this.configRefreshTimer);
        this.configRefreshTimer = undefined;
      }
      throw error;
    }
  }

  private watchConfig(): FSWatcher | undefined {
    const configPath = this.configStore.configPath?.();
    if (!configPath || this.configWatcher) return;
    const watcher = watch(path.dirname(configPath), { persistent: false }, (_event, filename) => {
      if (filename !== null && String(filename) !== path.basename(configPath)) return;
      if (this.configRefreshTimer) clearTimeout(this.configRefreshTimer);
      this.configRefreshTimer = setTimeout(() => {
        this.configRefreshTimer = undefined;
        void this.enqueue(async () => {
          if (this.configWatcher !== watcher) return;
          try {
            const config = await this.configStore.load();
            if (this.configWatcher !== watcher) return;
            if (!isDeepStrictEqual(config.activity, this.persistedActivitySettings)) {
              this.persistedActivitySettings = config.activity;
              this.runtimeConfig = config.activity;
              this.runtimeRunning = config.activity.enabled;
              await this.applySettings(config.activity);
            } else if (this.state === "error" && this.settings) {
              await this.applySettings(this.settings);
            }
          } catch (error) {
            if (this.configWatcher !== watcher) return;
            this.analysisScheduler.stop();
            this.embeddingScheduler.stop();
            this.analysisAbort.abort();
            await this.stopInternal();
            this.setState("error", safeError(error));
          }
        }).catch((error: unknown) => this.setState("error", safeError(error)));
      }, 100);
      this.configRefreshTimer.unref?.();
    });
    watcher.on("error", (error) => {
      void this.stop().then(() => this.setState("error", safeError(error)));
    });
    this.configWatcher = watcher;
    return watcher;
  }

  async settingsSnapshot(): Promise<DesktopActivitySettingsUpdate> {
    if (!this.configStore.loadVersioned) throw new Error("当前配置存储不支持 Activity 版本快照。");
    const { config, revision } = await this.configStore.loadVersioned();
    return { activity: structuredClone(config.activity), configRevision: revision };
  }

  async applications(): Promise<DesktopActivityApplication[]> {
    if (process.platform !== "darwin" || !this.nativeClient) throw new Error("应用列表仅在 macOS 桌面端可用。");
    const config = await this.configStore.load();
    return await this.nativeClient.applications(config.activity.sensitiveApplications);
  }

  async runtimeSettingsSnapshot(): Promise<ActivitySettings> {
    return structuredClone(this.runtimeConfig ?? (await this.configStore.load()).activity);
  }

  async updateRuntimeSettings(patch: DesktopActivitySettingsPatch): Promise<ActivitySettings> {
    return await this.enqueue(async () => {
      const current = this.runtimeConfig ?? (await this.configStore.load()).activity;
      const next = activitySettingsSchema.parse({ ...current, ...patch });
      this.runtimeRunning = this.runtimeRunning && next.enabled;
      this.runtimeConfig = next;
      await this.applySettings({ ...next, enabled: this.runtimeRunning });
      return structuredClone(next);
    });
  }

  async startRuntime(): Promise<ActivityRuntimeSnapshot> {
    return await this.enqueue(async () => {
      const config = this.runtimeConfig ?? (await this.configStore.load()).activity;
      this.runtimeConfig = config;
      this.runtimeRunning = true;
      await this.applySettings({ ...config, enabled: true });
      return this.snapshot();
    });
  }

  async stopRuntime(): Promise<void> {
    await this.enqueue(async () => {
      const config = this.runtimeConfig ?? (await this.configStore.load()).activity;
      this.runtimeConfig = config;
      this.runtimeRunning = false;
      await this.applySettings({ ...config, enabled: false });
    });
  }

  /** 采集设置只存在全局配置里。从项目的设置页修改时，前后的版本都按这个项目实际生效的配置计算。 */
  async updateSettings(
    patch: DesktopActivitySettingsPatch,
    expectedConfigRevision: string,
    workspaceRoot?: string
  ): Promise<DesktopActivitySettingsUpdate> {
    const stopEpoch = this.stopEpoch;
    const loadVersioned = this.configStore.loadVersioned?.bind(this.configStore);
    const saveVersioned = this.configStore.saveVersioned?.bind(this.configStore);
    if (loadVersioned === undefined || saveVersioned === undefined) {
      throw new Error("当前配置存储不支持 Activity 即时更新。");
    }
    const current = await loadVersioned();
    const seen = workspaceRoot === undefined ? current : await loadVersioned(workspaceRoot);
    if (seen.revision !== expectedConfigRevision) {
      throw new ConfigRevisionConflictError(expectedConfigRevision, seen.revision);
    }
    const next = {
      ...current.config,
      activity: activitySettingsSchema.parse({ ...current.config.activity, ...patch })
    };
    const saved = await saveVersioned(next, current.revision);
    if (stopEpoch === this.stopEpoch) {
      if (!this.onlyStorageLimitChanged(saved.config.activity)) this.analysisAbort.abort();
      await this.enqueue(async () => {
        if (stopEpoch !== this.stopEpoch) return;
        this.persistedActivitySettings = saved.config.activity;
        this.runtimeConfig = saved.config.activity;
        this.runtimeRunning = saved.config.activity.enabled;
        await this.applySettings(saved.config.activity);
      });
    }
    return {
      activity: structuredClone(saved.config.activity),
      configRevision: workspaceRoot === undefined ? saved.revision : (await loadVersioned(workspaceRoot)).revision
    };
  }

  getOperationSignal(): AbortSignal {
    return this.analysisAbort.signal;
  }

  async search(query: string, limit = 20): Promise<ActivitySearchResult[]> {
    return await this.enqueue(async () => this.store.search(query, limit));
  }

  async sessionDetail(sessionId: string): Promise<DesktopActivitySessionDetail | undefined> {
    return await this.enqueue(async () => {
      const detail = this.store.getSessionDetail(sessionId);
      if (!detail) return undefined;
      return {
        id: detail.id,
        startedAt: detail.startedAt,
        endedAt: detail.endedAt,
        eventCount: detail.eventCount,
        events: detail.events.map(({ snapshotPath: _snapshotPath, ...event }) => event),
        snapshots: detail.snapshots,
        analysis: detail.analysis
      };
    });
  }

  async snapshotPreview(snapshotId: string): Promise<string | undefined> {
    return await this.enqueue(async () => {
      const snapshotPath = this.store.getSnapshotPath(snapshotId);
      if (!snapshotPath) return undefined;
      const bytes = await readFile(snapshotPath);
      if (bytes.byteLength > 20 * 1024 * 1024) return undefined;
      return `data:image/jpeg;base64,${bytes.toString("base64")}`;
    });
  }

  async buildReport(date?: string): Promise<ActivityReportResult> {
    const signal = this.analysisAbort.signal;
    signal.throwIfAborted();
    const model = await loadToolModel(this.configStore);
    signal.throwIfAborted();
    const settings = await this.runtimeSettingsSnapshot();

    const store = new ActivityStore();
    await store.open(settings.outputDirectory, this.agentDir);
    try {
      const operation = createActivityOperation(store, settings, () => this.runtimeSettingsSnapshot(), signal);
      const skeleton = await buildActivityReport({ store, ...operation }, date ?? "today");
      const result = await narrateActivityReport(skeleton, { model: skeleton.cached ? undefined : model, store, ...operation });
      await operation.checkpoint();
      await this.writeDailyNote(result.date, formatActivityDailyNote(result), { checkpoint: operation.checkpoint });
      return result;
    } finally {
      await store.close();
    }
  }

  async suggestions(): Promise<ActivitySuggestionsResult> {
    const signal = this.analysisAbort.signal;
    signal.throwIfAborted();
    const model = await loadToolModel(this.configStore);
    signal.throwIfAborted();
    const settings = await this.runtimeSettingsSnapshot();
    const store = new ActivityStore();
    await store.open(settings.outputDirectory, this.agentDir);
    try {
      const operation = createActivityOperation(store, settings, () => this.runtimeSettingsSnapshot(), signal);
      return await generateActivitySuggestions({ store, model, ...operation });
    } finally {
      await store.close();
    }
  }

  private async runEmbeddingSweep(): Promise<void> {
    if (!this.getEmbeddingRuntime) return;
    const signal = this.analysisAbort.signal;
    signal.throwIfAborted();
    const settings = await this.runtimeSettingsSnapshot();
    signal.throwIfAborted();
    const store = new ActivityStore();
    await store.open(settings.outputDirectory, this.agentDir);
    try {
      await precomputeActivityEmbeddings({
        store,
        getEmbeddingRuntime: this.getEmbeddingRuntime,
        ...createActivityOperation(store, settings, () => this.runtimeSettingsSnapshot(), signal)
      });
    } finally {
      await store.close();
    }
  }

  private async runAnalysisSweep(): Promise<void> {
    const signal = this.analysisAbort.signal;
    signal.throwIfAborted();
    const model = await loadToolModel(this.configStore);
    signal.throwIfAborted();
    const settings = await this.runtimeSettingsSnapshot();

    if (model && this.modelBackoff.blocked(model)) return;
    const store = new ActivityStore();
    await store.open(settings.outputDirectory, this.agentDir);
    try {
      const operation = createActivityOperation(store, settings, () => this.runtimeSettingsSnapshot(), signal);
      const result = await analyzePendingActivitySessions({ store, model, ...operation, writeMemories: this.writeMemories, onAnalyzed: this.onAnalyzed });
      if (model && result.serviceUnavailable) this.modelBackoff.recordFailure(model);
      else if (model && result.analyzed > 0) this.modelBackoff.recordSuccess(model);
    } finally {
      await store.close();
    }
  }

  async requestPermission(permission: DesktopSystemSettingsPane): Promise<void> {
    const inputMonitorPath = this.inputMonitorPath;
    if (inputMonitorPath === undefined) return;
    await this.enqueue(async () => {
      if (this.child !== undefined) {
        this.send({ type: "request_permission", permission });
        return;
      }
      await requestStandalonePermission(inputMonitorPath, permission);
    });
  }

  async clear(): Promise<ActivityRuntimeSnapshot> {
    const previousState = this.state;
    const shouldRestart = previousState !== "stopped" && this.settings?.enabled === true;
    this.analysisScheduler.stop();
    this.embeddingScheduler.stop();
    this.analysisAbort.abort();
    await this.enqueue(async () => {
      await this.stopInternal();
      try {
        await this.store.clear();
      } finally {
        // 有截图没删掉时也要恢复原来的记录状态，失败原因照常返回。
        this.invalidateStoreSnapshot();
        if (shouldRestart && this.settings) {
          await this.applySettings(this.settings);
        } else if (previousState !== "stopped") {
          this.resetAbortControllerIfNeeded();
          this.setState(previousState);
        }
      }
    });
    this.publish();
    return this.snapshot();
  }

  private onlyStorageLimitChanged(next: ActivitySettings): boolean {
    return this.settings !== undefined && this.settings.maxStorageMb !== next.maxStorageMb
      && isDeepStrictEqual({ ...this.settings, maxStorageMb: next.maxStorageMb }, next);
  }

  private async applySettings(nextSettings: ActivitySettings): Promise<void> {
    if (!this.analysisAbort.signal.aborted && this.onlyStorageLimitChanged(nextSettings)
      && this.recordingRevision !== undefined && this.recordingRevision === this.store.clearRevision()) {
      this.settings = nextSettings;
      return;
    }
    if (!this.analysisAbort.signal.aborted && isDeepStrictEqual(this.settings, nextSettings)
      && this.child && this.state === "running" && this.recordingRevision === this.store.clearRevision()) return;
    this.analysisScheduler.stop();
    this.embeddingScheduler.stop();
    this.analysisAbort.abort();
    await this.stopInternal();
    this.resetAbortControllerIfNeeded();
    this.settings = nextSettings;
    const invalidRules = invalidCustomRules(nextSettings.ocrRedactRules);
    this.redactRuleProblem = invalidRules.length ? `脱敏规则第 ${invalidRules.join("、")} 条不是有效的正则表达式，已按原文匹配。` : undefined;
    this.invalidateStoreSnapshot();
    this.recordingRevision = undefined;
    try {
      await this.store.open(nextSettings.outputDirectory, this.agentDir);
      await this.store.reconcileSnapshotFiles();
      this.store.closeOpenSessions();
      this.recordingRevision = this.store.clearRevision();
    } catch (error) {
      this.analysisScheduler.stop();
      this.embeddingScheduler.stop();
      this.setState("error", safeError(error));
      return;
    }
    if (!nextSettings.enabled) {
      this.analysisScheduler.stop();
      this.embeddingScheduler.stop();
      this.setState("paused");
      return;
    }
    this.analysisScheduler.start();
    this.embeddingScheduler.start();
    this.scheduleDailySummaryCheck();
    if (this.inputMonitorPath === undefined) {
      this.startCaptureWithoutInput(nextSettings, "Activity 输入监听不可用");
      return;
    }
    try {
      await access(this.inputMonitorPath);
      await this.startInputMonitor(nextSettings);
    } catch (error) {
      await this.stopInternal();
      this.scheduleDailySummaryCheck();
      this.startCaptureWithoutInput(nextSettings, `Activity 输入监听不可用：${safeError(error)}`);
    }
  }

  private startCaptureWithoutInput(settings: ActivitySettings, reason: string): void {
    this.screenRecordingGranted = false;
    this.fallbackAvailable = false;
    if (!this.captureEngine || !this.independentCaptureAvailable) {
      this.setState("unavailable", reason);
      return;
    }
    this.captureEngine.restart();
    this.scheduleSnapshotRotation();
    this.startCaptureTimers(settings);
    this.setState("error", `${reason}；截图等待独立验证屏幕权限和前台应用。`);
  }

  private async startInputMonitor(settings: ActivitySettings): Promise<void> {
    this.captureEngine?.restart();
    const child = spawn(this.inputMonitorPath!, [], { stdio: ["pipe", "pipe", "pipe"], env: helperEnv() });
    this.child = child;
    this.output = createInterface({ input: child.stdout });
    this.output.on("line", (line) => this.handleInputLine(line));
    child.stderr.on("data", (chunk: Buffer) => {
      const message = chunk.toString("utf8").trim();
      if (message) this.error = message.slice(0, 500);
    });
    child.stdin.on("error", (error) => {
      if (this.child !== child) return;
      if (this.inputMonitorStopping && (error as NodeJS.ErrnoException).code === "EPIPE") return;
      this.setState("error", safeError(error));
    });
    child.once("error", (error) => {
      if (this.child !== child) return;
      this.output?.close();
      this.output = undefined;
      this.child = undefined;
      this.endCurrentSession(new Date().toISOString());
      this.startCaptureWithoutInput(settings, `Activity 输入监听启动失败：${safeError(error)}`);
    });
    child.once("exit", (code, signal) => {
      if (this.child !== child) return;
      if (this.inputMonitorStopping || this.state === "stopped") return;
      this.output?.close();
      this.output = undefined;
      this.child = undefined;
      this.endCurrentSession(new Date().toISOString());
      this.screenRecordingGranted = false;
      this.fallbackAvailable = false;
      this.setState("error", `Activity 输入监听已退出（code=${code ?? "-"}, signal=${signal ?? "-"}）；截图等待独立验证屏幕权限和前台应用。`);
    });
    this.send({ type: "start", settings });
    this.setState("running");
    this.scheduleSnapshotRotation();
    this.startCaptureTimers(settings);
  }

  private async stopInternal(): Promise<void> {
    const rotation = this.snapshotRotation;
    rotation?.controller.abort();
    this.clearSnapshotRotationTimer();
    this.captureEpoch++;
    this.browserHelper?.stop();
    this.power = NO_POWER_LIMITS;
    this.systemIdleMs = 0;
    this.browserPollRequest = undefined;
    this.browserPollFailures.clear();
    this.browserPollDisabled.clear();
    this.browserLastVisit = undefined;
    this.captureTimers.forEach(timer => this.captureTimerScheduler.clearInterval(timer));
    this.captureTimers = [];
    if (this.captureTimer) clearTimeout(this.captureTimer);
    if (this.typingTimer) clearTimeout(this.typingTimer);
    if (this.keypressFlushTimer) clearTimeout(this.keypressFlushTimer);
    this.keypressFlushTimer = undefined;
    this.captureTimer = undefined;
    this.typingTimer = undefined;
    this.pendingTrigger = undefined;
    this.lastSensitiveEventAt = -Infinity;
    this.sensitiveMarkerQueued = false;
    this.captureEngine?.resetBaseline();
    if (this.pendingKey) { await this.persistEvent(this.pendingKey); this.pendingKey = undefined; }
    this.clearSessionIdleTimer();
    this.clearDailySummaryTimer();
    const child = this.child;
    this.state = "stopped";
    this.error = undefined;
    this.screenLocked = false;
    this.lastInputAt = undefined;
    this.inputMonitorStopping = child !== undefined;
    try {
      if (child) {
        await new Promise<void>((resolve, reject) => {
          const finish = (error?: Error): void => {
            clearTimeout(termTimer); clearTimeout(killTimer); clearTimeout(deadline);
            child.off("close", onClose);
            if (error) reject(error); else resolve();
          };
          const onClose = (): void => finish();
          const termTimer = setTimeout(() => { child.kill("SIGTERM"); }, 1_000);
          const killTimer = setTimeout(() => { child.kill("SIGKILL"); }, 2_000);
          const deadline = setTimeout(() => finish(new Error("输入监听进程未能退出")), 3_000);
          child.once("close", onClose);
          if (!child.killed) this.send({ type: "stop" }, child);
          if (!child.stdin.writableEnded) child.stdin.end();
        });
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      await this.drainBufferedInputMessages();
    } finally {
      this.inputMonitorStopping = false;
      await rotation?.task;
    }
    this.output?.close();
    this.output = undefined;
    this.child = undefined;
    this.screenRecordingGranted = false;
    this.accessibilityGranted = false;
    this.fallbackAvailable = false;
    this.pendingOcrCaptures.clear();
    this.endCurrentSession(new Date().toISOString());
  }

  private async drainBufferedInputMessages(): Promise<void> {
    while (this.bufferedInputMessages.length > 0) {
      const messages = this.bufferedInputMessages.splice(0);
      for (const message of messages) {
        await this.persistInputMessage(message, this.child);
      }
    }
  }

  private async persistInputMessage(message: PersistableInputMessage, child: ChildProcessWithoutNullStreams | undefined): Promise<boolean> {
    if (!child || child !== this.child) return false;
    try {
      if (this.recordingRevision !== this.store.clearRevision()) {
        if (!this.inputMonitorStopping) await this.applySettings(this.settings ?? await this.runtimeSettingsSnapshot());
        return false;
      }
      return await this.persistEvent(message);
    } catch (error) {
      this.setState("error", safeError(error));
      return false;
    }
  }

  handlePowerEvent(event: "lock-screen" | "unlock-screen" | "suspend" | "resume"): void {
    if (!this.settings?.enabled || (this.state !== "running" && this.state !== "error" && this.state !== "permission_required")) return;
    this.captureEpoch++;
    if (event === "unlock-screen" || event === "resume") {
      this.screenLocked = false;
      this.captureEngine?.resetBaseline();
      this.publish();
      return;
    }
    this.flushPendingKeypress();
    this.screenLocked = true;
    const occurredAt = new Date().toISOString();
    const revision = this.recordingRevision;
    void this.enqueue(async () => {
      if (revision !== this.store.clearRevision()) return;
      if (this.sessionId) this.store.recordEvent({sessionId:this.sessionId,occurredAt,eventType:"lock",via:"powerMonitor"});
      this.endCurrentSession(occurredAt);
      this.publish();
    }).catch((error: unknown) => this.setState("error", safeError(error)));
    this.publish();
  }

  private flushPendingKeypress(): void {
    if (this.keypressFlushTimer) clearTimeout(this.keypressFlushTimer);
    this.keypressFlushTimer = undefined;
    const event = this.pendingKey;
    this.pendingKey = undefined;
    const child = this.child;
    if (event) void this.enqueue(async () => await this.persistInputMessage(event, child));
  }

  private handleInputLine(line: string): void {
    let message: InputMessage;
    try {
      message = JSON.parse(line) as InputMessage;
    } catch {
      this.setState("error", "Activity 输入监听 返回了无效 JSON。");
      return;
    }
    if (message.type === "event") {
      if (message.eventType !== "keypress") this.flushPendingKeypress();
      const enteringSensitive = message.bundleId !== undefined && message.bundleId !== this.foregroundBundle
        && this.settings?.sensitiveApplications.includes(message.bundleId);
      if (message.bundleId !== undefined && message.bundleId !== this.foregroundBundle) this.foregroundTitle = undefined;
      this.foregroundBundle = message.bundleId ?? this.foregroundBundle;
      this.currentApplication = message.application ?? this.currentApplication;
      this.foregroundTitle = message.windowTitle ?? this.foregroundTitle;
      if (this.screenLocked && message.eventType !== "unlock" && message.eventType !== "lock") return;
      if (this.foregroundBundle && this.settings?.sensitiveApplications.includes(this.foregroundBundle)
        && message.eventType !== "lock" && message.eventType !== "unlock") {
        if (message.eventType === "keypress") this.flushPendingKeypress();
        if (this.typingTimer) clearTimeout(this.typingTimer);
        this.typingTimer = undefined;
        if (enteringSensitive) {
          this.captureEpoch++;
          this.captureEngine?.resetBaseline();
          if (this.captureTimer) clearTimeout(this.captureTimer);
          this.captureTimer = undefined;
          this.pendingTrigger = undefined;
        }
        if (!this.inputMonitorStopping && !this.sensitiveMarkerQueued && this.now() - this.lastSensitiveEventAt >= 5_000) {
          const child = this.child;
          const marker: PersistableInputMessage = {
            type: "event", eventType: "system", occurredAt: message.occurredAt,
            application: message.application ?? this.currentApplication, fallbackReason: "sensitive_app"
          };
          this.sensitiveMarkerQueued = true;
          void this.enqueue(async () => {
            try {
              if (this.now() - this.lastSensitiveEventAt < 5_000) return;
              if (await this.persistInputMessage(marker, child)) this.lastSensitiveEventAt = this.now();
            } finally { this.sensitiveMarkerQueued = false; }
          }).catch((error: unknown) => {
            this.sensitiveMarkerQueued = false;
            this.setState("error", safeError(error));
          });
        }
        return;
      }
      if (message.eventType === "keypress") {
        if (this.inputMonitorStopping) {
          this.bufferedInputMessages.push(message);
          return;
        }
        this.lastInputAt = Date.parse(message.occurredAt);
        void this.enqueue(async () => { this.ensureSession(message.occurredAt); this.touchSession(); });
        this.pendingKey = { ...message, inputEventFirstAt: this.pendingKey?.inputEventFirstAt ?? message.occurredAt,
          inputEventCount: (this.pendingKey?.inputEventCount ?? 0) + (message.inputEventCount ?? 1) };
        if ((this.pendingKey.inputEventCount ?? 0) >= 40) this.flushPendingKeypress();
        else if (!this.keypressFlushTimer) this.keypressFlushTimer = setTimeout(() => this.flushPendingKeypress(), 1000);
        if (this.typingTimer) clearTimeout(this.typingTimer);
        this.typingTimer = setTimeout(() => { void this.capture("typing_pause"); }, this.settings?.inputPauseMs ?? 1200);
        return;
      }
      if (message.eventType === "app_focus" || message.eventType === "unlock") { this.captureEpoch++; this.captureEngine?.resetBaseline(); }
      if (message.eventType === "lock") { this.captureEpoch++; this.screenLocked = true; }
      if (message.eventType === "click" || message.eventType === "app_focus") this.scheduleCapture(message.eventType);
    }
    if (message.type === "event") {
      if (this.inputMonitorStopping) {
        this.bufferedInputMessages.push(message);
        return;
      }
      const child = this.child;
      void this.enqueue(async () => await this.persistInputMessage(message, child));
      return;
    }
    if (message.type === "status") {
      this.screenRecordingGranted = message.screenRecordingGranted;
      this.accessibilityGranted = message.accessibilityGranted;
      this.fallbackAvailable = message.fallbackAvailable ?? message.screenRecordingGranted;
      if (message.screenLocked === true) this.screenLocked = true;
      this.systemIdleMs = message.systemIdleMs ?? 0;
      if (this.inputMonitorStopping) return;
      if (!this.foregroundBundle) this.currentApplication = message.currentApplication ?? this.currentApplication;
      if (message.status === "paused") this.setState("paused", message.error);
      else if (message.status === "stopped") this.setState("stopped", message.error);
      else if (message.status === "unavailable") this.setState("unavailable", message.error);
      else if (message.status === "permission_required") this.setState("permission_required", message.error);
      else if (message.status === "running") this.setState("running", message.error);
      else this.publish();
      return;
    }
    this.setState("error", message.message);
  }

  private startCaptureTimers(settings: ActivitySettings): void {
    this.captureTimers.forEach(timer => this.captureTimerScheduler.clearInterval(timer));
    this.captureTimers = [];
    this.captureTimers.push(this.captureTimerScheduler.setInterval(() => {
      if (this.pace().timed) void this.capture("heartbeat");
    }, settings.heartbeatMs));
    this.probePower();
    this.captureTimers.push(this.captureTimerScheduler.setInterval(() => this.probePower(), 60_000));
    if (settings.visualPollMs > 0) {
      let ticks = 0;
      let powerTicks = 0;
      this.captureTimers.push(this.captureTimerScheduler.setInterval(() => {
        const now = this.now();
        if (now - (this.captureEngine?.lastAttemptAt ?? -Infinity) < settings.visualPollMs) {ticks = 0;return;}
        const pace = this.pace();
        if (!pace.timed || (pace.visualStride > 1 && ++powerTicks % pace.visualStride !== 0)) return;
        const idle = now - (this.lastInputAt ?? 0);
        if (idle <= settings.idleTimeoutMs) ticks = 0;
        if (idle > settings.idleTimeoutMs && ++ticks % Math.min(5, 1 + Math.floor(idle / (4 * settings.visualPollMs))) !== 0) return;
        void this.capture("visual_change");
      }, settings.visualPollMs));
    }
    if (settings.browserPollIntervalMs > 0) this.captureTimers.push(this.captureTimerScheduler.setInterval(() => { void this.pollBrowser(); }, settings.browserPollIntervalMs));
    this.captureTimers.forEach(timer => timer.unref?.());
  }

  /** 用电池、低电量、发热或没人使用时，定时截图和文字识别放慢或暂停；用户操作触发的截图不受影响。 */
  private pace(): CapturePace {
    const recentInput = this.lastInputAt !== undefined && this.now() - this.lastInputAt < DEEP_IDLE_MS;
    return capturePace(this.power, this.systemIdleMs >= DEEP_IDLE_MS && !recentInput);
  }

  private probePower(): void {
    const epoch = this.stopEpoch;
    void this.readPower().then((power) => { if (epoch === this.stopEpoch) this.power = power; }, () => undefined);
  }

  private scheduleCapture(trigger: string): void {
    if (!this.captureEngine) return;
    const priorities: Record<string, number> = { app_focus: 3, click: 2, typing_pause: 1 };
    if (!this.pendingTrigger || (priorities[trigger] ?? 0) > (priorities[this.pendingTrigger] ?? 0)) this.pendingTrigger = trigger;
    if (this.captureTimer) return;
    const delay = Math.max(0, (this.settings?.captureDebounceMs ?? 8000) - (Date.now() - (this.captureEngine?.lastAttemptAt ?? -Infinity)));
    this.captureTimer = setTimeout(() => {
      this.captureTimer = undefined;
      const reason = this.pendingTrigger; this.pendingTrigger = undefined;
      if (reason) void this.capture(reason);
    }, delay);
  }

  private async capture(trigger: string): Promise<void> {
    const settings = this.settings;
    if (!settings?.enabled || !this.captureEngine || this.captureTimers.length === 0 || this.captureOperation || this.screenLocked || (this.child && !this.screenRecordingGranted)
      || this.state === "stopped" || this.state === "paused" || this.state === "unavailable") return;
    let operation: ActivityCaptureOperation = { kind: "frame", epoch: this.captureEpoch };
    const epoch = operation.epoch;
    this.captureOperation = operation;
    try {
      if (trigger === "appshot") {
        let bundle: string | undefined;
        try { bundle = await this.readFrontmostBundle(); }
        catch {
          if (epoch === this.captureEpoch) this.setState("error", "手动截图无法确认当前应用");
          return;
        }
        if (epoch !== this.captureEpoch || !bundle || settings.sensitiveApplications.includes(bundle)) return;
        if (this.foregroundBundle !== bundle) { this.currentApplication = bundle; this.foregroundTitle = undefined; }
        this.foregroundBundle = bundle;
      }
      if (this.child && this.foregroundBundle && settings.sensitiveApplications.includes(this.foregroundBundle)) return;
      const revision = this.store.clearRevision();
      const independentBundle = this.child ? undefined : await this.verifiedIndependentBundle(epoch, settings);
      if (!this.child && !independentBundle) return;
      const application = this.child ? this.currentApplication : independentBundle;
      const bundleId = this.child ? this.foregroundBundle : independentBundle;
      const windowTitle = this.child ? this.foregroundTitle : undefined;
      const frame = await this.captureEngine.capture(settings, trigger);
      if (epoch !== this.captureEpoch) { this.captureEngine.resetBaseline(); return; }
      if (!frame) return;
      // 没有人操作、画面也没变时，心跳截图不开始新的活动会话，否则无人的时间会被拼成一段活动。
      if (trigger === "heartbeat" && !this.sessionId && frame.pixelDiff !== undefined && frame.pixelDiff < settings.pixelDiffThreshold) return;
      if (await this.showsPrivateWindow(bundleId, epoch)) { this.captureEngine.resetBaseline(); return; }
      if (frame.privacyEpoch === undefined || !desktopCaptureSchedule.canPersistActivity(frame.privacyEpoch)) { this.captureEngine.resetBaseline(); return; }
      if (independentBundle && await this.verifiedIndependentBundle(epoch, settings) !== independentBundle) {
        this.captureEngine.resetBaseline(); return;
      }
      const captureId = crypto.randomUUID();
      const occurredAt = new Date().toISOString();
      const persisted = await this.enqueue(async () => {
        if (epoch !== this.captureEpoch) return false;
        if (independentBundle && await this.verifiedIndependentBundle(epoch, settings) !== independentBundle) return false;
        if (frame.privacyEpoch === undefined || !desktopCaptureSchedule.canPersistActivity(frame.privacyEpoch)) return false;
        return await this.persistFallbackCapture({ type: "capture", occurredAt, application, bundleId, windowTitle,
          jpegBase64: frame.jpeg.toString("base64"), width: frame.width, height: frame.height, captureTrigger: trigger, captureId,
          contentHash: frame.contentHash, histogram: frame.histogram,
          histogramChange: frame.histogramChange, pixelDiff: frame.pixelDiff, privacyEpoch: frame.privacyEpoch });
      });
      if (!persisted) { this.captureEngine.resetBaseline(); return; }
      if (independentBundle) this.setState("error", "Activity 输入监听不可用；仅屏幕截图继续。");
      this.frameCount++;
      // 画面没变的心跳截图会识别出同样的文字，不重复识别。按帧数跳过、还没识别过的画面仍会补上。
      const unchanged = frame.pixelDiff !== undefined && frame.pixelDiff < settings.pixelDiffThreshold;
      if (!unchanged) this.ocrReadSession = undefined;
      const alreadyRead = this.sessionId !== undefined && this.ocrReadSession === this.sessionId;
      if (settings.ocrEnabled && !alreadyRead && this.frameCount >= settings.ocrEveryNFrames * this.pace().ocrStride) {
        const snapshotId = this.pendingOcrCaptures.get(captureId);
        const file = snapshotId ? this.store.getSnapshotPath(snapshotId) : undefined;
        if (file && this.nativeClient) {
          const recognition = { kind: "ocr" as const, captureId, signal: this.analysisAbort.signal, clearRevision: revision };
          operation = recognition;
          this.captureOperation = recognition;
          try {
            const recognized = await this.nativeClient.recognize(file, settings.ocrLanguages, recognition.signal);
            const { redacted: ocrText, failed } = await redactPII(recognized, { customRules: settings.ocrRedactRules });
            if (failed && !recognition.signal.aborted) this.redactRuleProblem = "脱敏规则执行超时或失败，截图文字已全部隐藏。请简化规则。";
            this.frameCount = 0;
            if (!recognition.signal.aborted) await this.enqueue(async () => {
              if (recognition.signal.aborted || recognition.clearRevision !== this.store.clearRevision()) return;
              await this.persistOcr({type:"ocr",captureId:recognition.captureId,ocrText});
              this.ocrReadSession = this.sessionId;
            });
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.frameCount = 0;
            if (!recognition.signal.aborted) this.error = "Activity OCR 识别失败";
          }
        }
      }
      this.pendingOcrCaptures.delete(captureId);
    } catch (error) {
      if (epoch === this.captureEpoch) this.error = safeError(error);
    } finally { if (this.captureOperation === operation) this.captureOperation = undefined; }
  }

  async captureAppshot(): Promise<void> {
    await this.capture("appshot");
  }

  private async verifiedIndependentBundle(epoch: number, settings: ActivitySettings): Promise<string | undefined> {
    const active = (): boolean => epoch === this.captureEpoch && settings.enabled && this.settings?.enabled === true
      && this.captureTimers.length > 0 && !this.child && !this.screenLocked
      && this.state !== "stopped" && this.state !== "paused" && this.state !== "unavailable";
    if (!active()) return undefined;
    let granted = false;
    try { granted = await this.hasScreenRecordingPermission(); } catch {}
    if (!active()) return undefined;
    this.screenRecordingGranted = granted;
    this.fallbackAvailable = granted;
    if (!granted) {
      this.setState("permission_required", "Activity 输入监听不可用；无法确认屏幕录制权限，截图已暂停。");
      return undefined;
    }
    let bundleId: string | undefined;
    try { bundleId = await this.readFrontmostBundle(); } catch {}
    if (!active()) return undefined;
    if (!bundleId || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/u.test(bundleId)) {
      this.setState("error", "Activity 输入监听不可用；无法确认前台应用，截图已暂停。");
      return undefined;
    }
    if (settings.sensitiveApplications.includes(bundleId)) {
      this.foregroundBundle = bundleId;
      this.foregroundTitle = undefined;
      this.captureEngine?.resetBaseline();
      return undefined;
    }
    if (this.foregroundBundle !== bundleId) this.foregroundTitle = undefined;
    this.foregroundBundle = bundleId;
    this.currentApplication = bundleId;
    return bundleId;
  }

  /** 无痕窗口和排除的应用一样不截图。没有授权或浏览器不提供窗口类型时无从判断，按普通窗口记录。 */
  private async showsPrivateWindow(bundleId: string | undefined, epoch: number): Promise<boolean> {
    if (!bundleId || this.browserPollDisabled.has(bundleId) || !reportsPrivateWindows(bundleId)) return false;
    try {
      return (await this.readBrowser(getBrowserAppleScript(bundleId)!)).trim() === PRIVATE_WINDOW_MARK;
    } catch (error) {
      if (epoch === this.captureEpoch) this.recordBrowserFailure(bundleId, error);
      return false;
    }
  }

  private recordBrowserFailure(bundleId: string, error: unknown): void {
    const failures = (this.browserPollFailures.get(bundleId) ?? 0) + 1;
    this.browserPollFailures.set(bundleId, failures);
    const timedOut = error instanceof AppleScriptTimeoutError;
    if (timedOut || safeError(error).includes("-1743") || failures >= 3) this.browserPollDisabled.add(bundleId);
  }

  private async pollBrowser(): Promise<void> {
    if (!this.settings?.enabled || !this.captureTimers.length || !this.sessionId || this.screenLocked || !this.foregroundBundle) return;
    const bundleId = this.foregroundBundle;
    if (this.settings?.sensitiveApplications.includes(bundleId)) return;
    if (this.browserPollRequest) return;
    const script = this.browserPollDisabled.has(bundleId) ? null : getBrowserAppleScript(bundleId);
    if (!script && !this.readFrontWindow) return;
    const epoch = this.captureEpoch;
    const sessionId = this.sessionId;
    const application = this.currentApplication ?? bundleId;
    const request = {};
    this.browserPollRequest = request;
    try {
      let visit: { url?: string; title: string } | undefined;
      if (script) {
        const stdout = await this.readBrowser(script);
        if (epoch !== this.captureEpoch || sessionId !== this.sessionId) return;
        this.browserPollFailures.delete(bundleId);
        visit = parseActivityBrowserOutput(stdout);
      } else {
        // 其他应用，以及 AppleScript 读不到或被拒绝的浏览器，改用辅助功能读取。
        const front = await this.readFrontWindow!(bundleId).catch(() => null);
        if (epoch !== this.captureEpoch || sessionId !== this.sessionId) return;
        visit = frontWindowVisit(front);
      }
      if (!visit) return;
      const { url, title } = visit;
      const key = JSON.stringify([bundleId,url,title]);
      if (this.browserLastVisit === key) return;
      await this.enqueue(async () => {
        if (epoch !== this.captureEpoch || sessionId !== this.sessionId) return;
        const event: InputEventMessage = {type:"event",eventType:"browser_visit",occurredAt:new Date().toISOString(),application,bundleId,windowTitle:title,url};
        if (url && !await this.persistEvent(event)) return;
        if (title && !await this.persistEvent({...event,eventType:"window_title",titleSource:url ? "browser" : "window"})) return;
        this.browserLastVisit = key;
      });
    } catch (error) {
      if (!script || this.browserPollRequest !== request || epoch !== this.captureEpoch || sessionId !== this.sessionId) return;
      this.recordBrowserFailure(bundleId, error);
    } finally {
      if (this.browserPollRequest === request) this.browserPollRequest = undefined;
    }
  }

  private async persistEvent(message: InputEventMessage): Promise<boolean> {
    const isBrowserEvent = message.eventType === "browser_visit" || message.eventType === "window_title";
    if (!this.settings?.enabled || (!this.child && (!isBrowserEvent || !this.screenRecordingGranted || !this.captureTimers.length))
      || (isBrowserEvent && this.screenLocked)) return false;
    try {
      if (isBrowserEvent && !this.sessionId) return false;
      const sessionId = isBrowserEvent ? this.sessionId! : this.ensureSession(message.occurredAt);
      this.store.recordEvent({
        sessionId,
        occurredAt: message.occurredAt,
        eventType: message.eventType,
        application: message.application,
        bundleId: message.bundleId,
        windowTitle: message.windowTitle,
        url: message.url,
        rawText: message.text,
        mouseEventType: message.mouseEventType,
        mouseButton: message.mouseButton,
        keyCode: message.keyCode,
        keyModifiers: message.keyModifiers,
        mouseX: message.mouseX,
        mouseY: message.mouseY,
        inputEventFirstAt: message.inputEventFirstAt,
        titleSource: message.titleSource,
        fallbackReason: message.fallbackReason,
        inputEventCount: message.inputEventCount
      });
      if (message.eventType === "lock") {
        this.screenLocked = true;
        this.endCurrentSession(message.occurredAt);
      } else if (message.eventType === "unlock") {
        this.screenLocked = false;
      } else if (!isBrowserEvent && message.fallbackReason !== "sensitive_app") {
        this.touchSession();
        if (message.eventType === "click" || message.eventType === "keypress" || message.eventType === "app_focus") {
          this.lastInputAt = Date.parse(message.occurredAt);
          if (!Number.isFinite(this.lastInputAt)) this.lastInputAt = Date.now();
        }
      }
      this.publish();
      return true;
    } catch (error) {
      this.setState("error", safeError(error));
      return false;
    }
  }

  private async persistFallbackCapture(message: CaptureMessage): Promise<boolean> {
    if (message.privacyEpoch !== undefined && !desktopCaptureSchedule.canPersistActivity(message.privacyEpoch)) return false;
    if (!this.settings?.enabled || this.screenLocked || !this.screenRecordingGranted || this.state === "stopped" || this.state === "paused"
      || (this.foregroundBundle !== undefined && this.settings.sensitiveApplications.includes(this.foregroundBundle))) return false;
    try {
      const jpeg = Buffer.from(message.jpegBase64, "base64");
      if (!jpeg.byteLength) throw new Error("Activity 输入监听 返回了空截图 JPEG。");
      const sessionId = this.ensureSession(message.occurredAt);
      const stored = await this.store.recordFallbackCapture({
        sessionId,
        occurredAt: message.occurredAt,
        eventType: message.eventType ?? "fallback_capture",
        application: message.application,
        bundleId: message.bundleId,
        windowTitle: message.windowTitle,
        rawText: message.text,
        rawOcrText: message.ocrText,
        captureId: message.captureId,
        fallbackReason: message.fallbackReason,
        inputEventCount: message.inputEventCount,
        captureTrigger: message.captureTrigger,
        width: message.width,
        height: message.height,
        contentHash: message.contentHash,
        histogram: message.histogram,
        histogramChange: message.histogramChange,
        pixelDiff: message.pixelDiff,
        jpeg
      });
      if (message.captureId && stored.snapshotId !== undefined) {
        this.pendingOcrCaptures.set(message.captureId, stored.snapshotId);
      }
      this.publish();
      return stored.snapshotId !== undefined;
    } catch (error) {
      this.setState("error", safeError(error));
      return false;
    }
  }

  private async persistOcr(message: OcrMessage): Promise<void> {
    if (!this.settings?.enabled || this.state === "stopped" || this.state === "paused") return;
    try {
      const persisted = this.store.updateSnapshotOcrByCaptureId(message.captureId, message.ocrText);
      if (!persisted) {
        const snapshotId = this.pendingOcrCaptures.get(message.captureId);
        if (snapshotId === undefined) return;
        this.store.updateSnapshotOcr(snapshotId, message.ocrText);
      }
      this.publish();
    } catch (error) {
      this.setState("error", safeError(error));
    } finally {
      this.pendingOcrCaptures.delete(message.captureId);
    }
  }

  private ensureSession(occurredAt: string): string {
    if (!this.sessionId) {
      this.sessionId = this.store.startSession(occurredAt);
      this.invalidateStoreSnapshot();
      this.browserLastVisit = undefined;
      this.scheduleSessionIdleClose();
    }
    return this.sessionId;
  }

  private touchSession(): void {
    if (!this.sessionId) return;
    this.scheduleSessionIdleClose();
  }

  private scheduleSessionIdleClose(): void {
    this.clearSessionIdleTimer();
    const idleTimeoutMs = Math.max(10_000, this.settings?.idleTimeoutMs ?? 30_000);
    const epoch = this.sessionIdleEpoch;
    const sessionId = this.sessionId;
    this.sessionIdleTimer = this.sessionIdleTimers.setTimeout(() => {
      void this.enqueue(async () => {
        if (!this.sessionId || this.sessionId !== sessionId || this.sessionIdleEpoch !== epoch) return;
        this.endCurrentSession(toIso(Date.now()));
        this.publish();
      });
    }, idleTimeoutMs);
  }

  private clearSessionIdleTimer(): void {
    this.sessionIdleEpoch += 1;
    if (this.sessionIdleTimer !== undefined) this.sessionIdleTimers.clearTimeout(this.sessionIdleTimer);
    this.sessionIdleTimer = undefined;
  }

  private endCurrentSession(endedAt: string): void {
    this.clearSessionIdleTimer();
    const sessionId = this.sessionId;
    if (sessionId) {
      this.store.endSession(sessionId, endedAt);
      this.invalidateStoreSnapshot();
    }
    this.sessionId = undefined;
  }

  private isUserActive(): boolean {
    return this.lastInputAt !== undefined && Date.now() - this.lastInputAt < 6_000;
  }

  private scheduleSnapshotRotation(): void {
    this.clearSnapshotRotationTimer();
    this.snapshotRotationInitialTimer = setTimeout(() => {
      this.snapshotRotationInitialTimer = undefined;
      this.runSnapshotRotation();
    }, 60_000);
    this.snapshotRotationInitialTimer.unref?.();
    this.snapshotRotationTimer = setInterval(() => {
      this.runSnapshotRotation();
    }, 30 * 60 * 1_000);
    this.snapshotRotationTimer.unref?.();
  }

  private runSnapshotRotation(): void {
    if (this.snapshotRotation || !this.settings?.enabled || this.state === "stopped") return;
    const controller = new AbortController();
    const task = this.store.rotateSnapshots(this.settings.maxStorageMb, new Date(), this.recompressSnapshot, controller.signal)
      .then(() => { this.invalidateStoreSnapshot(); })
      .catch((error: unknown) => {
        console.warn("[ActivityRecorder] snapshot rotation failed:", safeError(error));
      })
      .finally(() => {
        if (this.snapshotRotation?.controller === controller) this.snapshotRotation = undefined;
      });
    this.snapshotRotation = { controller, task };
  }

  private clearSnapshotRotationTimer(): void {
    if (this.snapshotRotationInitialTimer !== undefined) clearTimeout(this.snapshotRotationInitialTimer);
    this.snapshotRotationInitialTimer = undefined;
    if (this.snapshotRotationTimer !== undefined) clearInterval(this.snapshotRotationTimer);
    this.snapshotRotationTimer = undefined;
  }

  private scheduleDailySummaryCheck(): void {
    this.clearDailySummaryTimer();
    this.dailySummaryInitialTimer = this.dailySummaryTimers.setTimeout(() => {
      this.dailySummaryInitialTimer = undefined;
      this.generateYesterdaysSummary();
    }, this.dailySummaryInitialDelayMs);
    this.dailySummaryTimer = this.dailySummaryTimers.setTimeout(() => {
      this.dailySummaryTimer = undefined;
      this.generateYesterdaysSummary();
      this.scheduleDailySummaryInterval();
    }, this.dailySummaryIntervalMs);
  }

  private scheduleDailySummaryInterval(): void {
    if (this.settings?.enabled !== true || this.state === "stopped") return;
    this.dailySummaryTimer = this.dailySummaryTimers.setTimeout(() => {
      this.dailySummaryTimer = undefined;
      this.generateYesterdaysSummary();
      this.scheduleDailySummaryInterval();
    }, this.dailySummaryIntervalMs);
  }

  private generateYesterdaysSummary(): void {
    if (this.dailySummaryInFlight) return;
    const signal = this.analysisAbort.signal;
    this.dailySummaryInFlight = true;
    void (async () => {
      try {
        const now = new Date();
        const yesterday = new Date(now.getTime());
        yesterday.setDate(yesterday.getDate() - 1);
        const dateKey = formatLocalDateKey(yesterday);
        const model = await loadToolModel(this.configStore);
        signal.throwIfAborted();
        if (model && this.modelBackoff.blocked(model)) return;
        const settings = await this.runtimeSettingsSnapshot();

        const store = new ActivityStore();
        await store.open(settings.outputDirectory, this.agentDir);
        try {
          const existing = store.getSummary("daily", dateKey);
          if (existing && !existing.isPartial && existing.summary && existing.model) {
            const latest = buildActivitySummary(store, "daily", dateKey, new Date(existing.generatedAt));
            if (Object.entries(latest.stats).every(([key, value]) => isDeepStrictEqual(existing.stats[key as keyof typeof latest.stats], value))) return;
          }
          const summary = await refreshActivitySummaryWithNarrative(store, "daily", dateKey, {
            model,
            ...createActivityOperation(store, settings, () => this.runtimeSettingsSnapshot(), signal),
            now,
            withNarrative: true
          });
          // 叙事失败时只保留了统计 fallback；退避后再试，不在同一故障上每 15 分钟重发。
          if (model && summary.model === undefined) this.modelBackoff.recordFailure(model);
          else if (model) this.modelBackoff.recordSuccess(model);
        } finally {
          await store.close();
        }
      } catch {} finally {
        this.dailySummaryInFlight = false;
      }
    })();
  }

  private clearDailySummaryTimer(): void {
    if (this.dailySummaryInitialTimer !== undefined) this.dailySummaryTimers.clearTimeout(this.dailySummaryInitialTimer);
    this.dailySummaryInitialTimer = undefined;
    if (this.dailySummaryTimer !== undefined) this.dailySummaryTimers.clearTimeout(this.dailySummaryTimer);
    this.dailySummaryTimer = undefined;
  }

  private resetAbortControllerIfNeeded(): void {
    if (this.analysisAbort.signal.aborted) this.analysisAbort = new AbortController();
  }

  private send(command: Record<string, unknown>, target = this.child): void {
    if (!target || !target.stdin.writable) return;
    target.stdin.write(`${JSON.stringify(command)}\n`);
  }

  private setState(state: ActivityServiceState, error?: string): void {
    this.state = state;
    this.error = error;
    this.publish();
  }

  private publish(): void {
    this.emit?.(structuredClone(this.createSnapshot()));
  }

  private createSnapshot(forceStoreSnapshot = false): ActivityRuntimeSnapshot {
    const storeSnapshot = this.storeSnapshot(forceStoreSnapshot);
    return {
      state: this.state,
      collectorAvailable: this.inputMonitorPath !== undefined,
      screenRecordingGranted: this.screenRecordingGranted,
      accessibilityGranted: this.accessibilityGranted,
      fallbackAvailable: this.fallbackAvailable,
      screenLocked: this.screenLocked,
      sessions: storeSnapshot.sessions,
      events: storeSnapshot.events,
      fallbackCaptures: storeSnapshot.fallbackCaptures,
      storageBytes: storeSnapshot.storageBytes,
      recentSessions: storeSnapshot.recentSessions,
      analysis: storeSnapshot.analysis,
      currentSessionId: this.sessionId,
      currentApplication: this.currentApplication,
      error: this.error ?? this.redactRuleProblem,
    };
  }

  private storeSnapshot(force = false): ReturnType<ActivityStore["snapshot"]> {
    const cached = this.storeSnapshotCache;
    if (!force && cached && this.now() - cached.at < STORE_SNAPSHOT_TTL_MS) return cached.data;
    try {
      const data = this.store.snapshot();
      this.storeSnapshotCache = { at: this.now(), data };
      return data;
    } catch {
      return cached?.data ?? { sessions: 0, events: 0, fallbackCaptures: 0, storageBytes: 0, recentSessions: [] };
    }
  }

  private invalidateStoreSnapshot(): void {
    this.storeSnapshotCache = undefined;
  }

  private async enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.operationTail.then(operation, operation);
    this.operationTail = next.then(() => undefined, () => undefined);
    return await next;
  }
}

function toIso(value: number): string {
  return new Date(value).toISOString();
}

function formatLocalDateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function safeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function readMacPower(): Promise<PowerState> {
  if (process.platform !== "darwin") return NO_POWER_LIMITS;
  const read = async (args: string[]): Promise<string> =>
    await promisify(execFile)("/usr/bin/pmset", args, { timeout: 5_000 }).then(({ stdout }) => stdout, () => "");
  const [batt, settings, therm] = await Promise.all([read(["-g", "batt"]), read(["-g"]), read(["-g", "therm"])]);
  return parsePmset(batt, settings, therm);
}

async function readMacFrontmostBundle(): Promise<string | undefined> {
  if (process.platform !== "darwin") return undefined;
  try {
    const script = 'ObjC.import("AppKit"); var app = $.NSWorkspace.sharedWorkspace.frontmostApplication; app ? ObjC.unwrap(app.bundleIdentifier) : ""';
    const { stdout } = await promisify(execFile)("/usr/bin/osascript", ["-l", "JavaScript", "-e", script],
      { timeout: 1500, maxBuffer: 1024 });
    return stdout.trim() || undefined;
  } catch { return undefined; }
}

async function checkMacScreenRecordingPermission(): Promise<boolean> {
  if (process.platform !== "darwin" || !process.versions.electron) return false;
  try {
    const { systemPreferences } = await import("electron");
    return systemPreferences.getMediaAccessStatus("screen") === "granted";
  } catch { return false; }
}

async function requestStandalonePermission(inputMonitorPath: string, permission: DesktopSystemSettingsPane): Promise<void> {
  const name = permission === "accessibility" ? "辅助功能" : "屏幕录制";
  await access(inputMonitorPath);
  await new Promise<void>((resolve, reject) => {
    const child = spawn(inputMonitorPath, ["--request-permission", permission], {
      stdio: ["ignore", "ignore", "pipe"]
    });
    let settled = false;
    let stderr = "";
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error) reject(error);
      else resolve();
    };
    const timeout = setTimeout(() => {
      child.kill();
      finish(new Error(`申请${name}权限超时，请在 macOS 系统设置中手动授权。`));
    }, 30_000);
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = `${stderr}${chunk.toString("utf8")}`.slice(-500);
    });
    child.once("error", (error) => finish(error));
    child.once("exit", (code, signal) => {
      if (code === 0) {
        finish();
        return;
      }
      const detail = stderr.trim() || `code=${code ?? "-"}, signal=${signal ?? "-"}`;
      finish(new Error(`申请${name}权限失败（${detail}）。`));
    });
  });
}

/** 辅助功能不提供无痕标记，只能从浏览器窗口标题判断。 */
const privateTitle = /incognito|inprivate|private browsing|private window|无痕|無痕|隐私浏览|隱私瀏覽|私密浏览|私密瀏覽|シークレット|プライベート/iu;

export function frontWindowVisit(front: FrontWindow | null): { url?: string; title: string } | undefined {
  if (!front || (front.browser && privateTitle.test(front.windowTitle))) return undefined;
  if (front.browser && front.url) return { url: front.url, title: front.title || front.windowTitle };
  return front.windowTitle ? { title: front.windowTitle } : undefined;
}

export function parseActivityBrowserOutput(output: string): {url:string;title:string} | undefined {
  const line = output.trim().split("\n")[0] ?? "";
  const tab = line.indexOf("\t");
  const url = (tab < 0 ? line : line.slice(0,tab)).trim();
  if (!/^https?:\/\//u.test(url)) return undefined;
  return {url,title:tab < 0 ? "" : line.slice(tab+1).trim()};
}
