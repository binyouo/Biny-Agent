import os from "node:os";
import { z } from "zod";
import { redactSecrets } from "../utils/secrets.js";
import { createRemotePeerApi, type RemoteDeviceInfo, type RemoteHostProvider, type RemotePeerApi } from "./api.js";
import { binyRelayOrigin, remotePairingUrl, remoteRelayUrl } from "./address.js";
import { generateConnectCode } from "./crypto.js";
import { startRemoteLanListener, type RemoteLanCandidates, type RemoteLanListener } from "./lan.js";
import { RelayRegistrationRejectedError, runRemoteTunnel } from "./tunnel.js";

export interface RemoteDeviceRecord { id: string; name: string; app?: string; lastSeen: string; remoteControl?: "always" }
export interface RemoteDeviceStatus extends RemoteDeviceRecord { online: boolean }
export interface RemoteAccessStatus {
  state: "disabled" | "connecting" | "connected" | "reconnecting" | "error";
  relay: string;
  officialRelay: boolean;
  hasToken: boolean;
  tokenRejected: boolean;
  pairingUrl?: string;
  connections: number;
  error?: string;
  hostName: string;
  customHostName?: string;
  devices: RemoteDeviceStatus[];
  persistent: boolean;
}

export interface RemoteAccessSaved {
  hostName?: string;
  relay?: string;
  token?: string;
  enabled?: boolean;
  pairing?: { relay: string; code: string };
  devices: RemoteDeviceRecord[];
  revokedDevices: string[];
  /** 换掉的旧配对码；保留期内仍在原中继上应答，告诉持旧码的设备需要重新配对。 */
  retired?: RetiredCode[];
}

export interface RetiredCode { relay: string; code: string; at: string }

interface RemoteAccessOptions {
  saved?: RemoteAccessSaved;
  save?(state: RemoteAccessSaved): Promise<void>;
  defaultHostName?: string;
  now?(): Date;
  /** 同时开放局域网直连；port 省略时用 23019。桌面端开启，测试与 CLI 默认只走中继。 */
  lan?: { port?: number; host?: string };
}

interface AccessRun {
  relay: string;
  token?: string;
  code: string;
  controller: AbortController;
  task: Promise<void>;
}

const maxDevices = 20;
const iceServerSchema = z.object({ urls: z.union([z.string().max(512), z.array(z.string().max(512)).max(8)]), username: z.string().max(512).optional(), credential: z.string().max(512).optional() });
const iceServersSchema = z.union([z.array(iceServerSchema).max(8), z.object({ iceServers: z.array(iceServerSchema).max(8) })]);
const retiredCodeTtlMs = 30 * 24 * 60 * 60 * 1000;
// 每个旧码各占一条中继连接，只保留最近的这些。
const maxRetiredCodes = 20;
export const remoteHostNameMaxLength = 64;

export function systemHostName(): string {
  return os.hostname().replace(/\.local$/u, "").slice(0, remoteHostNameMaxLength) || "Biny";
}

export class RemoteAccess {
  private current?: AccessRun;
  private snapshot: Pick<RemoteAccessStatus, "state" | "pairingUrl" | "connections" | "error"> = { state: "disabled", connections: 0 };
  private saved: RemoteAccessSaved;
  private readonly online = new Map<symbol, { deviceId: string; close(): void }>();
  private writes = Promise.resolve();
  private saveError?: string;
  private tokenRejected = false;

  constructor(
    private readonly provider: RemoteHostProvider,
    private readonly changed: () => void,
    private readonly options: RemoteAccessOptions = {}
  ) {
    this.saved = structuredClone(options.saved ?? { devices: [], revokedDevices: [] });
  }

  private relay(): string { return this.saved.relay ?? binyRelayOrigin; }

  status(): RemoteAccessStatus {
    const online = new Set([...this.online.values()].map(entry => entry.deviceId));
    return {
      ...this.snapshot,
      relay: this.current?.relay ?? this.relay(),
      officialRelay: this.saved.relay === undefined,
      hasToken: Boolean(this.saved.token),
      tokenRejected: this.tokenRejected,
      error: this.snapshot.error ?? this.saveError,
      hostName: this.hostName(),
      customHostName: this.saved.hostName,
      devices: this.saved.devices.map(device => ({ ...device, online: online.has(device.id) })),
      persistent: this.options.save !== undefined
    };
  }

