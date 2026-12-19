/** 设置「个人助手」页的「Mac 通知」：总开关、直接处理、系统权限提示和按应用静音。 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { DesktopMacNotificationSettings, DesktopMacNotificationState, DesktopMacNotificationStatus } from "../../../../protocol.js";
import { SettingsSwitch } from "./SettingsSwitch.js";

const problems: Partial<Record<DesktopMacNotificationState, string>> = {
  needs_access: "Biny 还读不到通知。在系统设置的「完全磁盘访问权限」里打开 Biny，再回来检查一次；系统可能要求重新打开 Biny。",
  no_model: "读得到通知，但没有可用的工具模型来判断哪些值得告诉你。先在「模型」里选一个。",
  error: "这次没有读到通知库，稍后会自动再试。"
};

export function SettingsMacNotifications(): React.JSX.Element | null {
  const [status, setStatus] = useState<DesktopMacNotificationStatus>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const mounted = useRef(true);

  const load = useCallback((patch?: Partial<DesktopMacNotificationSettings>): void => {
    setBusy(true);
    setError(undefined);
    void window.biny.personalMacNotifications(patch)
      .then((next) => { if (mounted.current) setStatus(next); })
      .catch((reason: unknown) => { if (mounted.current) setError(reason instanceof Error ? reason.message : String(reason)); })
      .finally(() => { if (mounted.current) setBusy(false); });
  }, []);

  useEffect(() => {
    mounted.current = true;
    load();
    return () => { mounted.current = false; };
  }, [load]);

  // 系统里没有通知库（不是 Mac）时没有可设置的。
  if (status?.state === "unsupported" && !status.enabled) return null;
  const disabled = busy || status === undefined;
  const problem = status ? problems[status.state] : undefined;
  const muted = new Set(status?.mutedApps);
  return (
    <section className="settings-preference-section" id="personal-mac-notifications">
      <h3>Mac 通知</h3>
      <div className="settings-row-group" aria-busy={busy}>
        <SettingsSwitch
          checked={status?.enabled ?? false}
          detail="其他应用弹出的通知先由工具模型看一遍，值得说的在主对话里告诉你，其余不留记录。通知内容会发给工具模型的服务商，验证码除外。"
          disabled={disabled}
          label="让 Biny 留意 Mac 通知"
          onChange={(enabled) => load({ enabled })}
        />
        {status?.enabled ? (
          <>
            {problem ? (
              <div className="settings-preference-row">
                <div className="settings-row-copy"><p role="status">{problem}</p></div>
                {status.state === "needs_access" ? (
                  <button className="settings-action settings-secondary-button" onClick={() => void window.biny.openSystemSettings("full-disk-access")} type="button">打开系统设置</button>
                ) : null}
                <button className="settings-action settings-secondary-button" disabled={disabled} onClick={() => load()} type="button">再检查一次</button>
              </div>
            ) : null}
            <SettingsSwitch
              checked={status.autoStart}
              detail="Biny 觉得自己能先做点什么时，直接派到后台去做。通知是别人写的，所以这样派出去的任务里，下面「你不在时」设为「可以」的操作也每一步都先问你。"
              disabled={disabled}
              label="能处理的直接开工"
              onChange={(autoStart) => load({ autoStart })}
            />
            {status.apps.map(app => (
              <SettingsSwitch
                checked={!muted.has(app.bundleId)}
                disabled={disabled}
                key={app.bundleId}
                label={app.name}
                onChange={(on) => load({ mutedApps: on ? status.mutedApps.filter(id => id !== app.bundleId) : [...status.mutedApps, app.bundleId] })}
              />
            ))}
          </>
        ) : null}
      </div>
      {error ? <div className="settings-inline-error"><p role="alert">{error}</p></div> : null}
    </section>
  );
}
