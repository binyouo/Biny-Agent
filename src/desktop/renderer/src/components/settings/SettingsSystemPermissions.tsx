import { useState } from "react";
import type { ActivityPermissionStatus } from "../../../../../activity/httpServer.js";
import type { ComputerDiagnostics } from "../../../../../computer/protocol.js";
import type { DesktopSystemSettingsPane } from "../../../../protocol.js";

export function SettingsSystemPermissions(): React.JSX.Element {
  const [app, setApp] = useState<ActivityPermissionStatus>();
  const [helper, setHelper] = useState<ComputerDiagnostics["permissions"]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const computer = window.binyComputer;

  const run = async (action: () => Promise<void>): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try { await action(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(false); }
  };

  // 诊断会启动独立签名的组件。仅在用户主动检查时读取，不监听窗口焦点。
  const check = async (): Promise<void> => {
    setApp(undefined);
    setHelper(undefined);
    setApp(await window.biny.activityPermissions());
    if (computer) {
      const result = await computer.diagnostics();
      if (!result.runtimeReady) throw new Error("无法读取 Biny Computer Use 的权限，请在 Computer Use 设置中检查组件。");
      setHelper(result.permissions);
    }
  };
  const grant = (pane: DesktopSystemSettingsPane) => async (): Promise<void> => {
    await window.biny.requestActivityPermission(pane);
    await window.biny.openSystemSettings(pane);
    setApp(await window.biny.activityPermissions());
  };

  const row = (title: string, detail: string, granted: boolean, action: () => Promise<void>, label = "授权") =>
    <div className="settings-switch-row">
      <span className="settings-switch-copy"><strong>{title}</strong><small>{detail}</small></span>
      {granted ? <span>已授权</span> :
        <button type="button" className="settings-action settings-secondary-button" disabled={busy}
          aria-label={`${title} · ${label}`} onClick={() => void run(action)}>{label}</button>}
    </div>;

  return <section className="settings-preference-section" id="system-permissions" tabIndex={-1}>
    <h3>系统权限</h3>
    <div className="settings-row-group" aria-busy={busy}>
      <div className="settings-switch-row">
        <span className="settings-switch-copy">
          <strong>屏幕录制与辅助功能</strong>
          <small>普通聊天无需授权。检查时会启动 Biny Computer Use，修改权限后请手动刷新。</small>
        </span>
        <button type="button" className="settings-action settings-secondary-button" disabled={busy}
          onClick={() => void run(check)}>{app ? "刷新权限" : "检查权限"}</button>
      </div>
      {app && <>
        {row("屏幕录制", "用于活动记录截图和远程查看屏幕。", app.screenRecording === "granted", grant("screen-recording"))}
        {row("辅助功能", "用于快速对话读取窗口文字和活动记录统计输入。", app.accessibility, grant("accessibility"))}
      </>}
      {helper && <>
        {row("Biny Computer Use · 辅助功能", "用于操作应用和监听 Appshots 快捷键。", helper.accessibility === "granted", async () => {
          const result = await computer.requestAccessibility();
          if (result.runtimeReady) setHelper(result.permissions);
          else throw new Error("无法确认辅助功能权限，请刷新后重试。");
        })}
        {row("Biny Computer Use · 屏幕录制", "用于桌面操作和 Appshots 截图。", helper.screenRecording === "granted",
          () => window.biny.openSystemSettings("screen-recording"), "打开设置")}
      </>}
      {error && <div className="settings-switch-row" role="alert">{error}</div>}
    </div>
  </section>;
}
