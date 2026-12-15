import type { FileHandle } from "node:fs/promises";
import path from "node:path";

export const maxSessionFileBytes = 128 * 1024 * 1024;
export const maxSessionEventLineBytes = 16 * 1024 * 1024 - 1;
export const maxSessionEvents = 50_000;

const sessionReadChunkBytes = 64 * 1024;

export const sessionSizeWarningRatio = 0.8;

export function isSessionNearLimit(sizeBytes: number, events: number): boolean {
  return sizeBytes > maxSessionFileBytes * sessionSizeWarningRatio
    || events > maxSessionEvents * sessionSizeWarningRatio;
}

export function assertSessionFileSize(size: number, label: string): void {
  if (!Number.isSafeInteger(size) || size < 0 || size > maxSessionFileBytes) {
    throw new Error(`Session exceeds the maximum size of ${String(maxSessionFileBytes)} bytes: ${path.basename(label)}`);
  }
}

/** 固定读取开始时的文件长度，按 JSONL 的 LF 分行；内存只保留一行与一个读取块。 */
export async function* readSessionEventLines(handle: FileHandle, size: number): AsyncGenerator<string> {
  if (!Number.isSafeInteger(size) || size < 0) throw new Error("Session has an unreadable size.");
  let offset = 0;
  let parts: Buffer[] = [];
  let lineBytes = 0;
  let lineNumber = 1;
  while (offset < size) {
    const buffer = Buffer.allocUnsafe(Math.min(sessionReadChunkBytes, size - offset));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
    if (bytesRead === 0) throw new Error("Session changed while reading history.");
    offset += bytesRead;
    let start = 0;
    while (start < bytesRead) {
      const newline = buffer.indexOf(0x0a, start);
      const end = newline < 0 || newline >= bytesRead ? bytesRead : newline;
      lineBytes += end - start;
      if (lineBytes > maxSessionEventLineBytes) {
        throw new Error(`Session event line ${String(lineNumber)} exceeds the maximum size of ${String(maxSessionEventLineBytes)} bytes.`);
      }
      if (end === bytesRead) {
        parts.push(buffer.subarray(start, end));
        break;
      }
      // 同块内的完整行直接解码，只有跨块行才需要拼接 UTF-8 字节。
      if (!parts.length) yield buffer.toString("utf8", start, end + 1);
      else {
        parts.push(buffer.subarray(start, end));
        yield Buffer.concat(parts, lineBytes).toString("utf8") + "\n";
        parts = [];
      }
      lineBytes = 0;
      lineNumber++;
      start = end + 1;
    }
  }
  if (lineBytes) yield Buffer.concat(parts, lineBytes).toString("utf8");
}

/** 从上一页的起点往回读，按字节找换行，拼完整行后才解码 UTF-8。 */
export async function* readEarlierSessionLines(handle: FileHandle, end: number): AsyncGenerator<{ offset: number; line: string }> {
  let parts: Buffer[] = [];
  let length = 0;
  let terminated = false;
  for (let position = end; position > 0;) {
    const chunk = Buffer.allocUnsafe(Math.min(position, sessionReadChunkBytes));
    position -= chunk.length;
    const { bytesRead } = await handle.read(chunk, 0, chunk.length, position);
    if (bytesRead !== chunk.length) throw new Error("Session changed while reading history.");
    let right = chunk.length;
    while (right > 0) {
      const newline = chunk.lastIndexOf(0x0a, right - 1);
      const part = chunk.subarray(newline + 1, right);
      length += part.length;
      if (length > maxSessionEventLineBytes) throw new Error("Session event exceeds the maximum line size.");
      parts.push(part);
      if (newline === -1) break;
      if (length) yield { offset: position + newline + 1, line: Buffer.concat(parts.reverse(), length).toString("utf8") + (terminated ? "\n" : "") };
      terminated = true;
      parts = [];
      length = 0;
      right = newline;
    }
  }
  if (length) yield { offset: 0, line: Buffer.concat(parts.reverse(), length).toString("utf8") + (terminated ? "\n" : "") };
}
