import { useCallback, useEffect, useRef, useState } from "react";
import { parseRemotePairingUrl, type RemotePairing } from "../../../../remote/address.js";
import type { RemoteDeviceInfo, RemoteView } from "../../../../remote/api.js";
import type { RemoteHostConnection } from "../../../../remote/client.js";
import type { RemoteLanCandidates } from "../../../../remote/lan.js";
import { createRemoteRouter, RemoteConnectSupersededError, type RemoteNetwork, type RemoteRouter } from "../../../../remote/router.js";
import { RemoteChat } from "./RemoteChat.js";
import { RemoteComputer } from "./RemoteComputer.js";
import type { RemoteClientPlatform } from "./platform.js";

interface Project { id: string; name: string; path: string }
interface SessionItem { id: string; title: string }
type Page =
  | { kind: "projects" }
  | { kind: "sessions"; project: Project }
  | { kind: "chat"; project: Project; sessionId: string; title: string };
type Screen = Page | { kind: "computer"; back: Page };

const AUTO_RECONNECT_DELAYS_MS = [3_000, 6_000, 12_000, 24_000, 30_000];

function message(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function safeUrlHost(value: string): string {
  try { return new URL(value).host || value; }
  catch { return value; }
}

export function RemoteClientApp({ platform }: { platform: RemoteClientPlatform }): React.JSX.Element {
  const [pairing, setPairing] = useState<RemotePairing>();
  const [connection, setConnection] = useState<RemoteHostConnection>();
  const [connecting, setConnecting] = useState(false);
  const [disconnected, setDisconnected] = useState<string>();
  const [autoReconnectAttempt, setAutoReconnectAttempt] = useState(0);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [pairError, setPairError] = useState("");
  const [screen, setScreen] = useState<Screen>({ kind: "projects" });
  const attempt = useRef(0);
  const lan = useRef<RemoteLanCandidates>(undefined);
  // 窗口拿不到系统的网络信息：按在本地网络处理，联网状态恢复时当作换了网络，重新允许试直连。
  const network = useRef<RemoteNetwork>({ key: "network-0", local: true });
  const router = useRef<RemoteRouter>(undefined);
  const device = useRef<RemoteDeviceInfo>(undefined);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const disconnectConfirmTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  // 先于读取启动链接的 effect 建立；卸载时断开并作废进行中的连接。
  useEffect(() => {
    const created = createRemoteRouter({
      connected: next => setConnection(next),
      closed: reason => {
        setConnection(undefined);
        if (reason) {
          setDisconnected(reason);
          setAutoReconnectAttempt(1);
        }
      },
      lan: candidates => { lan.current = candidates ?? undefined; }
    });
    router.current = created;
    return () => {
      created.disconnect();
      router.current = undefined;
    };
  }, []);

  const clearReconnectTimer = useCallback((): void => {
    if (reconnectTimer.current) {
      clearTimeout(reconnectTimer.current);
      reconnectTimer.current = undefined;
    }
  }, []);

  const connect = useCallback(async (target: RemotePairing, restore: boolean, nextRetryIndex = 0): Promise<void> => {
    clearReconnectTimer();
    const active = router.current;
    if (!active) return;
    const version = ++attempt.current;
    setConnection(undefined);
    setConnecting(true); setPairError("");
    try {
      await active.connect(target, { device: device.current, lan: lan.current, network: network.current });
      if (version !== attempt.current) return;
      if (!restore) setScreen({ kind: "projects" });
      setDisconnected(undefined);
      setAutoReconnectAttempt(0);
      setPairing(target);
    } catch (error) {
      if (version !== attempt.current || error instanceof RemoteConnectSupersededError) return;
      if (restore) {
        setDisconnected(message(error, "重新连接失败。"));
        setAutoReconnectAttempt(nextRetryIndex > 0 ? nextRetryIndex : 0);
      } else {
        setPairError(message(error, "连接失败。"));
      }
    } finally {
      if (version === attempt.current) setConnecting(false);
    }
  }, [clearReconnectTimer]);

  useEffect(() => {
    const online = (): void => {
      network.current = { key: `network-${Date.now()}`, local: true };
      router.current?.network(network.current);
    };
    window.addEventListener("online", online);
    return () => window.removeEventListener("online", online);
  }, []);

  useEffect(() => {
    if (!pairing || connection || !disconnected || connecting) return;
    if (autoReconnectAttempt < 1 || autoReconnectAttempt > AUTO_RECONNECT_DELAYS_MS.length) return;
    const delayMs = AUTO_RECONNECT_DELAYS_MS[autoReconnectAttempt - 1]!;
    reconnectTimer.current = setTimeout(() => {
      reconnectTimer.current = undefined;
      void connect(pairing, true, autoReconnectAttempt + 1);
    }, delayMs);
    return clearReconnectTimer;
  }, [autoReconnectAttempt, clearReconnectTimer, connect, connecting, connection, disconnected, pairing]);

  const pair = useCallback((link: string): void => {
    let target: RemotePairing;
    try { target = parseRemotePairingUrl(link); }
    catch (error) { setPairError(message(error, "配对链接无效。")); return; }
    lan.current = undefined;
    void connect(target, false);
  }, [connect]);

  useEffect(() => {
    let active = true;
    void (async () => {
      device.current = await platform.device().catch(() => undefined);
      const link = await platform.initialLink().catch(() => undefined);
      if (active && link) pair(link);
    })();
    const attempts = attempt;
    return () => {
      active = false;
      attempts.current++;
      clearReconnectTimer();
      clearTimeout(disconnectConfirmTimer.current);
    };
  }, [clearReconnectTimer, pair, platform]);

  useEffect(() => {
    document.title = pairing ? `Biny 远程 · ${connection?.hostName ?? safeUrlHost(pairing.relay)}` : "Biny 远程";
  }, [pairing, connection]);

  const disconnect = (): void => {
    clearReconnectTimer();
    clearTimeout(disconnectConfirmTimer.current);
    setConfirmDisconnect(false);
    setAutoReconnectAttempt(0);
    attempt.current++;
    router.current?.disconnect();
    setConnection(undefined); setPairing(undefined); setDisconnected(undefined); setScreen({ kind: "projects" });
  };

  const requestDisconnect = (): void => {
    setConfirmDisconnect(true);
    clearTimeout(disconnectConfirmTimer.current);
    disconnectConfirmTimer.current = setTimeout(() => setConfirmDisconnect(false), 5_000);
  };

  if (!pairing || (!connection && !disconnected)) {
    return <PairScreen busy={connecting} error={pairError} onPair={pair} />;
  }
  const scheduledRetry = autoReconnectAttempt >= 1 && autoReconnectAttempt <= AUTO_RECONNECT_DELAYS_MS.length;
  return <div className="rc-app">
    <header className="rc-header">
      {screen.kind !== "projects" ? <button type="button" className="rc-button rc-ghost" onClick={() => setScreen(screen.kind === "computer" ? screen.back : screen.kind === "chat" ? { kind: "sessions", project: screen.project } : { kind: "projects" })}>返回</button> : null}
      <div className="rc-header-title">
        <strong>{screen.kind === "projects" ? "项目" : screen.kind === "sessions" ? screen.project.name : screen.kind === "computer" ? "电脑画面" : screen.title}</strong>
        <small>{connection?.hostName ? `${connection.hostName} · ` : ""}{connection?.route === "direct" ? "局域网直连" : safeUrlHost(pairing.relay)} · 端到端加密</small>
      </div>
      {screen.kind !== "computer" ? <button type="button" className="rc-button rc-ghost" disabled={!connection} onClick={() => setScreen({ kind: "computer", back: screen })}>电脑画面</button> : null}
      {confirmDisconnect ? <div className="rc-header-actions">
        <button type="button" className="rc-button rc-danger" onClick={disconnect}>确认断开</button>
        <button type="button" className="rc-button rc-ghost" onClick={() => { clearTimeout(disconnectConfirmTimer.current); setConfirmDisconnect(false); }}>取消</button>
      </div> : <button type="button" className="rc-button rc-ghost" onClick={requestDisconnect}>断开</button>}
    </header>
    {disconnected ? <div className="rc-banner" role="alert">
      <span>{disconnected} 未完成的操作不会自动重发。{scheduledRetry && !connecting ? "正在准备自动重连…" : ""}</span>
      <button type="button" className="rc-button" disabled={connecting} aria-busy={connecting} onClick={() => { setAutoReconnectAttempt(0); void connect(pairing, true, 0); }}>{connecting ? "正在连接…" : "重新连接"}</button>
    </div> : null}
    <main className="rc-main">
      {screen.kind === "projects" ? <ProjectList connection={connection} onOpen={project => setScreen({ kind: "sessions", project })} /> : null}
      {screen.kind === "sessions" ? <SessionList connection={connection} project={screen.project} onOpen={(sessionId, title) => setScreen({ kind: "chat", project: screen.project, sessionId, title })} /> : null}
      {screen.kind === "chat" ? <RemoteChat key={screen.sessionId} connection={connection} projectId={screen.project.id} sessionId={screen.sessionId} /> : null}
      {screen.kind === "computer" ? <RemoteComputer connection={connection} /> : null}
    </main>
  </div>;
}

function PairScreen({ busy, error, onPair }: { busy: boolean; error: string; onPair(link: string): void }): React.JSX.Element {
  const [link, setLink] = useState("");
  return <div className="rc-pair">
    <h1>连接到 Biny</h1>
    <p className="rc-muted">粘贴主机 Biny「设置 → 远程访问」中的配对链接。连接全程端到端加密，中继只转发密文。</p>
    <form className="rc-pair-form" onSubmit={event => { event.preventDefault(); onPair(link); }}>
      <label className="rc-field"><span>配对链接</span>
        <input value={link} onChange={event => setLink(event.target.value)} placeholder="biny://connect?..." spellCheck={false} autoComplete="off" disabled={busy} />
      </label>
      <button type="submit" className="rc-button" disabled={busy || !link.trim()} aria-busy={busy}>{busy ? "正在连接…" : "连接"}</button>
    </form>
    {error ? <p className="rc-error" role="alert">{error}</p> : null}
    <p className="rc-muted rc-small">配对链接拥有主机上全部项目的访问权，只使用来自你自己设备的链接。</p>
  </div>;
}

function ProjectList({ connection, onOpen }: { connection?: RemoteHostConnection; onOpen(project: Project): void }): React.JSX.Element {
  const [projects, setProjects] = useState<Project[]>();
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!connection) return;
    let cancelled = false;
    setError("");
    connection.request<{ items: Project[] }>({ method: "projects" }).then(page => { if (!cancelled) setProjects(page.items); }, cause => { if (!cancelled) setError(message(cause, "读取项目失败。")); });
    return () => { cancelled = true; };
  }, [connection, version]);
  if (error) return <Failure error={error} onRetry={() => setVersion(value => value + 1)} />;
  if (!projects) return <p className="rc-muted rc-pad">正在读取项目…</p>;
  if (!projects.length) return <p className="rc-muted rc-pad">主机上还没有项目。</p>;
  return <ul className="rc-list">{projects.map(project => <li key={project.id}>
    <button type="button" disabled={!connection} onClick={() => onOpen(project)}><strong>{project.name}</strong><small>{project.path}</small></button>
  </li>)}</ul>;
}

