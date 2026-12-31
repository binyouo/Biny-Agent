import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { closeSync, existsSync, readFileSync } from "node:fs";
import type { Writable } from "node:stream";
import path from "node:path";

/** 用数据密钥加密的凭据文件，由界面程序从 Electron 版的 credentials.enc 转存而来。 */
export const SEALED_CREDENTIALS_FILE = "credentials.sealed";
export const LEGACY_CREDENTIALS_FILE = "credentials.enc";

const magic = Buffer.from("BNY1");
const keySize = 32, nonceSize = 12, tagSize = 16;

/** 桌面端管理的凭据只有持有数据密钥的进程能读，命令行版要请桌面应用代为启动后台。 */
export function hasDesktopCredentials(configDir: string): boolean {
  return [SEALED_CREDENTIALS_FILE, LEGACY_CREDENTIALS_FILE].some((name) => existsSync(path.join(configDir, name)));
}

let current: Buffer | undefined;

/**
 * 取走界面程序交来的数据密钥。macOS 经由只读一次的管道，不进环境变量，别的进程看不到；
 * Windows 不能传递额外的 fd，只能放在环境变量里，读取后立即清掉，后面启动的子进程不会继承。
 */
export function takeDataKey(env: NodeJS.ProcessEnv = process.env): void {
  const { BINY_KEY_FD: raw, BINY_KEY: text } = env;
  delete env.BINY_KEY_FD;
  delete env.BINY_KEY;
  let key: Buffer | undefined;
  if (raw) {
    const fd = Number.parseInt(raw, 10);
    if (!Number.isInteger(fd) || fd < 3) throw new Error("无效的 BINY_KEY_FD。");
    try { key = readFileSync(fd); } finally { closeSync(fd); }
  } else if (text) key = Buffer.from(text, "base64");
  if (!key) return;
  if (key.length !== keySize) throw new Error("数据密钥长度不对，请重新打开 Biny。");
  current = key;
}

export function hasDataKey(): boolean { return current !== undefined; }

/** 启动子进程时附带数据密钥。返回要合并进启动参数的 fd 和环境变量，以及启动后写入密钥的函数。 */
export function dataKeyHandoff(fd: number, platform: NodeJS.Platform = process.platform): { env: NodeJS.ProcessEnv; pipe: boolean; send(pipe: Writable | null | undefined): void } {
  const key = current;
  if (!key) return { env: {}, pipe: false, send: () => {} };
  if (platform === "win32") return { env: { BINY_KEY: key.toString("base64") }, pipe: false, send: () => {} };
  return { env: { BINY_KEY_FD: String(fd) }, pipe: true, send: (pipe) => { pipe?.on("error", () => {}); pipe?.end(key); } };
}

export interface DataCipher {
  isAvailable(): boolean;
  encrypt(plain: string): Buffer;
  decrypt(payload: Buffer): string;
}

/** 与 native/mygo-desktop/internal/vault 的格式一致：标记、随机数、密文、校验。 */
export function dataKeyCipher(key: () => Buffer | undefined = () => current): DataCipher {
  const required = (): Buffer => {
    const value = key();
    if (!value) throw new Error("没有数据密钥，请从 Biny 启动。");
    return value;
  };
  return {
    isAvailable: () => key() !== undefined,
    encrypt: (plain) => {
      const nonce = randomBytes(nonceSize);
      const cipher = createCipheriv("aes-256-gcm", required(), nonce).setAAD(magic);
      return Buffer.concat([magic, nonce, cipher.update(plain, "utf8"), cipher.final(), cipher.getAuthTag()]);
    },
    decrypt: (payload) => {
      if (payload.length < magic.length + nonceSize + tagSize || !payload.subarray(0, magic.length).equals(magic)) throw new Error("不是 Biny 的加密文件。");
      const nonce = payload.subarray(magic.length, magic.length + nonceSize);
      const decipher = createDecipheriv("aes-256-gcm", required(), nonce).setAAD(magic);
      decipher.setAuthTag(payload.subarray(-tagSize));
      return Buffer.concat([decipher.update(payload.subarray(magic.length + nonceSize, -tagSize)), decipher.final()]).toString("utf8");
    }
  };
}
