import { constants } from "node:fs";
import { lstat, open, rename } from "node:fs/promises";
import path from "node:path";
import type { GoBackendModule } from "./backend.js";
import type { GoBackendFailureReason } from "./protocol.js";

const maxLogBytes = 256 * 1024;

export interface GoBackendFallback {
  module: GoBackendModule;
  reason: GoBackendFailureReason;
  /** 最近一次完成握手的服务端版本，还没有握手成功过时没有。 */
  serverVersion?: string;
}

/**
 * 回退不影响结果，用户看不到，因此计数并留下记录。只写模块名、原因、次数、服务端版本和时间，
 * 不写错误文字：其中可能有路径或参数。
 * 每种情况在次数为 1、2、4、8…… 时写一行，持续回退时文件不会一直增长；关闭时补写最后的次数。
 */
export class GoBackendFallbackLog {
  private readonly entries = new Map<string, { fallback: GoBackendFallback; count: number; written: number }>();
  private writing: Promise<void> = Promise.resolve();

  /** directory 必须已经存在。 */
  constructor(private readonly directory: string, private readonly maxBytes = maxLogBytes) {}

  record(fallback: GoBackendFallback): void {
    const { module, reason, serverVersion } = fallback;
    const key = JSON.stringify([module, reason, serverVersion]);
    const entry = this.entries.get(key) ?? { fallback: { module, reason, serverVersion }, count: 0, written: 0 };
    this.entries.set(key, entry);
    entry.count += 1;
    if (Number.isInteger(Math.log2(entry.count))) this.write(entry);
  }

  /** 等待全部记录写完。记录写不进去不影响工具的结果，所以不抛错。 */
  async close(): Promise<void> {
    for (const entry of this.entries.values()) if (entry.written < entry.count) this.write(entry);
    await this.writing;
  }

  private write(entry: { fallback: GoBackendFallback; count: number; written: number }): void {
    const { module, reason, serverVersion } = entry.fallback;
    entry.written = entry.count;
    const line = `${JSON.stringify({ t: new Date().toISOString(), module, reason, count: entry.count, serverVersion })}\n`;
    this.writing = this.writing.then(async () => await this.append(line)).catch(() => undefined);
  }

  private async append(line: string): Promise<void> {
    const file = path.join(this.directory, "go-backend.jsonl");
    const existing = await lstat(file).catch(() => undefined);
    if (existing && (!existing.isFile() || existing.nlink !== 1)) return;
    if (existing && existing.size + Buffer.byteLength(line) > this.maxBytes) await rename(file, `${file}.1`);
    const handle = await open(file, constants.O_APPEND | constants.O_CREAT | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0), 0o600);
    try {
      await handle.writeFile(line, "utf8");
    } finally {
      await handle.close();
    }
  }
}