function SessionList({ connection, project, onOpen }: { connection?: RemoteHostConnection; project: Project; onOpen(sessionId: string, title: string): void }): React.JSX.Element {
  const [items, setItems] = useState<SessionItem[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const load = useCallback(async (next?: string): Promise<void> => {
    if (!connection) return;
    setBusy(true); setError("");
    try {
      const page = await connection.request<{ items: SessionItem[]; nextCursor?: string }>({ method: "sessions", projectId: project.id, cursor: next });
      setItems(existing => next ? [...existing, ...page.items.filter(item => !existing.some(known => known.id === item.id))] : page.items);
      setCursor(page.nextCursor);
      setLoaded(true);
    } catch (cause) { setError(message(cause, "读取会话失败。")); }
    finally { setBusy(false); }
  }, [connection, project.id]);
  useEffect(() => { void load(); }, [load]);
  const create = async (): Promise<void> => {
    if (!connection) return;
    setBusy(true); setError("");
    try { onOpen((await connection.request<RemoteView>({ method: "create", projectId: project.id })).sessionId, "新会话"); }
    catch (cause) { setError(message(cause, "新建会话失败。")); setBusy(false); }
  };
  return <div className="rc-sessions">
    <div className="rc-pad"><button type="button" className="rc-button rc-primary" disabled={busy || !connection} onClick={() => void create()}>新建会话</button></div>
    {error ? <Failure error={error} onRetry={() => void load()} /> : null}
    {!loaded && !error ? <p className="rc-muted rc-pad">正在读取会话…</p> : null}
    {loaded && !items.length ? <p className="rc-muted rc-pad">这个项目还没有会话。</p> : null}
    <ul className="rc-list">{items.map(item => <li key={item.id}>
      <button type="button" disabled={busy || !connection} onClick={() => onOpen(item.id, item.title)}><strong>{item.title}</strong></button>
    </li>)}</ul>
    {cursor ? <div className="rc-pad"><button type="button" className="rc-button" disabled={busy || !connection} onClick={() => void load(cursor)}>加载更多</button></div> : null}
  </div>;
}

function Failure({ error, onRetry }: { error: string; onRetry(): void }): React.JSX.Element {
  return <p className="rc-error rc-pad" role="alert">{error} <button type="button" className="rc-button rc-ghost" onClick={onRetry}>重试</button></p>;
}