  resume(): void {
    if (!this.saved.enabled || this.current) return;
    try { this.start(); }
    catch (cause) {
      this.snapshot = { state: "error", connections: 0, error: `无法恢复远程访问：${redactSecrets(cause instanceof Error ? cause.message : String(cause))}` };
      this.changed();
    }
  }

  start(): RemoteAccessStatus {
    if (this.current) throw new Error("请先关闭当前远程访问。");
    const relay = remoteRelayUrl(this.relay()).origin;
    let code = this.saved.pairing?.relay === relay ? this.saved.pairing.code : undefined;
    if (!code) {
      code = generateConnectCode();
      this.saved = { ...this.saved, pairing: { relay, code }, devices: [], revokedDevices: [] };
    }
    this.saved = { ...this.saved, enabled: true };
    this.persist();
    this.tokenRejected = false;
    const run: AccessRun = { relay, token: this.saved.token, code, controller: new AbortController(), task: Promise.resolve() };
    this.current = run;
    this.snapshot = { state: "connecting", connections: 0 };
    this.changed();
    // 旧码的通道与当前配对同生同灭；等它们都释放后才算这一轮结束。
    run.task = Promise.allSettled([this.run(run), ...this.retiredCodes(relay).map(retired => this.runRetired(run, retired.code))]).then(([main]) => {
      if (main!.status === "rejected") throw main!.reason;
    });
    void run.task.catch(() => {
      this.snapshot = { state: "error", connections: 0, error: "远程连接资源未能完全释放，请退出并重新启动 Biny。" };
      this.changed();
    });
    return this.status();
  }

  async setRelay(relay: string | undefined): Promise<RemoteAccessStatus> {
    const origin = relay === undefined ? undefined : remoteRelayUrl(relay.trim()).origin;
    const next = origin === binyRelayOrigin ? undefined : origin;
    if (next === this.saved.relay) return this.status();
    this.saved = { ...this.saved, relay: next };
    this.persist();
    await this.restartIfRunning();
    return this.status();
  }

  async setToken(token: string | undefined): Promise<RemoteAccessStatus> {
    const value = token?.trim() || undefined;
    this.saved = { ...this.saved, token: value };
    this.persist();
    this.tokenRejected = false;
    await this.restartIfRunning();
    return this.status();
  }

  private async restartIfRunning(): Promise<void> {
    if (!this.current) { this.changed(); return; }
    await this.halt();
    this.start();
  }

  async stop(): Promise<RemoteAccessStatus> {
    if (this.saved.enabled) {
      this.saved = { ...this.saved, enabled: false };
      this.persist();
    }
    return await this.halt();
  }

  async shutdown(): Promise<void> {
    await this.halt();
    await this.writes;
  }

  private async halt(): Promise<RemoteAccessStatus> {
    const run = this.current;
    if (!run) return this.status();
    run.controller.abort();
    this.snapshot = { state: "disabled", connections: 0 };
    this.changed();
    // 释放超时照常报错，但这一轮已中止，不能留在 current 里让之后的停止、重新生成都失败。
    try { await run.task; }
    finally { if (this.current === run) this.current = undefined; }
    return this.status();
  }

  async regenerate(): Promise<RemoteAccessStatus> {
    if (!this.current) throw new Error("请先开启远程访问。");
    // 先落盘再停止：即使通道释放失败，旧码也不会在下次启动时被恢复。
    this.saved = { ...this.saved, retired: this.retire(this.saved.pairing), pairing: undefined, devices: [], revokedDevices: [] };
    this.persist();
    await this.halt();
    return this.start();
  }

  setHostName(name: string): RemoteAccessStatus {
    const trimmed = name.trim();
    if (trimmed.length > remoteHostNameMaxLength) throw new Error(`设备名称不能超过 ${remoteHostNameMaxLength} 个字符。`);
    this.saved = { ...this.saved, hostName: trimmed || undefined };
    this.persist();
    this.changed();
    return this.status();
  }

