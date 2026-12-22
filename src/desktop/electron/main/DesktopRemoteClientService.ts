import { randomUUID } from "node:crypto";
import { parseRemotePairingUrl, remotePairingUrl } from "../../../remote/address.js";
import type { RemoteDeviceInfo } from "../../../remote/api.js";
import type { DesktopRemoteClientOpenInput as RemoteClientOpenInput, DesktopRemoteClientStatus as RemoteClientStatus } from "../../protocol.js";
import type { DesktopRemoteStore, RemoteClientSaved } from "./DesktopRemoteStore.js";

export class DesktopRemoteClientService {
  private saved: RemoteClientSaved;

  constructor(
    private readonly store: DesktopRemoteStore,
    private readonly identity: () => Omit<RemoteDeviceInfo, "id">,
    private readonly openWindow: (link: string, device: RemoteDeviceInfo) => void,
    private readonly now: () => Date = () => new Date()
  ) {
    this.saved = store.client();
  }

  status(): RemoteClientStatus {
    return {
      hosts: this.saved.hosts.map(({ id, label, addedAt, lastUsedAt }) => ({ id, label, addedAt, lastUsedAt })),
      openOnLaunch: this.saved.openOnLaunch,
      lastHostId: this.saved.lastHostId,
      persistent: this.store.persistent
    };
  }

  async open(input: RemoteClientOpenInput): Promise<RemoteClientStatus> {
    const at = this.now().toISOString();
    let link: string;
    if ("hostId" in input) {
      const host = this.saved.hosts.find(item => item.id === input.hostId);
      if (!host) throw new Error("这台主机已不在记住的列表中。");
      link = host.link;
      this.saved = { ...this.saved, lastHostId: host.id, hosts: this.saved.hosts.map(item => item.id === host.id ? { ...item, lastUsedAt: at } : item) };
    } else {
      const pairing = parseRemotePairingUrl(input.link);
      link = remotePairingUrl(pairing.relay, pairing.code);
      if (input.remember) {
        const existing = this.saved.hosts.find(item => item.link === link);
        const id = existing?.id ?? randomUUID();
        const entry = { id, label: new URL(pairing.relay).host, link, addedAt: existing?.addedAt ?? at, lastUsedAt: at };
        this.saved = { ...this.saved, lastHostId: id, hosts: [entry, ...this.saved.hosts.filter(item => item.id !== id)].slice(0, 50) };
      }
    }
    await this.persist();
    this.openWindow(link, this.device());
    return this.status();
  }

  openLink(link: string): void {
    this.openWindow(link, this.device());
  }

  async forget(hostId: string): Promise<RemoteClientStatus> {
    this.saved = { ...this.saved, hosts: this.saved.hosts.filter(item => item.id !== hostId), lastHostId: this.saved.lastHostId === hostId ? undefined : this.saved.lastHostId };
    await this.persist();
    return this.status();
  }

  async setOpenOnLaunch(mode: RemoteClientSaved["openOnLaunch"]): Promise<RemoteClientStatus> {
    this.saved = { ...this.saved, openOnLaunch: mode };
    await this.persist();
    return this.status();
  }

  async openOnLaunch(): Promise<void> {
    const hostId = this.saved.lastHostId;
    if (this.saved.openOnLaunch !== "last" || !hostId || !this.saved.hosts.some(item => item.id === hostId)) return;
    await this.open({ hostId });
  }

  /** 本机在主机设备列表里的固定身份。 */
  device(): RemoteDeviceInfo {
    if (!this.saved.deviceId) {
      this.saved = { ...this.saved, deviceId: randomUUID() };
      void this.persist().catch(() => undefined);
    }
    return { id: this.saved.deviceId!, ...this.identity() };
  }

  private async persist(): Promise<void> {
    await this.store.saveClient(this.saved);
  }
}
