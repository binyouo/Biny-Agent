import { useEffect, useRef, useState } from "react";
import type { DesktopRemoteClientOpenInput, DesktopRemoteClientStatus } from "../../../../protocol.js";
import { Icon } from "../Icon.js";
import { SettingsSwitch } from "./SettingsSwitch.js";
import { NativeSelect } from "../NativeSelect.js";

export function SettingsRemoteClient({ active }: { active: boolean }): React.JSX.Element {
  const [status, setStatus] = useState<DesktopRemoteClientStatus>();
  const [link, setLink] = useState("");
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = active;
    if (!active || typeof window.biny?.remoteClientStatus !== "function") return;
    void window.biny.remoteClientStatus().then(next => { if (mounted.current) setStatus(next); }, cause => { if (mounted.current) setError(cause instanceof Error ? cause.message : "无法读取记住的主机。"); });
    return () => { mounted.current = false; };
  }, [active]);

  const perform = async (work: () => Promise<DesktopRemoteClientStatus>): Promise<boolean> => {
    setBusy(true); setError("");
    try { const next = await work(); if (mounted.current) setStatus(next); return true; }
    catch (cause) { if (mounted.current) setError(cause instanceof Error ? cause.message : "操作失败，请重试。"); return false; }
    finally { if (mounted.current) setBusy(false); }
  };
  const open = (input: DesktopRemoteClientOpenInput): void => {
    void perform(() => window.biny.remoteClientOpen(input)).then(opened => { if (opened && "link" in input) { setLink(""); setRemember(false); } });
  };

  return <section className="settings-preference-section">
    <h3>连接另一台电脑上的项目</h3>
    <div className="settings-row-group" aria-busy={busy || !status}>
      <form className="settings-preference-row" onSubmit={event => { event.preventDefault(); open({ link: link.trim(), remember }); }}>
        <div className="settings-row-copy"><label htmlFor="remote-client-link">配对链接</label><p>在另一台电脑开启远程访问后，复制它的配对链接到这里。</p></div>
        <span className="remote-access-inline">
          <input id="remote-client-link" className="settings-field remote-access-input" aria-label="配对链接" value={link} placeholder="biny://connect?…" autoComplete="off" spellCheck={false} disabled={busy}
            onChange={event => setLink(event.target.value)} />
          <button type="submit" className="settings-action settings-secondary-button" disabled={busy || !link.trim()}>打开</button>
        </span>
      </form>
      <SettingsSwitch label="打开时记住这台电脑" detail={status?.persistent === false ? "系统加密存储不可用，暂时无法记住。" : "配对链接只加密保存在本机，可随时移除。"}
        checked={remember} disabled={busy || status?.persistent === false} onChange={setRemember} />
      <div className="settings-preference-row">
        <div className="settings-row-copy"><label htmlFor="remote-client-launch">启动时打开</label><p>启动 Biny 时自动打开接力窗口。</p></div>
        <NativeSelect id="remote-client-launch" className="settings-field" aria-label="启动时打开" value={status?.openOnLaunch ?? "none"} disabled={busy || !status}
          onChange={event => void perform(() => window.biny.remoteClientSetOpenOnLaunch(event.target.value as DesktopRemoteClientStatus["openOnLaunch"]))}>
          <option value="none">不打开</option>
          <option value="last">上次用的电脑</option>
        </NativeSelect>
      </div>
      {status?.hosts.map(host => <div className="settings-preference-row remote-access-device" key={host.id}>
        <Icon name="monitor" size={16} />
        <div className="settings-row-copy"><strong>{host.label}</strong><p>{host.id === status.lastHostId ? "上次使用" : `添加于 ${new Date(host.addedAt).toLocaleDateString()}`}</p></div>
        <button type="button" className="settings-action settings-secondary-button" disabled={busy} onClick={() => open({ hostId: host.id })}>打开</button>
        <button type="button" className="icon-button" aria-label={`移除 ${host.label}`} title="移除记住的电脑" disabled={busy} onClick={() => {
          if (!window.confirm(`移除记住的电脑「${host.label}」？下次连接需要重新粘贴配对链接。`)) return;
          void perform(() => window.biny.remoteClientForget(host.id));
        }}><Icon name="close" size={14} /></button>
      </div>)}
    </div>
    <p className="remote-access-footnote">接力窗口使用原电脑上的项目、会话、模型和工具，原电脑必须保持在线。窗口使用临时隔离存储，关闭即清除，不会停止原电脑上的任务。</p>
    {error ? <p className="remote-access-footnote is-error" role="alert">{error}</p> : null}
  </section>;
}
