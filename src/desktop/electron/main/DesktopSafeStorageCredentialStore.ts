import { existsSync, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { CredentialStore } from "../../../config/credentials.js";
import { assertTestStatePathIsolated } from "../../../config/paths.js";
import { moveIntoPlace } from "../../../utils/fs.js";

const CREDENTIALS_FILE = "credentials.enc";

export interface SafeStorageCipher {
  isAvailable(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(payload: Buffer): string;
}

/** Chromium safeStorage reads the login Keychain, which an isolated HOME (tests or sandboxes) does not have. */
export function configureSafeStorageForHome(
  app: { commandLine: { appendSwitch(name: string): void } },
  platform: NodeJS.Platform = process.platform,
  homeDir: string = os.homedir()
): boolean {
  if (platform !== "darwin" || hasMacLoginKeychain(homeDir)) return false;
  app.commandLine.appendSwitch("use-mock-keychain");
  return true;
}

function hasMacLoginKeychain(homeDir: string): boolean {
  return ["login.keychain-db", "login.keychain"]
    .some((name) => existsSync(path.join(homeDir, "Library", "Keychains", name)));
}

export async function electronSafeStorageCipher(): Promise<SafeStorageCipher> {
  const { safeStorage } = await import("electron");
  return {
    isAvailable: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plain) => safeStorage.encryptString(plain),
    decrypt: (payload) => safeStorage.decryptString(payload)
  };
}

export class DesktopSafeStorageCredentialStore implements CredentialStore {
  readonly persistent = true;
  private readonly filePath: string;
  private cache: Record<string, string> | undefined;
  private cacheRevision: string | undefined;
  private writeTail = Promise.resolve();

  constructor(
    root: string,
    private readonly cipherSource: () => Promise<SafeStorageCipher> | SafeStorageCipher = electronSafeStorageCipher
  ) {
    assertTestStatePathIsolated(root);
    this.filePath = path.join(root, CREDENTIALS_FILE);
  }

  async get(account: string): Promise<string | undefined> {
    const all = await this.readAll();
    const value = all[account];
    return value === undefined || value === "" ? undefined : value;
  }

  async set(account: string, value: string): Promise<void> {
    await this.mutate((all) => {
      all[account] = value;
    });
  }

  async delete(account: string): Promise<void> {
    await this.mutate((all) => {
      delete all[account];
    });
  }

  private async mutate(change: (all: Record<string, string>) => void): Promise<void> {
    const run = this.writeTail.then(async () => {
      const all = await this.readAll();
      change(all);
      await this.writeAll(all);
    });
    this.writeTail = run.then(() => undefined, () => undefined);
    await run;
  }

  private async cipher(): Promise<SafeStorageCipher> {
    return await this.cipherSource();
  }

  private async readAll(): Promise<Record<string, string>> {
    const revision = await this.readFileRevision();
    if (this.cache !== undefined && this.cacheRevision === revision) return { ...this.cache };
    let raw: string;
    try {
      raw = await fs.readFile(this.filePath, "utf8");
    } catch (error) {
      if (!isMissingFile(error)) throw error;
      this.cache = {};
      this.cacheRevision = "missing";
      return {};
    }
    const cipher = await this.cipher();
    if (!cipher.isAvailable()) {
      throw new Error("系统加密存储不可用，无法读取模型凭据。");
    }
    const trimmed = raw.trim();
    if (!trimmed) {
      this.cache = {};
      this.cacheRevision = revision;
      return {};
    }
    let parsed: Record<string, string>;
    try {
      const decrypted = cipher.decrypt(Buffer.from(trimmed, "base64"));
      const value = JSON.parse(decrypted) as unknown;
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new Error("凭据文件格式无效。");
      }
      parsed = value as Record<string, string>;
    } catch (error) {
      throw new Error(`模型凭据解密失败：${error instanceof Error ? error.message : String(error)}`);
    }
    this.cache = parsed;
    this.cacheRevision = revision;
    return { ...parsed };
  }

  private async writeAll(all: Record<string, string>): Promise<void> {
    const cipher = await this.cipher();
    if (!cipher.isAvailable()) {
      throw new Error("系统加密存储不可用，无法保存模型凭据。");
    }
    const encrypted = cipher.encrypt(JSON.stringify(all));
    const temporary = `${this.filePath}.${process.pid}.tmp`;
    await fs.mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    await fs.writeFile(temporary, encrypted.toString("base64"), { encoding: "utf8", mode: 0o600 });
    await fs.chmod(temporary, 0o600);
    await moveIntoPlace(temporary, this.filePath);
    this.cache = undefined;
    this.cacheRevision = undefined;
  }

  private async readFileRevision(): Promise<string> {
    try {
      const stat = await fs.stat(this.filePath, { bigint: true });
      return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
    } catch (error) {
      if (!isMissingFile(error)) throw error;
      return "missing";
    }
  }
}

function isMissingFile(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
