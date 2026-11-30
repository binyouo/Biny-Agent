import os from "node:os";
import { redactSecrets } from "../utils/secrets.js";
import { createRemotePeerApi, type RemoteDeviceInfo, type RemoteHostProvider } from "./api.js";
import { binyRelayOrigin, remotePairingUrl, remoteRelayUrl } from "./address.js";
import { generateConnectCode } from "./crypto.js";
import { RelayRegistrationRejectedError, runRemoteTunnel } from "./tunnel.js";

/** remoteControl 为 "always" 时，这台手机远程控制整台电脑不再弹窗确认。 */
export interface RemoteDeviceRecord { id: string; name: string; app?: string; lastSeen: string; remoteControl?: "always" }
export interface RemoteDeviceStatus extends RemoteDeviceRecord { online: boolean }
export interface RemoteAccessStatus {
  state: "disabled" | "connecting" | "connected" | "reconnecting" | "error";
  /** 实际使用的中继：自建中继或内置的 Biny 中继。 */
  relay: string;
  /** 是否使用内置的 Biny 中继。 */
  officialRelay: boolean;
  /** 已保存中继令牌；令牌本身不出现在状态里。 */
  hasToken: boolean;
  /** 中继拒绝了注册，需要更换令牌。 */
  tokenRejected: boolean;
  pairingUrl?: string;
  connections: number;
  error?: string;
  /** 实际使用的主机名称；customHostName 为空时取系统名称。 */
  hostName: string;
  customHostName?: string;
  devices: RemoteDeviceStatus[];
  /** 配对码与设备记录能否跨重启保存。 */
  persistent: boolean;
}

/** RemoteAccess 是远程访问配置的唯一权威；持久化层只保存它给出的快照。 */
export interface RemoteAccessSaved {
  hostName?: string;
  /** 自建中继 origin；为空时使用内置的 Biny 中继。 */
  relay?: string;
  /** 中继令牌（注册密钥）。 */
  token?: string;
  /** 用户开启后为 true；应用启动时据此自动恢复。 */
  enabled?: boolean;
  /** 配对码绑定生成它的中继；换中继即换码。 */
  pairing?: { relay: string; code: string };
  devices: RemoteDeviceRecord[];
  revokedDevices: string[];
}

interface RemoteAccessOptions {
  saved?: RemoteAccessSaved;
  save?(state: RemoteAccessSaved): Promise<void>;
  defaultHostName?: string;
  now?(): Date;
}

interface AccessRun {
  relay: string;
  token?: string;
  code: string;
  controller: AbortController;
  task: Promise<void>;
}

const maxDevices = 20;
export const remoteHostNameMaxLength = 64;

export function systemHostName(): string {
  return os.hostname().replace(/\.local$/u, "").slice(0, remoteHostNameMaxLength) || "Biny";
}

