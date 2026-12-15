import { Dialog } from "@astryxdesign/core/Dialog";
import { useEffect, useState } from "react";
import type { DesktopRemoteDirectory, DesktopRemoteHostsSnapshot } from "../../../../protocol.js";
import { Icon } from "../Icon.js";
import { NativeSelect } from "../NativeSelect.js";

/**
 * 把远程主机上的目录加为项目：选主机、逐级浏览或直接输入路径。文件与命令在主机上执行，会话保存在本机。
 * 主机在「设置 → 远程访问」里添加；这里只列已添加的主机。
 */
export function RemoteProjectDialog({ open, onClose, onOpen }: {
  open: boolean;
  onClose(): void;
  onOpen(hostId: string, path: string): Promise<void>;
}): React.JSX.Element {
  const [hosts, setHosts] = useState<DesktopRemoteHostsSnapshot["hosts"]>();
  const [hostId, setHostId] = useState("");
  const [listing, setListing] = useState<DesktopRemoteDirectory>();
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!open) { setHosts(undefined); setHostId(""); setListing(undefined); setPath(""); setBusy(false); setError(undefined); return; }
    let current = true;
    void window.biny.remoteHosts().then(snapshot => {
      if (!current) return;
      setHosts(snapshot.hosts);
      setHostId(snapshot.hosts[0]?.id ?? "");
    }, failure => { if (current) setError(failure instanceof Error ? failure.message : String(failure)); });
    return () => { current = false; };
  }, [open]);

  const browse = async (dir?: string): Promise<void> => {
    if (!hostId) return;
    setBusy(true);
    setError(undefined);
    try {
      const next = await window.biny.remoteHostBrowse(hostId, dir);
      setListing(next);
      setPath(next.path);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally { setBusy(false); }
  };

  useEffect(() => { setListing(undefined); setPath(""); if (open && hostId) void browse(); }, [hostId]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = async (event: React.FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (busy || !hostId || !path.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      await onOpen(hostId, path.trim());
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setBusy(false);
    }
  };

  return <Dialog aria-label="打开远程文件夹" className="biny-project-create-dialog-shell" isOpen={open}
    onOpenChange={(next) => { if (!next && !busy) onClose(); }} padding={0} purpose="form" width="min(520px, calc(100vw - 40px))">
    <form className="biny-project-create-dialog" onSubmit={(event) => void submit(event)}>
      <header><span className="biny-project-create-dialog-icon"><Icon name="globe" size={18} /></span><div><h2>打开远程文件夹</h2><p>经 SSH 使用主机上的目录，命令和文件改动都在主机上进行</p></div></header>
      {hosts?.length === 0 ? <p className="biny-project-create-hint">还没有远程主机。请先在「设置 → 远程访问 → 远程主机」里添加。</p> : <>
        <label>主机
          <NativeSelect disabled={busy || !hosts} onChange={(event) => setHostId(event.target.value)} value={hostId}>
            {hosts?.map(host => <option key={host.id} value={host.id}>{host.name}{host.name !== host.sshTarget ? `（${host.sshTarget}）` : ""}</option>)}
          </NativeSelect>
        </label>
        <label>目录
          <input disabled={busy || !hostId} onBlur={() => { if (path.trim() && path.trim() !== listing?.path) void browse(path.trim()); }}
            onChange={(event) => setPath(event.target.value)} placeholder="/home/me/project" spellCheck={false} type="text" value={path} />
        </label>
        {listing ? <ul className="biny-remote-directory" aria-label="远程目录" aria-busy={busy}>
          {listing.parent ? <li><button disabled={busy} onClick={() => void browse(listing.parent!)} type="button"><Icon name="arrow-up" size={14} /><span>上一级</span></button></li> : null}
          {listing.entries.filter(entry => entry.isDirectory).map(entry => <li key={entry.name}>
            <button disabled={busy} onClick={() => void browse(`${listing.path === "/" ? "" : listing.path}/${entry.name}`)} type="button"><Icon name="folder" size={14} /><span>{entry.name}</span></button>
          </li>)}
        </ul> : null}
      </>}
      {error ? <p className="biny-project-create-error" role="alert">{error}</p> : null}
      <footer><button disabled={busy} onClick={onClose} type="button">取消</button>
        <button aria-busy={busy} className="is-primary" disabled={busy || !hostId || !path.trim()} type="submit">打开这个目录</button></footer>
    </form>
  </Dialog>;
}
