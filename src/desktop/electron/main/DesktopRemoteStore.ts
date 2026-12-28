import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import type { RemoteAccessSaved } from "../../../remote/access.js";
import { binyRelayOrigin } from "../../../remote/address.js";
import { moveIntoPlace } from "../../../utils/fs.js";
import type { SafeStorageCipher } from "./DesktopSafeStorageCredentialStore.js";

const deviceRecord = z.object({ id: z.string().min(1).max(200), name: z.string().max(200), app: z.string().max(200).optional(), lastSeen: z.string().max(64), remoteControl: z.literal("always").optional() }).strict();
const remoteHostLink = z.object({ id: z.string().uuid(), label: z.string().max(300), link: z.string().max(4096), addedAt: z.string().max(64), lastUsedAt: z.string().max(64).optional() }).strict();
const persistedSchema = z.object({
  version: z.literal(1),
  host: z.preprocess(migrateLegacyHost, z.object({
    hostName: z.string().max(200).optional(),
    relay: z.string().max(2048).optional(),
    token: z.string().max(8192).optional(),
    enabled: z.boolean().optional(),
    pairing: z.object({ relay: z.string().max(2048), code: z.string().max(200) }).strict().optional(),
    devices: z.array(deviceRecord).max(100),
    revokedDevices: z.array(z.string().max(200)).max(1000),
    retired: z.array(z.object({ relay: z.string().max(2048), code: z.string().max(200), at: z.string().max(64) }).strict()).max(100).optional()
  }).strict()),
  client: z.object({
    deviceId: z.string().uuid().optional(),
    hosts: z.array(remoteHostLink).max(50),
    openOnLaunch: z.enum(["none", "last"]),
    lastHostId: z.string().uuid().optional()
  }).strict()
}).strict();

function migrateLegacyHost(value: unknown): unknown {
  if (!value || typeof value !== "object") return value;
  const host = value as Record<string, unknown>;
  const pairing = host.pairing as Record<string, unknown> | undefined;
  if (!pairing || !("enabled" in pairing || "registrationKey" in pairing)) return value;
  const { registrationKey, enabled, relay, code } = pairing as { registrationKey?: string; enabled?: boolean; relay: string; code: string };
  return { ...host, relay: relay === binyRelayOrigin ? undefined : relay, token: registrationKey, enabled, pairing: { relay, code } };
}
export type RemoteClientSaved = z.infer<typeof persistedSchema>["client"];
type Persisted = z.infer<typeof persistedSchema>;

const LEGACY_FILE = "remote-access.enc";
export const SEALED_REMOTE_FILE = "remote-access.sealed";

export class DesktopRemoteStore {
  private state: Persisted = { version: 1, host: { devices: [], revokedDevices: [] }, client: { hosts: [], openOnLaunch: "none" } };
  private writable = false;
  private writes = Promise.resolve();
  loadError?: string;

  constructor(private readonly root: string, private readonly cipher: () => Promise<SafeStorageCipher>, private readonly fileName = LEGACY_FILE) {}

  get persistent(): boolean { return this.writable; }

  async load(): Promise<void> {
    const cipher = await this.cipher();
    if (!cipher.isAvailable()) { this.loadError = "系统加密存储不可用，远程访问配对不会跨重启保存。"; return; }
    let raw: string;
    try { raw = await fs.readFile(path.join(this.root, this.fileName), "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") { this.loadError = "无法读取远程访问设置，本次修改不会保存。"; return; }
      this.writable = true;
      return;
    }
    try {
      this.state = persistedSchema.parse(JSON.parse(cipher.decrypt(Buffer.from(raw.trim(), "base64"))));
      this.writable = true;
    } catch {
      this.loadError = "远程访问设置无法解密或格式无效，本次修改不会保存。";
    }
  }

  host(): RemoteAccessSaved { return structuredClone(this.state.host); }
  client(): RemoteClientSaved { return structuredClone(this.state.client); }

  async saveHost(host: RemoteAccessSaved): Promise<void> {
    await this.write(state => ({ ...state, host: structuredClone(host) }));
  }

  async saveClient(client: RemoteClientSaved): Promise<void> {
    await this.write(state => ({ ...state, client: structuredClone(client) }));
  }

  private async write(change: (state: Persisted) => Persisted): Promise<void> {
    this.state = persistedSchema.parse(change(this.state));
    if (!this.writable) return;
    const snapshot = JSON.stringify(this.state);
    const run = this.writes.then(async () => {
      const encrypted = (await this.cipher()).encrypt(snapshot).toString("base64");
      const target = path.join(this.root, this.fileName);
      const temporary = `${target}.${process.pid}.tmp`;
      await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
      await fs.writeFile(temporary, encrypted, { encoding: "utf8", mode: 0o600 });
      await moveIntoPlace(temporary, target);
    });
    this.writes = run.catch(() => undefined);
    await run;
  }
}
