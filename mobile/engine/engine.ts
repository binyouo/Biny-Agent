import { parseRemotePairingUrl, remotePairingUrl, type RemotePairing } from "../../src/remote/address.js";
import type { RemoteDeviceInfo } from "../../src/remote/api.js";
import { connectRemoteHost, RemoteOutcomeUnknownError, RemotePairingReplacedError, type ConnectOptions, type RemoteHostConnection, type RemoteRequestInput } from "../../src/remote/client.js";
import type { RemoteLanCandidates } from "../../src/remote/lan.js";

export interface EngineNetwork { key: string; local: boolean }

export type EngineCommand =
  | { id: string; type: "connect"; link: string; device?: RemoteDeviceInfo; timeoutMs?: number; lan?: RemoteLanCandidates; network?: EngineNetwork; direct?: boolean }
  | { id: string; type: "request"; request: RemoteRequestInput; requestId?: string }
  | { id: string; type: "probe"; timeoutMs?: number }
  | { id: string; type: "network"; network: EngineNetwork }
  | { id: string; type: "disconnect" };

export type EngineEvent =
  | { type: "reply"; id: string; ok: true; result?: unknown }
  | { type: "reply"; id: string; ok: false; error: string; superseded?: true; unknown?: true; replaced?: true }
  | { type: "connected"; hostName?: string; relayHost: string; link: string; attachmentThumbnails?: true; screenRtc?: true; route?: "direct" }
  | { type: "closed"; reason?: string }
  | { type: "update"; view: unknown; event?: string }
  | { type: "turn"; sessionId: string; turn: unknown }
  | { type: "screen"; push: unknown }
  | { type: "running"; items: unknown }
  | { type: "lan"; candidates: RemoteLanCandidates | null };

export interface RemoteEngine { handle(command: EngineCommand): void }

export interface EngineTiming {
  directTimeoutMs: number;
  failureMemoryMs: number;
  retryDirectMs: number;
  networkSettleMs: number;
  idleQuietMs: number;
  idleWaitMs: number;
  screenQuietMs: number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  now(): number;
}

const defaultTiming: EngineTiming = {
  directTimeoutMs: 3000, failureMemoryMs: 180_000, retryDirectMs: 60_000, networkSettleMs: 1000, idleQuietMs: 1000, idleWaitMs: 15_000, screenQuietMs: 120_000,
  setTimeout: (callback, ms) => { const handle = setTimeout(callback, ms); (handle as { unref?(): void }).unref?.(); return handle; }, clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>), now: () => Date.now()
};

async function firstConnection(primary: Promise<RemoteHostConnection>, others: Array<Promise<RemoteHostConnection>>): Promise<RemoteHostConnection> {
  const all = [primary, ...others];
  let winner: RemoteHostConnection | undefined;
  return await new Promise<RemoteHostConnection>((resolve, reject) => {
    let failed = 0;
    for (const attempt of all) {
      attempt.then(connection => {
        if (winner) { connection.close(); return; }
        winner = connection;
        resolve(connection);
      }, () => {
        if (++failed === all.length) primary.catch(reject);
      });
    }
  });
}

