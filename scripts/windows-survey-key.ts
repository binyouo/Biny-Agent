// 临时：用真实的 Electron 走一遍产品里预先生成密钥的函数，整理完问题后删除。用法：windows-survey-key.ts <electron> <入口> <userData>
import { prepareEncryptionKey } from "../src/desktop/electron/main/DesktopSafeStorageCredentialStore.js";

const [electron, entry, userData] = process.argv.slice(2);
Object.defineProperty(process, "execPath", { value: electron });
prepareEncryptionKey({ getAppPath: () => entry!, getPath: () => userData! } as unknown as Parameters<typeof prepareEncryptionKey>[0]);
