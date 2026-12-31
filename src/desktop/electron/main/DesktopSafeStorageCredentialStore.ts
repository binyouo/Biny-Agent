import { spawnSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, mkdtempSync, promises as fs, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { App } from "electron";
import type { CredentialStore } from "../../../config/credentials.js";
import { assertTestStatePathIsolated } from "../../../config/paths.js";
import { dataKeyCipher, hasDataKey, LEGACY_CREDENTIALS_FILE, SEALED_CREDENTIALS_FILE } from "../../../config/sealedFile.js";
import { moveIntoPlace } from "../../../utils/fs.js";

const encryptionKeySwitch = "--biny-encryption-key";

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

/**
 * Windows 的加密密钥放在 userData 的 Local State 里，由 Chromium 首次启动时生成，十秒后或正常退出时才写入文件。
 * 主进程、Runtime Host 和记忆进程接连启动，会各自生成一份，互相解不开对方保存的凭据，重启后也可能再也解不开。
 * Chromium 要等入口模块执行完才读取这个文件。所以在入口最前面同步调用：文件不存在时，先启动一个使用临时目录的进程生成密钥，再放到正式位置。
 * 返回 true 表示当前就是那个临时进程，入口不用再做别的。
 */
export function prepareEncryptionKey(
  app: Pick<App, "getAppPath" | "getPath" | "quit" | "setPath" | "whenReady">,
  platform: NodeJS.Platform = process.platform
): boolean {
  const index = process.argv.indexOf(encryptionKeySwitch);
  if (index >= 0) {
    app.setPath("userData", process.argv[index + 1]!);
    // Windows 上就绪早于消息循环，这时用 exit 会直接结束进程，来不及写文件。
    void app.whenReady().then(() => { app.quit(); });
    return true;
  }
  const userData = app.getPath("userData");
  const target = path.join(userData, "Local State");
  if (platform !== "win32" || existsSync(target)) return false;
  mkdirSync(userData, { recursive: true });
  const temporary = mkdtempSync(path.join(userData, "key-"));
  try {
    spawnSync(process.execPath, [app.getAppPath(), encryptionKeySwitch, temporary], { stdio: "ignore", timeout: 30_000, windowsHide: true });
    linkSync(path.join(temporary, "Local State"), target);
  } catch (error) {
    // 另一个进程可能已经先放好了，用它那份。
    if (!existsSync(target)) console.error("没能预先生成加密密钥，这次保存的凭据重启后可能无法读取。", error);
  } finally {
    try { rmSync(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch {}
  }
  return false;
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
    private readonly cipherSource: () => Promise<SafeStorageCipher> | SafeStorageCipher = electronSafeStorageCipher,
    fileName = LEGACY_CREDENTIALS_FILE
  ) {
    assertTestStatePathIsolated(root);
    this.filePath = path.join(root, fileName);
  }

  /** 由 Biny 主程序交来数据密钥的进程读写新文件，Electron 版继续用自己的。 */
  static open(root: string): DesktopSafeStorageCredentialStore {
    return hasDataKey() ? new DesktopSafeStorageCredentialStore(root, () => dataKeyCipher(), SEALED_CREDENTIALS_FILE) : new DesktopSafeStorageCredentialStore(root);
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
      throw new Error(`模型凭据解密失败。如果重启后仍然这样，说明加密密钥已经更换，请移走 ${this.filePath} 再重新填写 API Key。原因：${error instanceof Error ? error.message : String(error)}`);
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
