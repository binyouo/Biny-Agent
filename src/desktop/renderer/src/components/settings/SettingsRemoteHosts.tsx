import { useEffect, useRef, useState } from "react";
import type { DesktopRemoteHostsSnapshot } from "../../../../protocol.js";
import { Icon } from "../Icon.js";
import { NativeSelect } from "../NativeSelect.js";

/** 经 SSH 使用的远程主机：添加（手动或从 ~/.ssh/config）、测试连接、移除。项目在侧栏「远程主机上的文件夹」里添加。 */
export function SettingsRemoteHosts({ active }: { active: boolean }): React.JSX.Element {
  const [snapshot, setSnapshot] = useState<DesktopRemoteHostsSnapshot>();
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState("");
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = active;
    if (!active || typeof window.biny?.remoteHosts !== "function") return;
    void window.biny.remoteHosts().then(next => { if (mounted.current) setSnapshot(next); }, cause => { if (mounted.current) setError(cause instanceof Error ? cause.message : "无法读取远程主机。"); });
    return () => { mounted.current = false; };
  }, [active]);

  const perform = async (key: string, work: () => Promise<DesktopRemoteHostsSnapshot>): Promise<boolean> => {
    setBusy(key); setError("");
    try { const next = await work(); if (mounted.current) setSnapshot(next); return true; }
    catch (cause) { if (mounted.current) setError(cause instanceof Error ? cause.message : "操作失败，请重试。"); return false; }
    finally { if (mounted.current) setBusy(undefined); }
  };
  const add = (sshTarget: string): void => {
    void perform("add", () => window.biny.remoteHostCreate({ sshTarget })).then(added => { if (added) setTarget(""); });
  };

  return <section className="settings-preference-section">
    <h3>远程主机</h3>
    <div className="settings-row-group" aria-busy={Boolean(busy) || !snapshot}>
      <form className="settings-preference-row" onSubmit={event => { event.preventDefault(); add(target.trim()); }}>
        <div className="settings-row-copy"><label htmlFor="remote-host-target">SSH 主机</label><p>~/.ssh/config 里的别名、user@host 或 ssh://user@host:port。使用本机的 ssh 与密钥登录。</p></div>
        <span className="remote-access-inline">
          <input id="remote-host-target" className="settings-field remote-access-input" aria-label="SSH 主机" value={target} placeholder="user@build-box" autoComplete="off" spellCheck={false}
            disabled={Boolean(busy)} onChange={event => setTarget(event.target.value)} />
          <button type="submit" className="settings-action settings-secondary-button" disabled={Boolean(busy) || !target.trim()}>添加</button>
        </span>
      </form>
      {snapshot?.hosts.map(host => <div className="settings-preference-row remote-access-device" key={host.id}>
        <Icon name="globe" size={16} />
        <div className="settings-row-copy">
          <strong>{host.name}</strong>
          <p className={host.status.state === "error" ? "is-error" : undefined}>
            {host.status.state === "connected" ? `已连接${host.status.latencyMs !== undefined ? ` · ${host.status.latencyMs} ms` : ""}`
              : host.status.state === "error" ? host.status.error ?? "连接失败" : host.sshTarget}
            {host.projectCount ? ` · ${host.projectCount} 个项目` : ""}
          </p>
        </div>
        <button type="button" className="settings-action settings-secondary-button" disabled={Boolean(busy)} aria-busy={busy === `test:${host.id}`}
          onClick={() => void perform(`test:${host.id}`, () => window.biny.remoteHostTest(host.id))}>测试连接</button>
        <button type="button" className="icon-button" aria-label={`移除 ${host.name}`} title={host.projectCount ? "先移除使用这台主机的项目" : "移除主机"}
          disabled={Boolean(busy) || host.projectCount > 0} onClick={() => {
            if (!window.confirm(`移除远程主机「${host.name}」？`)) return;
            void perform(`remove:${host.id}`, () => window.biny.remoteHostRemove(host.id));
          }}><Icon name="close" size={14} /></button>
      </div>)}
      {snapshot?.sshConfig.length ? <div className="settings-preference-row">
        <div className="settings-row-copy"><label htmlFor="remote-host-config">从 ~/.ssh/config 添加</label></div>
        <NativeSelect id="remote-host-config" className="settings-field" aria-label="从 ~/.ssh/config 添加" value="" disabled={Boolean(busy)}
          onChange={event => { if (event.target.value) add(event.target.value); }}>
          <option value="">选择主机…</option>
          {snapshot.sshConfig.map(item => <option key={item.alias} value={item.alias}>{item.alias}{item.hostname ? `（${item.user ? `${item.user}@` : ""}${item.hostname}）` : ""}</option>)}
        </NativeSelect>
      </div> : null}
    </div>
    <p className="remote-access-footnote">远程项目的文件读写、搜索与命令都经 SSH 在主机上执行，会话、设置和记忆留在本机。主机需要能运行 Node.js 或 Bun；不支持 Windows 主机，远程项目暂不支持后台进程和工作树。</p>
    {error ? <p className="remote-access-footnote is-error" role="alert">{error}</p> : null}
  </section>;
}
