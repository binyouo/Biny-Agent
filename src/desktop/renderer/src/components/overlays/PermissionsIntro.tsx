/**
 * macOS 首次启动的「系统权限」页：列出 Biny 用到的系统权限和当前状态，点「授权」才向系统申请，
 * 不会自动弹系统对话框。点「继续」后记住，之后不再出现；各功能的设置页仍保留各自的授权入口。
 * Computer Use 组件是单独签名的程序，辅助功能要由它自己申请；为了不在启动时拉起它，用户点过授权后才读取它的状态。
 */
import { useCallback, useEffect, useState } from "react";
import type { ComputerDesktopApi, ComputerDiagnostics } from "../../../../../computer/protocol.js";
import { Icon } from "../Icon.js";
import { markPermissionsIntroDone } from "./permissionsIntroState.js";

type Grant = "granted" | "missing" | "unknown";

interface Row { key: string; title: string; detail: string; state: Grant; busy: boolean; onGrant(): void }

const appGrants = (status: { screenRecording: string; accessibility: boolean }): { screen: Grant; accessibility: Grant } =>
  ({ screen: status.screenRecording === "granted" ? "granted" : "missing", accessibility: status.accessibility ? "granted" : "missing" });

export function PermissionsIntro({ onDone }: { onDone(): void }): React.JSX.Element {
  const [app, setApp] = useState<{ screen: Grant; accessibility: Grant }>({ screen: "unknown", accessibility: "unknown" });
  const [helper, setHelper] = useState<ComputerDiagnostics["permissions"]>();
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<string>();
  const [helperAsked, setHelperAsked] = useState(false);
  // 预载脚本没有注入 Computer Use 接口时（非 macOS 构建或旧窗口）不列这一项。
  const computer = window.binyComputer as ComputerDesktopApi | undefined;

  const refresh = useCallback(async (): Promise<void> => {
    const status = await window.biny.activityPermissions().catch(() => undefined);
    if (status) setApp(appGrants(status));
    // 只在用户点过授权之后才读 Computer Use 组件的状态：读取会启动它。
    if (helperAsked && computer) {
      const diagnostics = await computer.diagnostics().catch(() => undefined);
      if (diagnostics) setHelper(diagnostics.permissions);
    }
  }, [computer, helperAsked]);

  // 系统设置里勾选后回到 Biny 时重新读取；停在这一页时每两秒读一次本机权限。
  useEffect(() => {
    void refresh();
    const onFocus = (): void => { void refresh(); };
    window.addEventListener("focus", onFocus);
    const timer = setInterval(() => {
      void window.biny.activityPermissions().then(status => setApp(appGrants(status))).catch(() => undefined);
    }, 2000);
    return () => { window.removeEventListener("focus", onFocus); clearInterval(timer); };
  }, [refresh]);

  const run = async (key: string, action: () => Promise<void>): Promise<void> => {
    if (busy) return;
    setBusy(key);
    setError(undefined);
    try { await action(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setBusy(undefined); void refresh(); }
  };

  // 先让系统弹出申请（把 Biny 加进列表），再打开对应的设置页，用户在那里打开开关。
  const grantApp = (pane: "screen-recording" | "accessibility"): void => void run(pane, async () => {
    await window.biny.requestActivityPermission(pane);
    await window.biny.openSystemSettings(pane);
  });

  const helperState: Grant = !helper ? "unknown" : helper.accessibility === "granted" ? "granted" : "missing";
  const rows: Row[] = [
    { key: "screen-recording", title: "屏幕录制", detail: "活动记录截图，以及在手机或另一台电脑上查看这台电脑的画面。授权后 macOS 可能要求重新打开 Biny。",
      state: app.screen, busy: busy === "screen-recording", onGrant: () => grantApp("screen-recording") },
    { key: "accessibility", title: "辅助功能", detail: "快速对话读取当前窗口的文字，活动记录统计按键与点击。",
      state: app.accessibility, busy: busy === "accessibility", onGrant: () => grantApp("accessibility") }
  ];
  if (computer) {
    rows.push({ key: "computer", title: "辅助功能（Biny Computer Use）", detail: "让 Biny 在后台操作 Mac 应用。这是单独的组件，在系统设置的列表里显示为「Biny Computer Use」。",
      state: helperState, busy: busy === "computer", onGrant: () => void run("computer", async () => {
        setHelperAsked(true);
        setHelper((await computer.requestAccessibility()).permissions);
      }) });
  }
  const helperScreenMissing = helper !== undefined && helper.screenRecording !== "granted";

  const finish = (): void => {
    markPermissionsIntroDone();
    onDone();
  };

  return <div className="biny-permissions-intro" role="dialog" aria-modal="true" aria-labelledby="biny-permissions-intro-title">
    <div className="biny-permissions-intro-card">
      <header>
        <span className="biny-permissions-intro-icon"><Icon name="shield" size={18} /></span>
        <div><h2 id="biny-permissions-intro-title">系统权限</h2><p>以下功能需要 macOS 授权。现在可以跳过，之后也能在各功能的设置里授权。数据都留在这台电脑上。</p></div>
      </header>
      <ul className="biny-permissions-intro-list">{rows.map(row => <li key={row.key} data-permission={row.key} data-state={row.state}>
        <div><strong>{row.title}</strong><p>{row.detail}</p></div>
        {row.state === "granted"
          ? <span className="biny-permissions-intro-granted"><Icon name="circle-check" size={15} />已授权</span>
          : <button type="button" disabled={busy !== undefined} aria-busy={row.busy} onClick={row.onGrant}>{row.busy ? "请求中…" : row.state === "unknown" && row.key === "computer" ? "检查并授权" : "授权"}</button>}
      </li>)}</ul>
      {helperScreenMissing ? <p className="biny-permissions-intro-note">Computer Use 组件还没有屏幕录制权限：在系统设置的「屏幕录制」里打开「Biny Computer Use」。
        <button type="button" className="biny-permissions-intro-link" onClick={() => void window.biny.openSystemSettings("screen-recording")}>打开屏幕录制设置</button></p> : null}
      <p className="biny-permissions-intro-note">活动记录第一次读取前台浏览器的网址时，macOS 会询问是否允许 Biny 控制该浏览器；不允许只是不记录网址。</p>
      {error ? <p className="biny-permissions-intro-error" role="alert">{error}</p> : null}
      <footer><button type="button" className="is-primary" onClick={finish}>继续</button></footer>
    </div>
  </div>;
}
