/**
 * 全局用量派生缓存。
 *
 * 全局用量扫描要遍历上万个 session 文件、读取数 GB JSONL，而只有极少数行带用量字段。
 * 这里按“文件 + 指纹”保存每个文件已经算出的用量贡献，未改动的文件不再重读；指纹变化即失效，
 * 损坏或读不出的记录一律回退到原始 JSONL 重新扫描。
 *
 * 只是派生缓存：JSONL 仍然是唯一事实来源，删掉这个库不影响正确性，只影响下一次扫描的速度。
 */
import { lstatSync, promises as fs } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { globalAgentDir } from "../config/paths.js";
import type { SessionFileFingerprint } from "./parseCache.js";
import type { UsageContribution } from "./usageScan.js";

export interface UsageProjection {
  get(file: string, fingerprint: string): UsageContribution[] | undefined;
  put(file: string, fingerprint: string, contributions: readonly UsageContribution[]): void;
  close(): void;
}

const projectionFileName = ".usage-v2.sqlite";

function isContribution(value: unknown): value is UsageContribution {
  if (!value || typeof value !== "object" || !("usage" in value) || !Array.isArray(value.usage)) return false;
  if ("eventId" in value && typeof value.eventId !== "string") return false;
  return value.usage.every(item => item !== null && typeof item === "object" && !Array.isArray(item)
    && (item.time === undefined || typeof item.time === "string"));
}

/** 与 `summaryProjection` 相同的加固：路径必须就是真实路径，文件必须是单链接普通文件。 */
export async function openGlobalUsageProjection(create = true): Promise<UsageProjection | undefined> {
  const root = globalAgentDir();
  const file = path.join(root, projectionFileName);
  let database: DatabaseSync | undefined;
  try {
    if (await fs.realpath(root) !== root) return undefined;
    if (create) {
      try {
        const handle = await fs.open(file, "wx", 0o600);
        await handle.close();
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
      }
    }
    const stats = await fs.lstat(file);
    if (!stats.isFile() || stats.nlink !== 1 || await fs.realpath(file) !== file) return undefined;
    const db = database = new DatabaseSync(file, { timeout: 0 });
    db.exec("PRAGMA secure_delete = ON; CREATE TABLE IF NOT EXISTS usage (file TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, contributions TEXT NOT NULL) WITHOUT ROWID");
    // 全局汇总会消费所有文件。一次顺序取出派生记录，逐项消费，避免逐文件开启读事务。
    const remaining = new Map<string, { fingerprint: string; contributions: string }>();
    for (const row of db.prepare("SELECT file, fingerprint, contributions FROM usage").iterate()) {
      remaining.set(String(row.file), { fingerprint: String(row.fingerprint), contributions: String(row.contributions) });
    }
    const pending = new Map<string, { fingerprint: string; contributions: string }>();
    return {
      get(filePath, fingerprint) {
        const row = remaining.get(filePath);
        if (!row || row.fingerprint !== fingerprint) return undefined;
        try {
          const contributions = JSON.parse(row.contributions) as unknown;
          if (!Array.isArray(contributions) || !contributions.every(isContribution)) return undefined;
          remaining.delete(filePath);
          return contributions;
        } catch {
          // 损坏的派生记录从原始 JSONL 重新扫描。
          return undefined;
        }
      },
      put(filePath, fingerprint, contributions) {
        remaining.delete(filePath);
        pending.set(filePath, { fingerprint, contributions: JSON.stringify(contributions) });
      },
      close() {
        try {
          if (!pending.size && !remaining.size) return;
          db.exec("BEGIN IMMEDIATE");
          const write = db.prepare("INSERT OR REPLACE INTO usage (file, fingerprint, contributions) VALUES (?, ?, ?)");
          for (const [filePath, state] of pending) {
            // 扫描到发布之间文件可能又被追加；指纹不一致就不发布，下一次重新扫。
            const current = lstatSync(filePath, { throwIfNoEntry: false });
            if (current?.isFile() && current.nlink === 1 && usageFingerprintKey(current) === state.fingerprint) {
              write.run(filePath, state.fingerprint, state.contributions);
            }
          }
          // 未消费的记录对应已删除、损坏或不可读的文件，不能删除并发扫描刚发布的新版本。
          const remove = db.prepare("DELETE FROM usage WHERE file = ? AND fingerprint = ?");
          for (const [filePath, row] of remaining) remove.run(filePath, row.fingerprint);
          db.exec("COMMIT");
        } catch {
          // 发布失败不影响本次由原始 JSONL 得到的结果。
        } finally {
          db.close();
        }
      }
    };
  } catch (error) {
    database?.close();
    if (!create && !(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    return undefined;
  }
}

/** 指纹键只用来判断“还是不是同一份内容”，不参与任何安全校验。 */
export function usageFingerprintKey({ dev, ino, size, mtimeMs, ctimeMs }: SessionFileFingerprint): string {
  return `${String(dev)}:${String(ino)}:${String(size)}:${String(mtimeMs)}:${String(ctimeMs)}`;
}
