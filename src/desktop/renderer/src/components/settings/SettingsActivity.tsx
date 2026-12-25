import { useEffect, useRef, useState } from "react";
import type { ActivityRuntimeSnapshot } from "../../../../../activity/types.js";
import type { ActivityPermissionStatus } from "../../../../../activity/httpServer.js";
import type { DesktopActivitySettingsInput } from "../../../../protocol.js";
import { Icon, type IconName } from "../Icon.js";
import { SettingsDetailLayer } from "./SettingsDetailLayer.js";
import { useSettingsDraft } from "./SettingsDraftContext.js";
import { useActivityRuntime } from "./ActivityRuntimeContext.js";
import { SettingsActivityApplications } from "./SettingsActivityApplications.js";
import { SettingsSwitch } from "./SettingsSwitch.js";

export function SettingsActivity(): React.JSX.Element {
  const { activity, loadError, updateActivityImmediately } = useSettingsDraft();
  const { runtime, permissions, permissionError, refresh, refreshPermissions, updateRuntime } = useActivityRuntime();
  if (!activity) return <div aria-busy={!loadError} className="settings-sections"><section><p role={loadError ? "alert" : "status"}>{loadError ? `Computer History 设置加载失败：${loadError}。请关闭设置后重试。` : "正在加载 Computer History 设置…"}</p></section></div>;
  return <SettingsActivityForm activity={activity} onChange={updateActivityImmediately} onRefreshRuntime={refresh} onRefreshPermissions={refreshPermissions} onRuntimeChange={updateRuntime} permissions={permissions} permissionError={permissionError} runtime={runtime} />;
}

