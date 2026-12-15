import { useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import type { RemoteAccessStatus } from "../../../../../remote/access.js";
import { Icon } from "../Icon.js";
import { lastSeenLabel } from "./remoteAccessFormat.js";
import { SettingsRemoteClient } from "./SettingsRemoteClient.js";
import { SettingsRemoteHosts } from "./SettingsRemoteHosts.js";
import { SettingsSegmentedControl } from "./SettingsSegmentedControl.js";
import { SettingsSwitch } from "./SettingsSwitch.js";
import "./remote-access.css";
import { NativeSelect } from "../NativeSelect.js";

function safeUrlHost(value: string): string {
  try { return new URL(value).host || value; }
  catch { return value; }
}

export function SettingsRemoteAccess({ active }: { active: boolean }): React.JSX.Element {
  const [status, setStatus] = useState<RemoteAccessStatus>();
  const [relayDraft, setRelayDraft] = useState<string>();
  const [customRelay, setCustomRelay] = useState(false);
  const [hostName, setHostName] = useState<string>();
  const [token, setToken] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [qr, setQr] = useState<{ link: string; image: string }>();
  const [secretVisible, setSecretVisible] = useState(false);
  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(copiedTimer.current), []);
  const readVersion = useRef(0);
  const mounted = useRef(false);
  const pending = useRef(false);

  const read = async (): Promise<void> => {
    const version = ++readVersion.current;
    try {
      const next = await window.biny.remoteAccessStatus();
      if (!mounted.current || version !== readVersion.current) return;
      setStatus(next);
      setError("");
    } catch (cause) {
      if (mounted.current && version === readVersion.current) setError(cause instanceof Error ? cause.message : "无法读取连接状态。");
    }
  };
  useEffect(() => {
    mounted.current = active;
    if (!active) { setSecretVisible(false); return; }
    setBusy(pending.current);
    void read();
    const unsubscribe = window.biny.onRemoteAccessChanged(() => { void read(); });
    return () => { mounted.current = false; unsubscribe(); };
  }, [active]);

  const pairingUrl = status?.state === "connected" ? status.pairingUrl : undefined;
  useEffect(() => {
    let cancelled = false;
    setSecretVisible(false);
    if (!pairingUrl) { setQr(undefined); return; }
    void QRCode.toString(pairingUrl, { type: "svg", errorCorrectionLevel: "M", margin: 4, width: 280 }).then(svg => {
      if (!cancelled) setQr({ link: pairingUrl, image: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` });
    }).catch(() => { if (!cancelled) setError("二维码生成失败，请重试。"); });
    return () => { cancelled = true; };
  }, [pairingUrl]);

  const perform = async (work: () => Promise<unknown>): Promise<void> => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true); setError(""); setNotice("");
    readVersion.current++;
    try { await work(); if (mounted.current) await read(); }
    catch (cause) { if (mounted.current) setError(cause instanceof Error ? cause.message : "操作失败，请重试。"); }
    finally { pending.current = false; if (mounted.current) setBusy(false); }
  };
  const enabled = status !== undefined && status.state !== "disabled";
  const relayMode = customRelay || status?.officialRelay === false ? "custom" : "official";
  const statusText = !status ? "正在读取连接状态…" : {
    disabled: "已停用，手机无法连接这台电脑。",
    connecting: "正在连接中继…",
    connected: status.connections ? `已连接 · ${status.connections} 台设备在线` : "已连接 · 等待手机扫码",
    reconnecting: "中继已断开，正在重连…",
    error: "连接失败"
  }[status.state];
  const commitHostName = (): void => {
    if (hostName === undefined) return;
    const next = hostName.trim();
    if (next === (status?.customHostName ?? "")) { setHostName(undefined); return; }
    void perform(async () => { await window.biny.remoteAccessSetHostName(next); setHostName(undefined); setNotice("设备名称已保存。"); });
  };
  const tokenHint = status?.tokenRejected ? (status.hasToken ? "中继拒绝了这个令牌，请换一个有效的令牌。" : "这个中继需要令牌，请先粘贴令牌。")
    : status?.hasToken ? "已保存，只加密存放在这台电脑上。" : "电脑注册到中继时需要；手机扫码不需要令牌。";
  return <div className="settings-preferences remote-access-settings">
    <section className="settings-preference-section">
      <h3>连接</h3>
      <div className="settings-row-group" aria-busy={busy || !status}>
        <SettingsSwitch label="允许手机连接" detail={statusText} checked={enabled} disabled={busy || !status}
          onChange={on => {
            if (!on && (status?.connections ?? 0) > 0 && !window.confirm(`当前有 ${status!.connections} 台设备在线，停用后它们会立即断开。确认停用手机连接？`)) return;
            void perform(() => on ? window.biny.remoteAccessStart() : window.biny.remoteAccessStop());
          }} />
        <div className="settings-preference-row">
          <div className="settings-row-copy"><label htmlFor="remote-host-name">设备名称</label><p>手机上显示的这台电脑的名称。</p></div>
          <input id="remote-host-name" className="settings-field remote-access-input" maxLength={64} value={hostName ?? status?.customHostName ?? ""} placeholder={status?.hostName} disabled={busy || !status}
            onChange={event => setHostName(event.target.value)} onBlur={commitHostName}
            onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); if (event.key === "Escape") setHostName(undefined); }} />
        </div>
        <div className="settings-preference-row">
          <div className="settings-row-copy"><strong>中继</strong>
            <p>{relayMode === "official" ? `内置的 Biny 中继（${status ? safeUrlHost(status.relay) : "…"}），无需部署。` : status && !status.officialRelay ? `自建中继：${safeUrlHost(status.relay)}` : "填写自建中继的 HTTPS 地址后生效。"}</p></div>
          <SettingsSegmentedControl label="中继" value={relayMode} disabled={busy || !status} options={[{ value: "official", label: "Biny 中继" }, { value: "custom", label: "自建中继" }]}
            onChange={mode => {
              if (mode === "custom") { setCustomRelay(true); setRelayDraft(status?.officialRelay === false ? status.relay : ""); return; }
              if (enabled && status?.officialRelay === false && !window.confirm("切回 Biny 中继会生成新的配对码，已配对设备需要重新扫码。确认切换？")) return;
              setCustomRelay(false); setRelayDraft(undefined);
              if (status?.officialRelay === false) void perform(() => window.biny.remoteAccessSetRelay(null));
            }} />
        </div>
        {relayMode === "custom" ? <form className="settings-preference-row" onSubmit={event => {
          event.preventDefault();
          if (relayDraft?.trim()) void perform(async () => { await window.biny.remoteAccessSetRelay(relayDraft.trim()); setRelayDraft(undefined); });
        }}>
          <div className="settings-row-copy"><label htmlFor="remote-relay-url">中继地址</label><p>{enabled ? "更换中继会生成新的配对码，手机需要重新扫码。" : "填写自己部署的中继 HTTPS 地址。"}</p></div>
          <span className="remote-access-inline">
            <input id="remote-relay-url" className="settings-field remote-access-input" type="url" value={relayDraft ?? status?.relay ?? ""} placeholder="https://relay.example.com" spellCheck={false} disabled={busy}
              onChange={event => setRelayDraft(event.target.value)} />
            {relayDraft !== undefined && relayDraft.trim() && relayDraft.trim() !== status?.relay ? <button type="submit" className="settings-action settings-secondary-button" disabled={busy}>使用</button> : null}
          </span>
        </form> : null}
        <form className="settings-preference-row" onSubmit={event => {
          event.preventDefault();
          if (token?.trim()) void perform(async () => { await window.biny.remoteAccessSetToken(token.trim()); setToken(undefined); setNotice("中继令牌已保存。"); });
        }}>
          <div className="settings-row-copy"><label htmlFor="remote-relay-token">中继令牌</label><p className={status?.tokenRejected ? "is-error" : undefined}>{tokenHint}</p></div>
          <span className="remote-access-inline">
            <input id="remote-relay-token" className="settings-field remote-access-input" type="password" value={token ?? ""} autoComplete="off" spellCheck={false} disabled={busy || !status}
              placeholder={status?.hasToken ? "已保存，输入新令牌可替换" : "粘贴中继令牌"} onChange={event => setToken(event.target.value)} />
            {token?.trim() ? <button type="submit" className="settings-action settings-secondary-button" disabled={busy}>保存</button>
              : status?.hasToken ? <button type="button" className="settings-action settings-text-action" disabled={busy}
                onClick={() => { if (window.confirm("清除中继令牌？清除后这台电脑无法再注册到需要令牌的中继。")) void perform(() => window.biny.remoteAccessSetToken(null)); }}>清除</button> : null}
          </span>
        </form>
      </div>
      <p className="remote-access-footnote"><Icon name="shield" size={14} />端到端加密始终开启：只有手机和这台电脑能解密内容，中继只转发密文。</p>
      {status && !status.persistent ? <p className="remote-access-footnote is-warning">系统加密存储不可用：设置不会跨重启保存，重启后需要重新开启并配对。</p> : null}
      {status?.error && !status.tokenRejected ? <p className="remote-access-footnote is-error" role="alert">{status.error}</p> : null}
      {error ? <div className="settings-inline-error"><p role="alert">{error}</p><button type="button" className="settings-action settings-secondary-button" disabled={busy} onClick={() => void read()}>重试</button></div> : null}
      {notice ? <p className="settings-inline-status" role="status">{notice}</p> : null}
    </section>
    {enabled ? <section className="settings-preference-section">
      <h3>配对手机</h3>
      <div className="settings-section-body remote-access-pairing">
        <p>用手机相机扫码即可打开 Biny 并通过加密通道连接。二维码包含密钥，只展示给自己的手机。</p>
        {status?.devices.length ? <ul className="remote-access-devices" aria-label="已配对设备">{status.devices.map(device => <li key={device.id}>
          <Icon name={device.app?.startsWith("Biny Desktop") ? "monitor" : "phone"} size={16} />
          <strong>{device.name}</strong>
          {device.app ? <small>{device.app}</small> : null}
          <span className={`remote-access-device-seen${device.online ? " is-online" : ""}`}>{device.online ? "在线" : `最近连接 ${lastSeenLabel(device.lastSeen)}`}</span>
          <label className="remote-access-device-control" title="这台手机请求远程控制整台电脑时，是否每次在这台电脑上确认">远程控制
            <NativeSelect className="settings-field" aria-label={`${device.name} 的远程控制`} value={device.remoteControl === "always" ? "always" : "ask"} disabled={busy}
              onChange={event => { const policy = event.currentTarget.value === "always" ? "always" : "ask"; void perform(() => window.biny.remoteAccessSetRemoteControl(device.id, policy)); }}>
              <option value="ask">每次询问</option>
              <option value="always">始终允许</option>
            </NativeSelect>
          </label>
          <button type="button" className="icon-button" aria-label={`移除 ${device.name}`} title="移除设备" disabled={busy}
            onClick={() => { if (window.confirm(`移除「${device.name}」？配对码会随之更换，所有设备立即断开；其他设备需要用新的配对链接重新连接。`)) void perform(() => window.biny.remoteAccessRemoveDevice(device.id)); }}><Icon name="trash" size={14} /></button>
        </li>)}</ul> : null}
        <div className="remote-access-qr-frame">
          {pairingUrl && qr?.link === pairingUrl ? <img className={`remote-access-qr${secretVisible ? "" : " is-masked"}`} src={qr.image} alt="Biny 手机配对二维码" onClick={() => setSecretVisible(value => !value)} title={secretVisible ? "点击遮蔽二维码" : "点击显示二维码"} />
            : <div className="remote-access-qr is-pending" role="status">{status?.state === "error" ? "中继未连接，暂时无法生成二维码" : pairingUrl ? "正在生成二维码…" : "正在连接中继…"}</div>}
        </div>
        {pairingUrl ? <div className="remote-access-link-row">
          <code className={secretVisible ? undefined : "is-masked"} title={secretVisible ? pairingUrl : "配对链接已遮蔽，点击“显示”查看或直接复制"}>{pairingUrl}</code>
          <button type="button" className="settings-action settings-secondary-button" aria-pressed={secretVisible} onClick={() => setSecretVisible(value => !value)}>
            <Icon name={secretVisible ? "eye-off" : "eye"} size={14} />{secretVisible ? "隐藏" : "显示"}
          </button>
          <button type="button" className="settings-action settings-secondary-button" onClick={() => {
            void navigator.clipboard.writeText(pairingUrl).then(() => {
              setCopied(true);
              clearTimeout(copiedTimer.current);
              copiedTimer.current = setTimeout(() => setCopied(false), 2000);
            }).catch(() => setError("复制失败，请重试。"));
          }}><Icon name={copied ? "check" : "copy"} size={14} />{copied ? "已复制" : "复制"}</button>
          <button type="button" className="settings-action settings-danger-button remote-access-regenerate" disabled={busy}
            onClick={() => { if (window.confirm("重新生成配对码？旧链接立即失效，已配对设备会断开并需要重新扫码配对。")) void perform(() => window.biny.remoteAccessRegenerate()); }}><Icon name="refresh" size={14} />重新生成</button>
        </div> : null}
        <p>此链接拥有这台 Biny 的完全控制权，仅与自己的设备分享；重新生成即可吊销旧链接。重启 Biny 后沿用同一配对码，已配对的手机不用重新扫码。</p>
      </div>
    </section> : null}
    <SettingsRemoteClient active={active} />
    <SettingsRemoteHosts active={active} />
  </div>;
}
