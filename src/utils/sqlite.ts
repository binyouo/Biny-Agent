import type { DatabaseSync } from "node:sqlite";

/**
 * 切换到 WAL 要独占整个库，而 SQLite 在这一步不按 busy_timeout 等待：几个进程同时第一次打开同一个库，就会报 database is locked。
 * 遇到占用时先用一次独占事务等对方结束，再切换。已经是 WAL 的库不需要加锁。等待上限由调用方设置的 busy_timeout 决定。
 */
export function enableWal(database: DatabaseSync): void {
  for (;;) {
    try {
      database.exec("PRAGMA journal_mode = WAL");
      return;
    } catch (error) {
      if (!(error instanceof Error && /database (?:table )?is locked/u.test(error.message))) throw error;
      database.exec("BEGIN EXCLUSIVE; COMMIT");
    }
  }
}
