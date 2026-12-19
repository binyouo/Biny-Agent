/**
 * 读取 macOS 的通知库。库由系统维护、没有公开接口，格式按实际记录核对；读取需要「完全磁盘访问权限」。
 * 每次把库复制到私有临时目录再读，读完立即删除，不在原库上加锁或写入。
 */
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseBinaryPlist } from "../../../utils/binaryPlist.js";

export interface MacNotification {
  recordId: number;
  /** 小写的 bundle id。 */
  bundleId: string;
  title: string;
  subtitle: string;
  body: string;
}

export interface MacNotificationBatch {
  cursor: number;
  /** 库里出现过的应用，次数多的在前。 */
  bundleIds: string[];
  notifications: MacNotification[];
}

const batchLimit = 300;

/** 较新的 macOS 把库放在 usernoted 的组容器里，早先的放在每个用户的 Darwin 目录里。 */
export function macNotificationStores(): string[] {
  return [
    path.join(os.homedir(), "Library/Group Containers/group.com.apple.usernoted/db2/db"),
    path.join(os.tmpdir(), "../0/com.apple.notificationcenter/db2/db")
  ];
}

/** 库和预写日志的大小、修改时间；没变就不用再读。文件不存在时为空，没有权限时抛出原错误。 */
export async function macNotificationStamp(store: string): Promise<string | undefined> {
  const parts: string[] = [];
  for (const file of [store, `${store}-wal`]) {
    try {
      const stat = await fs.stat(file);
      parts.push(`${stat.size}:${stat.mtimeMs}`);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      if (file === store) return undefined;
    }
  }
  return parts.join("|");
}

/** cursor 为空时只记下当前位置，不补读历史通知。 */
export async function readMacNotifications(store: string, cursor: number | undefined): Promise<MacNotificationBatch> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "biny-notifications-"));
  try {
    const copy = path.join(directory, "notifications.db");
    await fs.copyFile(store, copy);
    await fs.copyFile(`${store}-wal`, `${copy}-wal`).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    });
    const database = new DatabaseSync(copy);
    try {
      const latest = Number(database.prepare("SELECT MAX(rec_id) AS latest FROM record").get()?.latest ?? 0);
      const bundleIds = database.prepare("SELECT a.identifier AS id FROM record r JOIN app a ON a.app_id = r.app_id GROUP BY a.app_id ORDER BY COUNT(*) DESC LIMIT 60").all()
        .map(row => String(row.id).toLowerCase());
      // 系统重建通知库后编号会变小，从新的末尾重新开始。
      if (cursor === undefined || latest < cursor) return { cursor: latest, bundleIds, notifications: [] };
      const rows = database.prepare("SELECT r.rec_id AS id, a.identifier AS app, r.data AS data FROM record r JOIN app a ON a.app_id = r.app_id WHERE r.rec_id > ? ORDER BY r.rec_id LIMIT ?").all(cursor, batchLimit);
      return {
        cursor: rows.length ? Number(rows.at(-1)!.id) : cursor, bundleIds,
        notifications: rows.flatMap(row => parseRecord(Number(row.id), String(row.app).toLowerCase(), row.data) ?? [])
      };
    } finally {
      database.close();
    }
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

/** 单条记录看不懂只跳过它；没有标题也没有正文的不算通知。 */
function parseRecord(recordId: number, bundleId: string, data: unknown): MacNotification | undefined {
  if (!(data instanceof Uint8Array)) return undefined;
  let request: Record<string, unknown>;
  try {
    const value = parseBinaryPlist(data) as { req?: Record<string, unknown> } | null;
    if (!value?.req || typeof value.req !== "object") return undefined;
    request = value.req;
  } catch {
    return undefined;
  }
  const text = (key: string): string => typeof request[key] === "string" ? request[key].trim() : "";
  const notification = { recordId, bundleId, title: text("titl"), subtitle: text("subt"), body: text("body") };
  return notification.title || notification.body ? notification : undefined;
}