function SettingsActivityForm({ activity, onChange, onRefreshRuntime, onRefreshPermissions, onRuntimeChange, permissions, permissionError, runtime }: { activity: DesktopActivitySettingsInput; onChange(patch: Partial<DesktopActivitySettingsInput>): Promise<void>; onRefreshRuntime(): Promise<ActivityRuntimeSnapshot>; onRefreshPermissions(): Promise<ActivityPermissionStatus>; onRuntimeChange(next: ActivityRuntimeSnapshot): void; permissions: ActivityPermissionStatus | undefined; permissionError: string | undefined; runtime: ActivityRuntimeSnapshot | undefined }): React.JSX.Element {
  const [languagesText, setLanguagesText] = useState(activity.ocrLanguages.join(", "));
  const [rulesText, setRulesText] = useState(activity.ocrRedactRules.join("\n"));
  const [analyzing, setAnalyzing] = useState<string>();
  const [analysisError, setAnalysisError] = useState<string>();
  const [clearing, setClearing] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const [feedback, setFeedback] = useState<string>();
  const [requestingPermission, setRequestingPermission] = useState<"screen-recording" | "accessibility">();
  const [activityUpdateCount, setActivityUpdateCount] = useState(0);
  const languagesEditRef = useRef({ dirty: false, revision: 0 });
  const rulesDirtyRef = useRef(false);
  const pendingLanguagesRef = useRef<{ value: string; revision: number } | undefined>(undefined);
  const activityFocusRestoreRef = useRef<{ id?: string; ariaLabel?: string } | undefined>(undefined);
  const updateActivity = (patch: Partial<DesktopActivitySettingsInput>): Promise<boolean> => {
    const activeElement = document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement
      : undefined;
    if (activeElement) {
      activityFocusRestoreRef.current = {
        id: activeElement.id || undefined,
        ariaLabel: activeElement.getAttribute("aria-label") ?? undefined
      };
    }
    setActivityUpdateCount((count) => count + 1);
    setFeedback(undefined);
    return onChange(patch).then(() => {
      setFeedback(undefined);
      return true;
    }).catch((error: unknown) => {
      setFeedback(activityErrorMessage(error));
      return false;
    }).finally(() => {
      setActivityUpdateCount((count) => Math.max(0, count - 1));
    });
  };

  useEffect(() => {
    if (activityUpdateCount !== 0) return;
    const target = activityFocusRestoreRef.current;
    activityFocusRestoreRef.current = undefined;
    if (!target || document.activeElement !== document.body) return;
    const candidate = target.id
      ? document.getElementById(target.id)
      : target.ariaLabel
        ? [...document.querySelectorAll<HTMLElement>("[aria-label]")].find((element) => {
          const rect = element.getBoundingClientRect();
          return element.getAttribute("aria-label") === target.ariaLabel && rect.width > 0 && rect.height > 0;
        })
        : undefined;
    candidate?.focus();
  }, [activityUpdateCount]);

  useEffect(() => {
    if (!languagesEditRef.current.dirty) setLanguagesText(activity.ocrLanguages.join(", "));
  }, [activity.ocrLanguages]);

  useEffect(() => {
    if (!rulesDirtyRef.current) setRulesText(activity.ocrRedactRules.join("\n"));
  }, [activity.ocrRedactRules]);

  const refreshRuntime = (): void => {
    void onRefreshRuntime().catch((error: unknown) => setFeedback(activityErrorMessage(error)));
  };
  const refreshPermissions = (): void => {
    void onRefreshPermissions().catch(() => undefined);
  };

  const commitLanguages = (): void => {
    const languages = languagesText.split(",").map((value) => value.trim()).filter(Boolean);
    if (languages.length === 0 || languages.some((value) => value.length < 2 || value.length > 32)) {
      languagesEditRef.current.dirty = false;
      setLanguagesText(activity.ocrLanguages.join(", "));
      return;
    }
    setLanguagesText(languages.join(", "));
    const key = languages.join("\u0000");
    if (key === (pendingLanguagesRef.current?.value ?? activity.ocrLanguages.join("\u0000"))) {
      if (pendingLanguagesRef.current) pendingLanguagesRef.current.revision = languagesEditRef.current.revision;
      else languagesEditRef.current.dirty = false;
      return;
    }
    const pending = { value: key, revision: languagesEditRef.current.revision };
    pendingLanguagesRef.current = pending;
    void updateActivity({ ocrLanguages: languages }).then((saved) => {
      if (pendingLanguagesRef.current !== pending) return;
      pendingLanguagesRef.current = undefined;
      if (saved && languagesEditRef.current.revision === pending.revision) languagesEditRef.current.dirty = false;
    });
  };
  const commitRules = (): void => {
    if (!rulesDirtyRef.current) return;
    const text = rulesText;
    const rules = text.split("\n").map((value) => value.trim()).filter(Boolean);
    void updateActivity({ ocrRedactRules: rules }).then((saved) => {
      // 保存失败或保存期间又有修改时，保留输入框里的内容。
      if (saved) setRulesText((current) => {
        if (current !== text) return current;
        rulesDirtyRef.current = false;
        return rules.join("\n");
      });
    });
  };
  const runAnalysis = (id: string, run: () => Promise<ActivityRuntimeSnapshot>): void => {
    if (analyzing !== undefined) return;
    setAnalyzing(id);
    setAnalysisError(undefined);
    void run().then(onRuntimeChange)
      .catch((error: unknown) => setAnalysisError(activityErrorMessage(error)))
      .finally(() => setAnalyzing(undefined));
  };
  const openPermissionSettings = async (pane: "screen-recording" | "accessibility"): Promise<void> => {
    if (requestingPermission !== undefined) return;
    setRequestingPermission(pane);
    setFeedback(undefined);
    let failureMessage: string | undefined;
    try {
      await window.biny.requestActivityPermission(pane);
    } catch (error) {
      failureMessage = activityErrorMessage(error);
    }
    try {
      await window.biny.openSystemSettings(pane);
    } catch (error) {
      failureMessage = activityErrorMessage(error);
    }
    void onRefreshPermissions().catch(() => undefined);
    if (failureMessage) setFeedback(failureMessage);
    setRequestingPermission(undefined);
  };
  const openAccessibilitySettings = (): void => { void openPermissionSettings("accessibility"); };
  const openScreenRecordingSettings = (): void => { void openPermissionSettings("screen-recording"); };
  const clearActivity = (): void => {
    if (clearing) return;
    setClearOpen(true);
  };
  const confirmClearActivity = (): void => {
    if (clearing) return;
    setClearing(true);
    void window.biny.clearActivity().then((next) => {
      onRuntimeChange(next);
      setClearOpen(false);
      setFeedback("已清除全部 Computer History 数据。");
    }).catch((error: unknown) => setFeedback(activityErrorMessage(error))).finally(() => setClearing(false));
  };
  const storagePercent = runtime === undefined || activity.maxStorageMb <= 0
    ? 0
    : Math.min(100, (runtime.storageBytes / (activity.maxStorageMb * 1024 * 1024)) * 100);
  const runtimeLabel = activity.enabled ? activityServiceLabel(runtime) : "已暂停";
  const isRuntimeRunning = activity.enabled && runtime?.state === "running";
  const isRecording = isRuntimeRunning && runtime?.screenLocked === false;
  const runtimeStorage = runtime === undefined
    ? "采集服务未接入"
    : `${formatActivityBytes(runtime.storageBytes)} / ${formatActivityBytes(activity.maxStorageMb * 1024 * 1024)}（${Math.round(storagePercent)}%）`;
  const permissionStatus = (granted: boolean | undefined): string => {
    if (permissionError) return "读取失败";
    if (granted === undefined) return "检查中";
    return granted ? "已授权" : "需授权";
  };
  const screenPermission = permissionStatus(permissions ? permissions.screenRecording === "granted" : undefined);
  const accessibilityPermission = permissionStatus(permissions?.accessibility);
  const activityUpdating = activityUpdateCount > 0;
  const activityStatusClass = runtime?.state === "error"
    ? " is-error"
    : runtime?.state === "permission_required" || runtime?.state === "unavailable"
      ? " is-warning"
      : isRecording
        ? " is-recording"
        : activity.enabled
          ? " is-enabled"
          : "";
  return (
      <div className="settings-sections activity-settings">
      <section aria-busy={activityUpdating} className="activity-card activity-overview" id="activity-overview" tabIndex={-1}>
        <div className="activity-overview-heading">
          <div className="activity-heading-copy">
            <div className="activity-title-line">
              <Icon name="activity" size={16} />
              <h3>Computer History</h3>
              <span className={`activity-status-badge${activityStatusClass}`}>
                {runtimeLabel}
              </span>
              {isRuntimeRunning && runtime?.screenLocked ? <span className="activity-status-badge is-locked"><Icon name="lock" size={12} />已锁屏</span> : null}
            </div>
            <p>定期截屏并在本机识别文字，让 Biny 能回答“我刚才在做什么”。</p>
          </div>
          <ActivitySwitch busy={activityUpdating} checked={activity.enabled} disabled={activityUpdating} label="启用 Computer History" onChange={(enabled) => updateActivity({ enabled })} />
        </div>
        <div className={`activity-overview-stats${activity.enabled ? "" : " is-disabled"}`}>
          <div className="activity-stat-grid">
            <ActivityStat icon="timer" label="会话数" value={runtime === undefined ? "—" : String(runtime.sessions)} />
            <ActivityStat icon="database" label="截图存储" value={runtime === undefined ? "—" : formatActivityBytes(runtime.storageBytes)} />
            <ActivityStat icon="activity" label="当前会话" value={runtime === undefined ? "—" : runtime.screenLocked ? "已锁屏" : runtime.currentSessionId ? "活跃" : "空闲"} />
            <ActivityStat icon="display" label="前台应用" value={runtime?.currentApplication ?? "—"} />
          </div>
          <div className="activity-storage-summary">
            <div><span>已用存储</span><strong>{runtimeStorage}</strong></div>
            <span className="activity-storage-hint">超过上限时自动清理旧截图</span>
          </div>
          <div aria-hidden="true" className="activity-progress"><span style={{ width: `${storagePercent}%` }} /></div>
        </div>
        <p className="activity-section-description">截图不会离开本机；每段会话的文字、窗口标题和网址会发给工具模型，总结后写入记忆。</p>
        {runtime?.error ? <p className="activity-section-description is-error" role="alert">{runtime.error}</p> : null}
        {feedback ? <p aria-live="polite" className="activity-feedback" role="status">{feedback}</p> : null}
      </section>

      {document.documentElement.dataset.platform === "darwin" ? <ActivitySection
        action={<button aria-label="刷新 macOS 权限状态" className="activity-icon-button" onClick={refreshPermissions} title="刷新权限状态" type="button"><Icon name="refresh" size={14} /></button>}
        id="activity-permissions"
        icon="shield"
        title="macOS 权限"
      >
        <div className="activity-permission-list">
          <div className="activity-permission-row">
            <ActivityPermission detail="用于截屏和识别画面中的文字。" label="屏幕录制" status={screenPermission} />
            {screenPermission === "需授权" ? (
              <button aria-busy={requestingPermission === "screen-recording"} aria-label="申请并在 macOS 系统设置中管理屏幕录制权限" className="settings-action settings-secondary-button activity-secondary-button" disabled={requestingPermission !== undefined} onClick={openScreenRecordingSettings} type="button">
                <Icon name="external" size={14} />
                申请并打开设置
              </button>
            ) : null}
          </div>
          <div className="activity-permission-row">
            <ActivityPermission detail="用于统计按键和点击。" label="辅助功能" status={accessibilityPermission} />
            {accessibilityPermission === "需授权" ? (
              <button aria-busy={requestingPermission === "accessibility"} aria-label="申请并在 macOS 系统设置中管理辅助功能权限" className="settings-action settings-secondary-button activity-secondary-button" disabled={requestingPermission !== undefined} onClick={openAccessibilitySettings} type="button">
                <Icon name="external" size={14} />
                申请并打开设置
              </button>
            ) : null}
          </div>
          {activity.browserPollIntervalMs > 0 ? <p className="activity-section-description">首次记录浏览器网址时，macOS 可能询问是否允许控制浏览器。拒绝后仍可记录其他活动。</p> : null}
          {permissionError ? <p className="activity-section-description is-error" role="alert">系统权限读取失败：{permissionError}</p> : null}
          {activity.enabled && permissions?.screenRecording !== "granted" && permissions !== undefined && runtime?.collectorAvailable === true
            ? <p className="activity-section-description">输入事件仍可记录，但截图与 OCR 暂不可用。</p>
            : null}
        </div>
      </ActivitySection> : null}

      <ActivitySection id="activity-sensitive-apps" icon="display" title="不记录的应用">
        <SettingsActivityApplications excluded={activity.sensitiveApplications} onChange={async sensitiveApplications => { await onChange({ sensitiveApplications }); }} />
      </ActivitySection>

      <ActivitySection id="activity-storage" icon="database" title="存储配额">
        <div className="activity-field-grid">
          <ActivityNumberField disabled={!activity.enabled} id="activity-max-storage" label="最大存储（MB）" hint="只限制截图 JPEG；10240 = 10 GB。" unit="" max={200_000} min={100} step={100} value={activity.maxStorageMb} onCommit={(value) => updateActivity({ maxStorageMb: value })} />
          <label className="activity-field" htmlFor="activity-output-directory">
            <span>输出目录</span>
            <input className="settings-field" aria-describedby="activity-output-directory-hint" autoComplete="off" id="activity-output-directory" name="activity-output-directory" readOnly spellCheck={false} value={activity.outputDirectory} />
            <small id="activity-output-directory-hint">全局目录，不写入当前项目。</small>
          </label>
        </div>
        <p className="activity-storage-note">事件和脱敏摘要不受容量上限影响。截图会随时间自动降低分辨率和画质，节省空间。</p>
      </ActivitySection>

      <ActivitySection id="activity-ocr" icon="file" title="OCR 与输入">
        <div className="activity-toggle-list">
          <SettingsSwitch checked={activity.ocrEnabled} disabled={!activity.enabled} label="本地截图文字识别（OCR）" onChange={(ocrEnabled) => updateActivity({ ocrEnabled })} />
          <SettingsSwitch checked={activity.inputMonitoringEnabled} detail="记录点击和键盘活动类型，不记录键值。" disabled={!activity.enabled} label="全局键盘与鼠标监听" onChange={(inputMonitoringEnabled) => updateActivity({ inputMonitoringEnabled })} />
        </div>
        <div className="activity-field-grid activity-ocr-fields">
          <label className="activity-field activity-field-wide" htmlFor="activity-ocr-languages">
            <span>OCR 语言（Vision 代码，逗号分隔）</span>
            <input className="settings-field" aria-describedby="activity-ocr-languages-hint" autoComplete="off" disabled={!activity.enabled} id="activity-ocr-languages" name="activity-ocr-languages" onBlur={commitLanguages} onChange={(event) => { languagesEditRef.current = { dirty: true, revision: languagesEditRef.current.revision + 1 }; setLanguagesText(event.target.value); }} onKeyDown={(event) => { if (event.key === "Enter") commitLanguages(); }} spellCheck={false} value={languagesText} />
            <small id="activity-ocr-languages-hint">例如 en-US, zh-Hans。</small>
          </label>
          <ActivityNumberField disabled={!activity.enabled} id="activity-ocr-every" label="每 N 张快照 OCR 一次" unit="" max={20} min={1} step={1} value={activity.ocrEveryNFrames} onCommit={(value) => updateActivity({ ocrEveryNFrames: value })} />
          <label className="activity-field activity-rules-label" htmlFor="activity-redact-rules">
            <span>脱敏规则</span>
            <textarea className="settings-field activity-rules-field" aria-describedby="activity-redact-rules-hint" disabled={!activity.enabled} id="activity-redact-rules" name="activity-redact-rules" onBlur={commitRules} onChange={(event) => { rulesDirtyRef.current = true; setRulesText(event.target.value); }} placeholder={"1[3-9]\\d{9}\n\\d{17}[\\dXx]"} rows={3} spellCheck={false} value={rulesText} />
            <small id="activity-redact-rules-hint">每行一条正则表达式。匹配到的文字在保存前隐藏。密钥、令牌和银行卡号会自动隐藏。</small>
          </label>
        </div>
      </ActivitySection>

      <ActivitySection id="activity-capture" icon="activity" title="采集参数">
        <div className="activity-field-grid">
          <ActivityNumberField disabled={!activity.enabled} id="activity-debounce" label="截图防抖" hint="范围：3000–30000" unit="ms" max={30_000} min={3_000} step={100} value={activity.captureDebounceMs} onCommit={(value) => updateActivity({ captureDebounceMs: value })} />
          <ActivityNumberField disabled={!activity.enabled} id="activity-heartbeat" label="心跳间隔" hint="画面不变时仍按此间隔保留时间锚点" unit="ms" max={300_000} min={60_000} step={1_000} value={activity.heartbeatMs} onCommit={(value) => updateActivity({ heartbeatMs: value })} />
          <ActivityNumberField disabled={!activity.enabled} id="activity-idle" label="空闲阈值" hint="无事件达到该时长后关闭当前会话" unit="ms" max={600_000} min={10_000} step={5_000} value={activity.idleTimeoutMs} onCommit={(value) => updateActivity({ idleTimeoutMs: value })} />
          <ActivityNumberField disabled={!activity.enabled} id="activity-input-pause" label="输入停顿" hint="无输入 N 毫秒后检查是否需要截图" unit="ms" max={5_000} min={800} step={100} value={activity.inputPauseMs} onCommit={(value) => updateActivity({ inputPauseMs: value })} />
          <ActivityNumberField disabled={!activity.enabled} id="activity-visual-poll" label="截图轮询" hint="定期检查画面并触发截图；0 = 关闭" unit="ms" max={30_000} min={0} step={500} value={activity.visualPollMs} onCommit={(value) => updateActivity({ visualPollMs: value })} />
          <ActivityNumberField disabled={!activity.enabled} id="activity-jpeg-quality" label="JPEG 质量" hint="30–95，越低文件越小" unit="" max={95} min={30} step={5} value={activity.jpegQuality} onCommit={(value) => updateActivity({ jpegQuality: value })} />
        </div>
      </ActivitySection>

      {activity.enabled && runtime !== undefined && runtime.recentSessions.length > 0 ? (
        <ActivitySection
          action={<div className="activity-session-actions">
            {runtime.analysis?.failed ? <button aria-busy={analyzing === "retry"} className="settings-action settings-secondary-button activity-secondary-button" disabled={analyzing !== undefined} onClick={() => runAnalysis("retry", async () => await window.biny.retryFailedActivity())} type="button">重试失败的（{runtime.analysis.failed}）</button> : null}
            <button aria-label="刷新最近会话" className="activity-icon-button" onClick={refreshRuntime} title="刷新最近会话" type="button"><Icon name="refresh" size={14} /></button>
          </div>}
          id="activity-recent-sessions"
          icon="timer"
          title="最近会话"
        >
          <div className="activity-session-list">
            {runtime.recentSessions.slice(0, 8).map((session) => (
              <div className="activity-session-row" key={session.id}>
                <div className="activity-session-heading">
                  <div className="activity-session-title">{session.analysisTitle || session.applications.join(", ") || "会话"}</div>
                  {session.endedAt ? <button aria-busy={analyzing === session.id} aria-label={`重新分析 ${session.analysisTitle || session.applications.join(", ") || "会话"}`} className={`activity-icon-button activity-session-reanalyze${session.analysisStatus === "failed" || analyzing === session.id ? " is-visible" : ""}`} disabled={analyzing !== undefined} onClick={() => runAnalysis(session.id, async () => await window.biny.reanalyzeActivitySession(session.id))} title="重新分析" type="button"><Icon name="refresh" size={13} /></button> : null}
                </div>
                <div className="activity-session-meta">
                  {formatActivityRelative(session.startedAt)} · {session.endedAt ? formatActivityDuration(session.startedAt, session.endedAt) : "活跃"} · {session.snapshotCount} 张快照 · {session.eventCount} 个事件
                </div>
                {analyzing === session.id ? <div aria-live="polite" className="activity-session-description">正在重新分析…</div>
                  : session.analysisStatus === "failed" ? <div className="activity-session-description is-error">分析失败{session.analysisError ? `：${session.analysisError}` : ""}</div>
                    : session.analysisDescription ? <div className="activity-session-description">{session.analysisDescription}</div> : null}
              </div>
            ))}
          </div>
          {analysisError ? <p className="activity-section-description is-error" role="alert">{analysisError}</p> : null}
        </ActivitySection>
      ) : null}

      <section className="settings-section activity-card activity-danger-zone" id="activity-danger" tabIndex={-1}>
        <div className="activity-section-title is-danger"><Icon name="trash" size={16} /><h3>危险区</h3></div>
        <div className="settings-section-body">
          <p className="activity-section-description">删除活动会话、事件、OCR、截图、分析和摘要。此操作不可撤销。</p>
          <button aria-busy={clearing} className="settings-action settings-danger-button activity-danger-button" disabled={clearing || runtime?.sessions === 0 || runtime === undefined} onClick={clearActivity} type="button"><Icon name="trash" size={14} />清除全部活动数据</button>
          <small className="activity-disabled-hint">{runtime?.sessions ? undefined : runtime?.collectorAvailable === false ? "采集服务尚未接入，清除操作暂不可用。" : "暂无可清除的活动数据。"}</small>
        </div>
      </section>

      {isRuntimeRunning ? <p className="activity-running-footer">运行中 · 多数参数即时生效；会话/空闲计时相关改动在下个会话生效。</p> : null}

      {clearOpen ? (
        <SettingsDetailLayer onClose={() => { if (!clearing) setClearOpen(false); }}>
          <section aria-describedby="activity-clear-description" aria-labelledby="activity-clear-title" aria-modal="true" className="settings-confirm-panel activity-clear-panel" role="dialog">
            <h3 id="activity-clear-title">清除全部 Computer History 数据？</h3>
            <p id="activity-clear-description">将永久删除 {runtime?.sessions ?? 0} 个会话、{runtime?.events ?? 0} 个事件，以及截图、OCR、分析和摘要。此操作不可撤销。已沉淀的长期记忆和已导出日报不会删除。</p>
            <div className="settings-confirm-actions"><button className="settings-action settings-secondary-button ghost-button" disabled={clearing} onClick={() => setClearOpen(false)} type="button">取消</button><button aria-busy={clearing} className="settings-action settings-secondary-button ghost-button is-danger" disabled={clearing} onClick={confirmClearActivity} type="button"><Icon name="trash" size={14} />永久清除</button></div>
          </section>
        </SettingsDetailLayer>
      ) : null}
    </div>
  );
}

