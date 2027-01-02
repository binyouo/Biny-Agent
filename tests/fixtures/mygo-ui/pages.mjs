// Both renderers read these synthetic records. No real scheduled jobs, desktop events or permissions.
export function pages(base, snapshot) {
  const activity = { ...snapshot.activity, enabled: true };
  const answers = {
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
  return ["history", "computer"].map((name) => ({
    ...base, name, page: true, answers, sidebarWidth: 254, width: 1480, height: 920, theme: "dark", font: 15
  }));
}
