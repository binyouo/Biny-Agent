// Both renderers read these synthetic records. No real scheduled jobs, desktop events or permissions.
export function pages(base, snapshot) {
  const ago = (days) => new Date(Date.now() - (days * 24 + 1) * 3600000).toISOString();
  const summaries = ["检查完成，今天有两项日程。", "(无输出)", "没有新内容", "这是用于验证较长摘要的示例。".repeat(6), "昨天的笔记已经整理好。", "没有新内容"];
  const runs = summaries.map((summary, i) => ({
    kind: "routine", id: "run-" + i, title: "主动问候", summary, status: "completed",
    projectId: "p1", sessionId: "bg-" + i, startedAt: ago(2 + Math.floor(i / 2))
  }));
  const personalOverview = {
    approvals: [], results: [], costToday: 0, runs, sessions: runs,
    routines: [
      {
        projectId: "p1", automationId: "daily", name: "主动问候", status: "active",
        scheduleText: "每天 9:30、13:30、17:30、21:30", nextFireAt: ago(-1), runs
      },
      {
        projectId: "p1", automationId: "once", name: "心跳提醒", status: "ended",
        scheduleText: "一次", endText: "跑 1 次后结束（还剩 0 次）", runs: []
      }
    ]
  };
  const activity = { ...snapshot.activity, enabled: true };
  const answers = {
    personalOverview,
    settingsSnapshot: { ...snapshot, activity, themePreference: "dark", fontPreference: { family: "system", size: 15 } },
    activitySnapshot: { state: "running", collectorAvailable: true, screenRecordingGranted: true, screenLocked: false, sessions: 2235, storageBytes: 991009178, recentSessions: [] },
    activityPermissions: { platform: "darwin", screenRecording: "granted", accessibility: false, openSettingsCapable: true },
    activitySettings: { activity, configRevision: snapshot.configRevision },
    activityApplications: [], previewAppearance: null, updateSettingsDraftState: true, quickChatSettings: {},
    computerStatus: { state: "ready", preview: true, actionLogging: false },
    computerDiagnostics: {
      workerPath: "/Applications/Biny.app/Contents/Resources/native/computer-use.app",
      helperPresent: true, driverVersion: "1.2.3", sdkLoaded: true, runtimeReady: true,
      permissions: { screenRecording: "granted", accessibility: "denied" }, approvals: [], audit: []
    }
  };
  return ["routines", "history", "computer"].map((name) => ({
    ...base, name, page: true, answers, sidebarWidth: 254, width: 1480, height: 920, theme: "dark", font: 15
  }));
}
