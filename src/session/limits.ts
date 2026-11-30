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

export async function readBoundedSessionHandle(handle: FileHandle, label: string): Promise<Buffer> {
  const initialStat = await handle.stat();
  assertSessionFileSize(initialStat.size, label);
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  while (totalBytes <= maxSessionFileBytes) {
    const remaining = maxSessionFileBytes + 1 - totalBytes;
    const buffer = Buffer.allocUnsafe(Math.min(sessionReadChunkBytes, remaining));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, totalBytes);
    if (bytesRead === 0) break;
    chunks.push(buffer.subarray(0, bytesRead));
    totalBytes += bytesRead;
  }
  assertSessionFileSize(totalBytes, label);
  const finalStat = await handle.stat();
  assertSessionFileSize(finalStat.size, label);
  return Buffer.concat(chunks, totalBytes);
}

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
      const part = buffer.subarray(start, end);
      lineBytes += part.length;
      if (lineBytes > maxSessionEventLineBytes) {
        throw new Error(`Session event line ${String(lineNumber)} exceeds the maximum size of ${String(maxSessionEventLineBytes)} bytes.`);
      }
      parts.push(part);
      if (end === bytesRead) break;
      yield Buffer.concat(parts, lineBytes).toString("utf8") + "\n";
      parts = [];
      lineBytes = 0;
      lineNumber++;
      start = end + 1;
    }
  }
  if (lineBytes) yield Buffer.concat(parts, lineBytes).toString("utf8");
}
