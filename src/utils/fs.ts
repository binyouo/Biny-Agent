/** 跨模块复用的小型 fs 辅助函数，不携带 agent 业务语义。 */
import { randomUUID } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export async function pathExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

export function isAlreadyExists(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST";
}

export function isSymbolicLinkError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error.code === "ELOOP" || error.code === "EMLINK");
}

/** 平台不支持 O_NOFOLLOW 时返回 0，调用方仍需自行检查符号链接。 */
export function noFollowFlag(): number {
  return typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
}

/**
 * 把写好的临时文件或目录换到目标位置。Windows 上只要有程序正打开着其中一个（另一个 Biny 进程、编辑器、杀毒软件），
 * 改名就立即失败，通常几毫秒后就能成功，因此短暂重试。其他系统不受影响，错误直接抛出。
 */
export async function moveIntoPlace(source: string, target: string): Promise<void> {
  for (const deadline = Date.now() + 2_000; ; await delay(10)) {
    try {
      await fs.rename(source, target);
      return;
    } catch (error) {
      if (process.platform !== "win32" || !["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "") || Date.now() >= deadline) throw error;
    }
  }
}

/** 先写临时文件再换上去，只有当前用户能读写；读的人要么看到旧的，要么看到新的。 */
export async function writeJsonFile(target: string, value: unknown): Promise<void> {
  const directory = path.dirname(target);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = path.join(directory, `.${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600, flag: "wx" });
    await moveIntoPlace(temporary, target);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

/** 让改名、新建等目录变化落盘。Windows 不允许对目录这样做，会直接报错。 */
export async function syncDirectory(directory: string): Promise<void> {
  if (process.platform === "win32") return;
  const handle = await fs.open(directory, "r");
  try { await handle.sync(); } finally { await handle.close(); }
}