/** 一个入口授权整台 Biny；各项目 Host 由远端请求按需接入，关闭不取消已提交回合。 */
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

  /** 应用启动时恢复上次开启的远程访问，沿用同一配对码，已配对设备无需重新扫码。 */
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
    // 同一中继沿用已有配对码；换中继后旧链接已无法路由，生成新码并清空随旧码登记的设备。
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
    run.task = this.run(run);
    // 清理失败仍由 stop 等待并报告，同时避免运行期间出现未观察的拒绝。
    void run.task.catch(() => {
      this.snapshot = { state: "error", connections: 0, error: "远程连接资源未能完全释放，请退出并重新启动 Biny。" };
      this.changed();
    });
    return this.status();
  }

  /** 选择中继：传入自建中继 origin，或传 undefined 切回内置的 Biny 中继；运行中立即换用新中继。 */
  async setRelay(relay: string | undefined): Promise<RemoteAccessStatus> {
    const origin = relay === undefined ? undefined : remoteRelayUrl(relay.trim()).origin;
    const next = origin === binyRelayOrigin ? undefined : origin;
    if (next === this.saved.relay) return this.status();
    this.saved = { ...this.saved, relay: next };
    this.persist();
    await this.restartIfRunning();
    return this.status();
  }

  /** 保存或清除中继令牌；运行中用新令牌重新注册，配对码不变。 */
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

  /** 用户关闭远程访问：下次启动不再自动恢复，配对码保留到重新生成。 */
  async stop(): Promise<RemoteAccessStatus> {
    if (this.saved.enabled) {
      this.saved = { ...this.saved, enabled: false };
      this.persist();
    }
    return await this.halt();
  }

  /** 应用退出：断开连接但保留开启状态，下次启动自动恢复；等待持久化写入完成。 */
  async shutdown(): Promise<void> {
    await this.halt();
    await this.writes;
  }

  private async halt(): Promise<RemoteAccessStatus> {
    const run = this.current;
    if (!run) return this.status();
    run.controller.abort();
    // 立即撤下配对链接，等待通道与 Host 客户端释放后才允许再次开启。
    this.snapshot = { state: "disabled", connections: 0 };
    this.changed();
    await run.task;
    if (this.current === run) this.current = undefined;
    return this.status();
  }

  /** 生成新配对码：旧链接失效，已配对设备和移除记录随旧码一起清空。 */
  async regenerate(): Promise<RemoteAccessStatus> {
    if (!this.current) throw new Error("请先开启远程访问。");
    await this.halt();
    this.saved = { ...this.saved, pairing: undefined, devices: [], revokedDevices: [] };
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

  /** 移除设备并断开它的在线通道；该设备 ID 再次登记会被拒绝，直到重新生成配对码。 */
  removeDevice(deviceId: string): RemoteAccessStatus {
    this.saved = { ...this.saved, devices: this.saved.devices.filter(device => device.id !== deviceId),
      revokedDevices: [...new Set([...this.saved.revokedDevices, deviceId])] };
    this.persist();
    for (const [key, entry] of this.online) if (entry.deviceId === deviceId) { this.online.delete(key); entry.close(); }
    this.changed();
    return this.status();
  }

  /** 设置这台手机远程控制整台电脑时是否每次在电脑上确认。 */
  setRemoteControl(deviceId: string, policy: "ask" | "always"): RemoteAccessStatus {
    if (!this.saved.devices.some(device => device.id === deviceId)) throw new Error("这台手机已经不在已配对列表里。");
    this.saved = { ...this.saved, devices: this.saved.devices.map(device => device.id === deviceId ? { ...device, remoteControl: policy === "always" ? "always" : undefined } : device) };
    this.persist();
    this.changed();
    return this.status();
  }

  private hostName(): string {
    return this.saved.hostName ?? this.options.defaultHostName ?? systemHostName();
  }

  private now(): string {
    return (this.options.now?.() ?? new Date()).toISOString();
  }

  private identify(run: AccessRun, key: symbol, device: RemoteDeviceInfo, close: () => void): { hostName: string } {
    if (run.controller.signal.aborted) throw new Error("Remote access is closed.");
    // 拒绝通过加密响应返回，客户端据此结束连接；直接关通道会让错误原因无法送达。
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

  /** 串行写入完整快照；失败只在状态中提示，不影响当前连接。 */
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

  private async run(run: AccessRun): Promise<void> {
    try {
      await runRemoteTunnel({
        relay: run.relay, code: run.code, registrationKey: run.token, name: this.hostName(),
        createPeer: (emit, close) => {
          const key = Symbol("remote-peer");
          const api = createRemotePeerApi(this.provider, emit, {
            identify: device => this.identify(run, key, device, close),
            screenDevice: device => ({
              name: device.name,
              controlAlwaysAllowed: () => this.saved.devices.find(item => item.id === device.id)?.remoteControl === "always",
              rememberControl: () => { this.setRemoteControl(device.id, "always"); }
            })
          });
          return { handle: request => api.handle(request), close: async () => { this.released(key); await api.close(); } };
        },
        onStatus: state => {
          if (run.controller.signal.aborted) return;
          this.snapshot = { state, connections: this.snapshot.connections,
            pairingUrl: state === "connected" ? remotePairingUrl(run.relay, run.code) : undefined };
          this.changed();
        },
        onPeerCount: connections => {
          if (run.controller.signal.aborted) return;
          this.snapshot = { ...this.snapshot, connections };
          this.changed();
        }
      }, run.controller.signal);
    } catch (cause) {
      if (run.controller.signal.aborted) throw cause;
      this.tokenRejected = cause instanceof RelayRegistrationRejectedError;
      const message = this.tokenRejected ? (run.token ? "中继拒绝了这个令牌，请粘贴有效的中继令牌。" : "这个中继需要令牌才能注册电脑，请先粘贴中继令牌。")
        : redactSecrets(cause instanceof Error ? cause.message : "远程连接失败。").replaceAll(run.code, "[redacted]");
      this.snapshot = { state: "error", connections: 0,
        error: run.token ? message.replaceAll(run.token, "[redacted]") : message };
      this.changed();
    }
  }
}