function activityServiceLabel(runtime: ActivityRuntimeSnapshot | undefined): string {
  if (!runtime) return "正在连接";
  if (runtime.screenLocked) return "已锁屏，暂停截图";
  if (runtime.state === "running") return "录制中";
  if (runtime.state === "permission_required") return "等待权限";
  if (runtime.state === "error") return "采集错误";
  if (runtime.state === "unavailable") return "不可用";
  if (runtime.state === "paused") return "已暂停";
  return "未连接";
}

function formatActivityBytes(value: number): string {
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`;
  return `${(value / (1024 * 1024 * 1024) >= 1 ? value / (1024 * 1024 * 1024) : value / (1024 * 1024)).toFixed(2)} ${value / (1024 * 1024 * 1024) >= 1 ? "GB" : "MB"}`;
}

function formatActivityRelative(iso: string): string {
  const diffMinutes = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (diffMinutes < 1) return "刚刚";
  if (diffMinutes < 60) return `${diffMinutes} 分钟前`;
  if (diffMinutes < 60 * 24) return `${Math.floor(diffMinutes / 60)} 小时前`;
  return `${Math.floor(diffMinutes / (60 * 24))} 天前`;
}

function formatActivityDuration(startedAt: string, endedAt: string): string {
  const minutes = Math.round((new Date(endedAt).getTime() - new Date(startedAt).getTime()) / 60_000);
  if (minutes < 60) return `${minutes} 分钟`;
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`;
}

function activityErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Computer History 操作失败，请稍后重试。";
}

function ActivitySection({ action, children, icon, id, title }: { action?: React.ReactNode; children: React.ReactNode; icon: IconName; id: string; title: string }): React.JSX.Element {
  return (
    <section className="settings-section activity-card" id={id} tabIndex={-1}>
      <div className="activity-section-heading">
        <div className="activity-section-title"><Icon name={icon} size={16} /><h3>{title}</h3></div>
        {action}
      </div>
      <div className="settings-section-body">
        {children}
      </div>
    </section>
  );
}

function ActivityStat({ icon, label, value }: { icon: IconName; label: string; value: string }): React.JSX.Element {
  return (
    <div className="activity-stat">
      <span className="activity-stat-label"><Icon name={icon} size={12} />{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function ActivityPermission({ detail, label, status }: { detail: string; label: string; status: string }): React.JSX.Element {
  const stateClass = status === "已授权" ? "is-granted" : status === "需授权" ? "is-needed" : status === "未启用" ? "is-disabled" : "";
  const stateIcon: IconName = status === "已授权" ? "check" : status === "需授权" ? "warning" : "shield";
  return (
    <div className={`activity-permission-copy ${stateClass}`}>
      <span className="activity-permission-state"><Icon name={stateIcon} size={12} /></span>
      <span className="activity-permission-text">
        <strong>{label}<em>{status}</em></strong>
        <small>{detail}</small>
      </span>
    </div>
  );
}

function ActivitySwitch({ busy = false, checked, disabled = false, label, onChange }: { busy?: boolean; checked: boolean; disabled?: boolean; label: string; onChange(value: boolean): void }): React.JSX.Element {
  return (
    <button aria-busy={busy} aria-checked={checked} aria-label={label} className={`settings-switch activity-switch${checked ? " is-checked" : ""}`} disabled={disabled} onClick={() => onChange(!checked)} role="switch" type="button">

    </button>
  );
}

function ActivityNumberField({ disabled = false, hint, id, label, max, min, onCommit, step = 1, unit, value }: { disabled?: boolean; hint?: string; id: string; label: string; max: number; min: number; onCommit(value: number): Promise<boolean>; step?: number; unit: string; value: number }): React.JSX.Element {
  const [text, setText] = useState(String(value));
  const editRef = useRef({ dirty: false, revision: 0 });
  const pendingValueRef = useRef<{ value: number; revision: number } | undefined>(undefined);
  useEffect(() => {
    if (!editRef.current.dirty) setText(String(value));
  }, [value]);
  const clamp = (raw: string): number | undefined => {
    if (raw.trim() === "") return undefined;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return undefined;
    return Math.min(max, Math.max(min, Math.trunc(parsed)));
  };
  const send = (next: number): void => {
    if (next === (pendingValueRef.current?.value ?? value)) {
      if (pendingValueRef.current) pendingValueRef.current.revision = editRef.current.revision;
      else editRef.current.dirty = false;
      return;
    }
    const pending = { value: next, revision: editRef.current.revision };
    pendingValueRef.current = pending;
    void onCommit(next).then((saved) => {
      if (pendingValueRef.current !== pending) return;
      pendingValueRef.current = undefined;
      if (saved && editRef.current.revision === pending.revision) editRef.current.dirty = false;
    });
  };
  const commit = (): void => {
    const next = clamp(text);
    if (next === undefined) {
      editRef.current.dirty = false;
      setText(String(value));
      return;
    }
    setText(String(next));
    send(next);
  };
  return (
    <label className="activity-field" htmlFor={id}>
      <span>{label}</span>
      <div className="activity-number-input"><input aria-describedby={hint ? `${id}-hint` : undefined} autoComplete="off" disabled={disabled} id={id} inputMode="numeric" max={max} min={min} name={id} onBlur={commit} onChange={(event) => { editRef.current = { dirty: true, revision: editRef.current.revision + 1 }; setText(event.target.value); }} onKeyDown={(event) => { if (event.key === "Enter") commit(); }} step={step} type="number" value={text} />{unit ? <em>{unit}</em> : null}</div>
      {hint ? <small id={`${id}-hint`}>{hint}</small> : null}
    </label>
  );
}
