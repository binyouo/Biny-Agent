import { Buffer } from "node:buffer";

/** 高于 Host 的 8 MiB 单帧上限：一帧 Host 结果加上外层信封仍能原样通过。 */
export const bridgeMaxFrameBytes = 16 * 1024 * 1024;
const headerBytes = 4;

export class BridgeFrameError extends Error {
  readonly name = "BridgeFrameError";
}

/** 帧格式：4 字节大端长度 + UTF-8 JSON。长度前缀让正文里的换行和半个字符都不影响分帧。 */
export function encodeBridgeFrame(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), "utf8");
  if (body.byteLength > bridgeMaxFrameBytes) {
    throw new BridgeFrameError(`消息 ${String(body.byteLength)} 字节，超过桥接单帧上限。`);
  }
  const frame = Buffer.allocUnsafe(headerBytes + body.byteLength);
  frame.writeUInt32BE(body.byteLength, 0);
  body.copy(frame, headerBytes);
  return frame;
}

export class BridgeFrameDecoder {
  private chunks: Buffer[] = [];
  private buffered = 0;
  private expected: number | undefined;

  push(chunk: Uint8Array): unknown[] {
    if (chunk.byteLength > 0) {
      this.chunks.push(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength));
      this.buffered += chunk.byteLength;
    }
    const messages: unknown[] = [];
    for (;;) {
      if (this.expected === undefined) {
        if (this.buffered < headerBytes) return messages;
        this.expected = this.take(headerBytes).readUInt32BE(0);
        if (this.expected === 0 || this.expected > bridgeMaxFrameBytes) {
          throw new BridgeFrameError(`收到无效的帧长度：${String(this.expected)}。`);
        }
      }
      if (this.buffered < this.expected) return messages;
      const body = this.take(this.expected);
      this.expected = undefined;
      try {
        messages.push(JSON.parse(body.toString("utf8")));
      } catch (error) {
        throw new BridgeFrameError("帧内容不是有效的 JSON。", { cause: error });
      }
    }
  }

  private take(size: number): Buffer {
    const first = this.chunks[0]!;
    if (first.byteLength >= size) {
      const head = first.subarray(0, size);
      if (first.byteLength === size) this.chunks.shift();
      else this.chunks[0] = first.subarray(size);
      this.buffered -= size;
      return head;
    }
    const joined = Buffer.concat(this.chunks, this.buffered);
    this.chunks = joined.byteLength === size ? [] : [joined.subarray(size)];
    this.buffered -= size;
    return joined.subarray(0, size);
  }
}