  /**
   * 移除设备并轮换配对码。设备 ID 由客户端自报，被移除的设备换个 ID 就能重新登记；只有换掉
   * 它持有的配对码才能真正撤销。所有连接随之断开，其他设备用新链接重新配对，已保存的设备
   * 记录（名称、远程控制偏好）保留。
   */
  async removeDevice(deviceId: string): Promise<RemoteAccessStatus> {
    const pairing = this.saved.pairing;
    this.saved = { ...this.saved, devices: this.saved.devices.filter(device => device.id !== deviceId),
      retired: this.retire(pairing), pairing: pairing ? { relay: pairing.relay, code: generateConnectCode() } : undefined };
    this.persist();
    if (!this.current) { this.changed(); return this.status(); }
    await this.halt();
    return this.start();
  }

  setRemoteControl(deviceId: string, policy: "ask" | "always"): RemoteAccessStatus {
    if (!this.saved.devices.some(device => device.id === deviceId)) throw new Error("这台手机已经不在已配对列表里。");
    this.saved = { ...this.saved, devices: this.saved.devices.map(device => device.id === deviceId ? { ...device, remoteControl: policy === "always" ? "always" : undefined } : device) };
    this.persist();
    this.changed();
    return this.status();
  }

  /** 记下被换掉的配对码，并去掉超过保留期或超出数量的旧码。 */
  private retire(pairing: RemoteAccessSaved["pairing"]): RetiredCode[] | undefined {
    const kept = this.retiredCodes();
    const next = (pairing ? [...kept, { relay: pairing.relay, code: pairing.code, at: this.now() }] : kept).slice(-maxRetiredCodes);
    return next.length ? next : undefined;
  }

  private retiredCodes(relay?: string): RetiredCode[] {
    const cutoff = (this.options.now?.() ?? new Date()).getTime() - retiredCodeTtlMs;
    return (this.saved.retired ?? []).filter(item => Date.parse(item.at) > cutoff && (relay === undefined || item.relay === relay));
  }

  private hostName(): string {
    return this.saved.hostName ?? this.options.defaultHostName ?? systemHostName();
  }

  private now(): string {
    return (this.options.now?.() ?? new Date()).toISOString();
  }

  private identify(run: AccessRun, key: symbol, device: RemoteDeviceInfo, close: () => void): { hostName: string } {
    if (run.controller.signal.aborted) throw new Error("Remote access is closed.");
    if (this.saved.revokedDevices.includes(device.id)) throw new Error("此设备已在主机上移除；需要主机重新生成配对码后再配对。");
    this.online.set(key, { deviceId: device.id, close });
    const previous = this.saved.devices.find(item => item.id === device.id);
    const record: RemoteDeviceRecord = { id: device.id, name: device.name, app: device.app, lastSeen: this.now(), remoteControl: previous?.remoteControl };
    this.saved = { ...this.saved, devices: [record, ...this.saved.devices.filter(item => item.id !== device.id)].slice(0, maxDevices) };
    this.persist();
    this.changed();
    return { hostName: this.hostName() };
  }

  private released(key: symbol): void {
    const entry = this.online.get(key);
    if (!entry) return;
    this.online.delete(key);
    this.saved = { ...this.saved, devices: this.saved.devices.map(device => device.id === entry.deviceId ? { ...device, lastSeen: this.now() } : device) };
    this.persist();
    this.changed();
  }

  private persist(): void {
    const save = this.options.save;
    if (!save) return;
    const state = structuredClone(this.saved);
    this.writes = this.writes.then(() => save(state)).then(() => {
      if (this.saveError) { this.saveError = undefined; this.changed(); }
    }, () => {
      this.saveError = "远程访问设置保存失败，重启后可能需要重新配对。";
      this.changed();
    });
  }

  /** 旧码只回复 pairing-replaced；它的注册失败不影响当前配对，也不显示在状态里。 */
  private async runRetired(run: AccessRun, code: string): Promise<void> {
    await runRemoteTunnel({ relay: run.relay, code, registrationKey: run.token, name: this.hostName() }, run.controller.signal).catch(() => undefined);
  }