export function createRemoteEngine(post: (event: EngineEvent) => void, connect = connectRemoteHost, timing: Partial<EngineTiming> = {}): RemoteEngine {
  const time = { ...defaultTiming, ...timing };
  let connection: RemoteHostConnection | undefined;
  let generation = 0;
  let pairing: RemotePairing | undefined;
  let device: RemoteDeviceInfo | undefined;
  let candidates: RemoteLanCandidates | undefined;
  let network: EngineNetwork | undefined;
  let directAllowed = true;
  let trying = false;
  let retryTimer: unknown;
  let lastScreen = Number.NEGATIVE_INFINITY;
  const failures = new Map<string, number>();

  const fail = (id: string, error: unknown): void => post({ type: "reply", id, ok: false, error: error instanceof Error && error.message ? error.message : "操作失败。",
    unknown: error instanceof RemoteOutcomeUnknownError ? true : undefined, replaced: error instanceof RemotePairingReplacedError ? true : undefined });
  const stopRetry = (): void => {
    if (retryTimer !== undefined) time.clearTimeout(retryTimer);
    retryTimer = undefined;
  };
  const drop = (): void => {
    generation++;
    stopRetry();
    const current = connection;
    connection = undefined;
    current?.close();
  };

  const directUsable = (): boolean => {
    if (!directAllowed || !candidates || !network?.local) return false;
    const failed = failures.get(network.key);
    return failed === undefined || time.now() - failed >= time.failureMemoryMs;
  };

  const dialDirect = (target: RemotePairing, options: ConnectOptions): Array<Promise<RemoteHostConnection>> => {
    if (!candidates) return [];
    const lan = candidates;
    return [
      ...lan.hosts.map(host => connect(target, { ...options, direct: { host, port: lan.port }, handshakeTimeoutMs: time.directTimeoutMs })),
      ...(lan.tailnet ?? []).map(host => connect(target, { ...options, direct: { host, port: lan.port }, handshakeTimeoutMs: time.directTimeoutMs * 2 }))
    ];
  };

  const remember = (failedOn: EngineNetwork | undefined): void => {
    if (failedOn) failures.set(failedOn.key, time.now());
  };

  const install = (next: RemoteHostConnection, target: RemotePairing): void => {
    const previous = connection;
    connection = next;
    next.onUpdate(update => post({ type: "update", view: update.view, event: update.event }));
    next.onTurn(update => post({ type: "turn", sessionId: update.sessionId, turn: update.turn }));
    next.onScreen(push => { lastScreen = time.now(); post({ type: "screen", push }); });
    next.onRunning(push => post({ type: "running", items: push.items }));
    void next.closed.then(reason => {
      if (connection !== next) return;
      connection = undefined;
      stopRetry();
      post({ type: "closed", reason });
    });
    previous?.close();
    post({ type: "connected", hostName: next.hostName, relayHost: new URL(target.relay).host, link: remotePairingUrl(target.relay, target.code),
      attachmentThumbnails: next.attachmentThumbnails ? true : undefined, screenRtc: next.screenRtc ? true : undefined, route: next.route === "direct" ? "direct" : undefined });
    if (next.route === "relay") void afterRelay(next, generation);
  };

  const afterRelay = async (current: RemoteHostConnection, mine: number): Promise<void> => {
    if (current.lan) {
      const lan = await current.request<RemoteLanCandidates | null>({ method: "lan" }).catch(() => undefined);
      if (mine !== generation || connection !== current) return;
      if (lan !== undefined) {
        candidates = lan && lan.hosts.length + (lan.tailnet?.length ?? 0) > 0 ? lan : undefined;
        post({ type: "lan", candidates: candidates ?? null });
      }
    }
    void tryDirect();
    scheduleRetry();
  };

  const scheduleRetry = (): void => {
    stopRetry();
    if (connection?.route !== "relay") return;
    retryTimer = time.setTimeout(() => { retryTimer = undefined; void tryDirect().finally(scheduleRetry); }, time.retryDirectMs);
  };

  const waitIdle = async (current: RemoteHostConnection, mine: number): Promise<boolean> => {
    const deadline = time.now() + time.idleWaitMs;
    let quietSince: number | undefined;
    while (mine === generation && connection === current) {
      const now = time.now();
      const quiet = current.idle() && now - lastScreen >= time.screenQuietMs;
      quietSince = quiet ? quietSince ?? now : undefined;
      if (quietSince !== undefined && now - quietSince >= time.idleQuietMs) return true;
      if (now >= deadline) return false;
      await new Promise<void>(resolve => { time.setTimeout(resolve, 200); });
    }
    return false;
  };

  const tryDirect = async (): Promise<void> => {
    const current = connection;
    const target = pairing;
    if (trying || !current || current.route !== "relay" || !target || !directUsable()) return;
    trying = true;
    const mine = generation;
    const on = network;
    try {
      const attempts = dialDirect(target, { device });
      let next: RemoteHostConnection;
      try { next = await firstConnection(attempts[0]!, attempts.slice(1)); }
      catch { if (mine === generation) remember(on); return; }
      if (mine !== generation || connection !== current || !(await waitIdle(current, mine))) { next.close(); return; }
      stopRetry();
      install(next, target);
    } finally { trying = false; }
  };

  return {
    handle(command) {
      if (command.type === "disconnect") { drop(); post({ type: "reply", id: command.id, ok: true }); return; }
      if (command.type === "probe") {
        if (!connection) { post({ type: "reply", id: command.id, ok: true, result: false }); return; }
        void connection.probe(command.timeoutMs).then(alive => post({ type: "reply", id: command.id, ok: true, result: alive }));
        return;
      }
      if (command.type === "network") {
        const changed = network?.key !== command.network.key;
        network = command.network;
        post({ type: "reply", id: command.id, ok: true });
        if (!changed || !connection) return;
        if (connection.route === "direct") void connection.probe(time.directTimeoutMs);
        else if (network.local) time.setTimeout(() => { void tryDirect(); }, time.networkSettleMs);
        return;
      }
      if (command.type === "request") {
        if (!connection) { fail(command.id, new Error("尚未连接主机。")); return; }
        connection.request(command.request, { id: command.requestId }).then(result => post({ type: "reply", id: command.id, ok: true, result }), error => fail(command.id, error));
        return;
      }
      drop();
      const mine = generation;
      let target: RemotePairing;
      try { target = parseRemotePairingUrl(command.link); }
      catch (error) { fail(command.id, error); return; }
      if (pairing?.code !== target.code || pairing.relay !== target.relay) failures.clear();
      pairing = target;
      device = command.device;
      directAllowed = command.direct !== false;
      if (command.network) network = command.network;
      candidates = command.lan && command.lan.hosts.length + (command.lan.tailnet?.length ?? 0) > 0 ? command.lan : undefined;
      const superseded = (): void => post({ type: "reply", id: command.id, ok: false, error: "连接已被新的请求取代。", superseded: true });
      const options: ConnectOptions = { device: command.device, handshakeTimeoutMs: command.timeoutMs };
      const on = network;
      const direct = directUsable() ? dialDirect(target, options) : [];
      if (direct.length) void Promise.allSettled(direct).then(results => { if (results.every(result => result.status === "rejected") && mine === generation) remember(on); });
      firstConnection(connect(target, options), direct).then(next => {
        if (mine !== generation) { next.close(); superseded(); return; }
        install(next, target);
        post({ type: "reply", id: command.id, ok: true });
      }, error => { if (mine === generation) fail(command.id, error); else superseded(); });
    }
  };
}

interface WebKitBridge { messageHandlers?: { binyEngine?: { postMessage(value: unknown): void } } }
const webkit = (globalThis as { webkit?: WebKitBridge }).webkit;
const handler = webkit?.messageHandlers?.binyEngine;
if (handler) (globalThis as { binyEngine?: RemoteEngine }).binyEngine = createRemoteEngine(event => handler.postMessage(event));
