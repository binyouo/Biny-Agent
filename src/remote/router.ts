/**
 * 连接线路选择：中继与局域网直连同时拨，先握手成功的胜出；经中继连上后读取电脑的局域网地址，
 * 在连接空闲时换到直连。手机 App 与桌面远程窗口共用这套规则，各自只负责转发推送与界面状态。
 */
import type { RemotePairing } from "./address.js";
import type { RemoteDeviceInfo } from "./api.js";
import { connectRemoteHost, type ConnectOptions, type RemoteHostConnection } from "./client.js";
import type { RemoteLanCandidates } from "./lan.js";

/** 设备当前所在的网络：key 区分不同网络，local 表示 Wi-Fi、有线或 VPN（可能与电脑同网）。 */
export interface RemoteNetwork { key: string; local: boolean }

export interface RemoteRouteTiming {
  /** 直连握手的等待上限；Tailscale 地址更慢，放宽一倍。 */
  directTimeoutMs: number;
  /** 某个网络上直连失败后这么久内不再尝试，直接走中继。 */
  failureMemoryMs: number;
  /** 走中继期间每隔这么久试一次直连。 */
  retryDirectMs: number;
  /** 网络变化后等这么久再试，等新网络的地址稳定。 */
  networkSettleMs: number;
  /** 换线路前要求连续空闲这么久，最多等 idleWaitMs，仍忙就留在中继。 */
  idleQuietMs: number;
  idleWaitMs: number;
  /** 最近这么久内收到过画面推送就不换线路：换线路会结束电脑上的画面会话。 */
  screenQuietMs: number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  now(): number;
}

const defaultTiming: RemoteRouteTiming = {
  directTimeoutMs: 3000, failureMemoryMs: 180_000, retryDirectMs: 60_000, networkSettleMs: 1000, idleQuietMs: 1000, idleWaitMs: 15_000, screenQuietMs: 120_000,
  setTimeout: (callback, ms) => { const handle = setTimeout(callback, ms); (handle as { unref?(): void }).unref?.(); return handle; }, clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>), now: () => Date.now()
};

/** 连接请求被更新的连接或主动断开取代；调用方据此忽略结果，不改动当前状态。 */
export class RemoteConnectSupersededError extends Error {
  constructor() { super("连接已被新的请求取代。"); }
}

export interface RemoteRouteRequest {
  device?: RemoteDeviceInfo;
  timeoutMs?: number;
  /** 上次保存的局域网地址；没有时先走中继，连上后再读取。 */
  lan?: RemoteLanCandidates;
  network?: RemoteNetwork;
  /** false 表示只走中继。 */
  direct?: boolean;
}

export interface RemoteRouterEvents {
  /** 装上一条连接（首次连接或换线路）；推送从这条连接订阅，旧连接随后关闭。 */
  connected(connection: RemoteHostConnection, target: RemotePairing): void;
  /** 当前连接断开；换线路时被换下的旧连接与主动断开都不算。 */
  closed(reason: string | undefined): void;
  /** 经中继读到的局域网地址，调用方可以保存，下次连接时交回。 */
  lan?(candidates: RemoteLanCandidates | null): void;
}

export interface RemoteRouter {
  /** 取代当前连接；被更新的 connect 或 disconnect 取代时以 RemoteConnectSupersededError 拒绝。 */
  connect(target: RemotePairing, request: RemoteRouteRequest): Promise<RemoteHostConnection>;
  /** 网络变了：直连多半已断，探测一次；中继上换到可能同网的网络时稍后试直连。 */
  network(network: RemoteNetwork): void;
  current(): RemoteHostConnection | undefined;
  disconnect(): void;
}

const usable = (lan: RemoteLanCandidates | null | undefined): RemoteLanCandidates | undefined =>
  lan && lan.hosts.length + (lan.tailnet?.length ?? 0) > 0 ? lan : undefined;

/** 第一个成功的连接胜出，其余成功的随后关闭；全部失败时抛出 primary 的错误。 */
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

export function createRemoteRouter(events: RemoteRouterEvents, connect = connectRemoteHost, timing: Partial<RemoteRouteTiming> = {}): RemoteRouter {
  const time = { ...defaultTiming, ...timing };
  let connection: RemoteHostConnection | undefined;
  let generation = 0;
  let pairing: RemotePairing | undefined;
  let device: RemoteDeviceInfo | undefined;
  let candidates: RemoteLanCandidates | undefined;
  let network: RemoteNetwork | undefined;
  let directAllowed = true;
  let trying = false;
  let retryTimer: unknown;
  let lastScreen = Number.NEGATIVE_INFINITY;
  /** 网络 key → 最近一次直连失败的时间。 */
  const failures = new Map<string, number>();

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

  /** 当前网络可以尝试直连：没有关掉、可能与电脑同网、有候选地址，且这个网络最近没失败过。 */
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

  const remember = (failedOn: RemoteNetwork | undefined): void => {
    if (failedOn) failures.set(failedOn.key, time.now());
  };

  const install = (next: RemoteHostConnection, target: RemotePairing): void => {
    const previous = connection;
    connection = next;
    next.onScreen(() => { lastScreen = time.now(); });
    void next.closed.then(reason => {
      if (connection !== next) return;
      connection = undefined;
      stopRetry();
      events.closed(reason);
    });
    events.connected(next, target);
    previous?.close();
    if (next.route === "relay") void afterRelay(next, generation);
  };

  /** 经中继连上后读取最新的局域网地址，并在后台试一次直连；之后定时再试。 */
  const afterRelay = async (current: RemoteHostConnection, mine: number): Promise<void> => {
    if (current.lan) {
      const lan = await current.request<RemoteLanCandidates | null>({ method: "lan" }).catch(() => undefined);
      if (mine !== generation || connection !== current) return;
      if (lan !== undefined) {
        candidates = usable(lan);
        events.lan?.(candidates ?? null);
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

  /** 换线路会让电脑上的会话选择、上传与画面随旧通道结束，只在没有进行中的操作时切换。 */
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
    async connect(target, request) {
      drop();
      const mine = generation;
      // 换了电脑或配对码时，上一台电脑的地址与失败记录都不再适用。
      if (pairing?.code !== target.code || pairing.relay !== target.relay) failures.clear();
      pairing = target;
      device = request.device;
      directAllowed = request.direct !== false;
      if (request.network) network = request.network;
      candidates = usable(request.lan);
      const options: ConnectOptions = { device: request.device, handshakeTimeoutMs: request.timeoutMs };
      // 直连全部失败时记下这个网络，一段时间内不再先试。
      const on = network;
      const direct = directUsable() ? dialDirect(target, options) : [];
      if (direct.length) void Promise.allSettled(direct).then(results => { if (results.every(result => result.status === "rejected") && mine === generation) remember(on); });
      let next: RemoteHostConnection;
      try { next = await firstConnection(connect(target, options), direct); }
      catch (error) { throw mine === generation ? error : new RemoteConnectSupersededError(); }
      if (mine !== generation) { next.close(); throw new RemoteConnectSupersededError(); }
      install(next, target);
      return next;
    },
    network(next) {
      const changed = network?.key !== next.key;
      network = next;
      if (!changed || !connection) return;
      if (connection.route === "direct") void connection.probe(time.directTimeoutMs);
      else if (next.local) time.setTimeout(() => { void tryDirect(); }, time.networkSettleMs);
    },
    current: () => connection,
    disconnect: drop
  };
}