  /**
   * 实时画面用的 TURN/STUN 服务器：向当前中继申请（带中继令牌）；中继不提供或请求失败时为空，
   * 这时只有同一网络或 Tailscale 内能连通实时画面，其余情况手机继续看截图帧。
   */
  async iceServers(): Promise<Array<{ urls: string | string[]; username?: string; credential?: string }>> {
    const run = this.current;
    if (!run) return [];
    try {
      const response = await fetch(new URL("/turn", run.relay), { method: "POST", headers: run.token ? { authorization: `Bearer ${run.token}` } : {}, signal: AbortSignal.timeout(3000) });
      if (!response.ok) return [];
      const body = iceServersSchema.safeParse(await response.json());
      if (!body.success) return [];
      return Array.isArray(body.data) ? body.data : body.data.iceServers;
    } catch { return []; }
  }

  /** 中继通道与局域网直连通道共用同一套设备登记与请求处理。 */
  private createPeer(run: AccessRun, lan: (() => RemoteLanCandidates) | undefined, emit: (value: unknown) => void, close: () => void): RemotePeerApi {
    const key = Symbol("remote-peer");
    const api = createRemotePeerApi(this.provider, emit, {
      identify: device => this.identify(run, key, device, close),
      screenDevice: device => ({
        name: device.name,
        controlAlwaysAllowed: () => this.saved.devices.find(item => item.id === device.id)?.remoteControl === "always",
        rememberControl: () => { this.setRemoteControl(device.id, "always"); }
      }),
      lan
    });
    return { handle: request => api.handle(request), mobile: api.mobile, close: async () => { this.released(key); await api.close(); } };
  }

  /**
   * 局域网直连与中继同生同灭。端口打不开（被占用以外的错误）时只走中继，不影响远程访问本身。
   */
  private async runLan(run: AccessRun, counts: { relay: number; lan: number }, publish: () => void): Promise<RemoteLanListener | undefined> {
    if (!this.options.lan) return undefined;
    const listener: RemoteLanListener | undefined = await startRemoteLanListener({
      code: run.code, port: this.options.lan.port, host: this.options.lan.host,
      createPeer: (emit, close) => this.createPeer(run, () => listener!.candidates(), emit, close),
      onPeerCount: count => { counts.lan = count; publish(); }
    }).catch(() => undefined);
    if (listener && run.controller.signal.aborted) { await listener.close(); return undefined; }
    return listener;
  }

  private async run(run: AccessRun): Promise<void> {
    const counts = { relay: 0, lan: 0 };
    const publish = (): void => {
      if (run.controller.signal.aborted) return;
      this.snapshot = { ...this.snapshot, connections: counts.relay + counts.lan };
      this.changed();
    };
    const lan = await this.runLan(run, counts, publish);
    try {
      await runRemoteTunnel({
        relay: run.relay, code: run.code, registrationKey: run.token, name: this.hostName(),
        createPeer: (emit, close) => this.createPeer(run, lan ? () => lan.candidates() : undefined, emit, close),
        onStatus: state => {
          if (run.controller.signal.aborted) return;
          this.snapshot = { state, connections: this.snapshot.connections,
            pairingUrl: state === "connected" ? remotePairingUrl(run.relay, run.code) : undefined };
          this.changed();
        },
        onPeerCount: connections => { counts.relay = connections; publish(); }
      }, run.controller.signal);
    } catch (cause) {
      if (run.controller.signal.aborted) throw cause;
      this.tokenRejected = cause instanceof RelayRegistrationRejectedError;
      const message = this.tokenRejected ? (run.token ? "中继拒绝了这个令牌，请粘贴有效的中继令牌。" : "这个中继需要令牌才能注册电脑，请先粘贴中继令牌。")
        : redactSecrets(cause instanceof Error ? cause.message : "远程连接失败。").replaceAll(run.code, "[redacted]");
      this.snapshot = { state: "error", connections: 0,
        error: run.token ? message.replaceAll(run.token, "[redacted]") : message };
      this.changed();
    } finally {
      await lan?.close();
    }
  }
}
