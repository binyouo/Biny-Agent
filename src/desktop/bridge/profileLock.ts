import { execFileSync } from "node:child_process";
import { closeSync, openSync, readlinkSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";

// 锁跟着数据库连接走，进程以任何方式退出，系统都会放开。
let held: DatabaseSync | undefined;

/** 日常数据同时只能有一个桌面端读写。被占用时返回 false。 */
export function claimProfile(root: string): boolean {
  if (electronEditionRunning(root)) return false;
  const database = new DatabaseSync(path.join(root, "profile-lock.sqlite"), { timeout: 0 });
  try {
    database.exec("BEGIN IMMEDIATE");
  } catch (error) {
    database.close();
    if ((error as { errcode?: number }).errcode === 5) return false;
    throw error;
  }
  held = database;
  return true;
}

export function releaseProfile(): void {
  held?.close();
  held = undefined;
}

/** Electron 版不认识上面的锁，按 Chromium 自己留下的标记判断。仓库不再包含 Electron 版后可以删除。 */
function electronEditionRunning(root: string): boolean {
  if (process.platform === "win32") {
    // Chromium 运行期间独占打开这个文件。
    try { closeSync(openSync(path.join(root, "lockfile"), "r")); return false; }
    catch (error) { return (error as NodeJS.ErrnoException).code !== "ENOENT"; }
  }
  try {
    const pid = /-(\d+)$/u.exec(readlinkSync(path.join(root, "SingletonLock")))?.[1];
    // 异常退出会留下旧标记，进程号可能已经给了别的程序。
    return pid !== undefined && /Biny|Electron/u.test(execFileSync("/bin/ps", ["-p", pid, "-o", "comm="], { encoding: "utf8" }));
  } catch { return false; }
}
