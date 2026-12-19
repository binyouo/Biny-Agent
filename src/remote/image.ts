/**
 * 手机看图时读取的原图：与缩略图相同，只读当前会话所属项目附件存储里的图片；
 * 单条加密消息放不下整张图，按偏移分块返回。读取途中文件留在内存里，读完、换图、换会话或断开即释放。
 */
import { AttachmentReadLimitError, readAttachmentBytes } from "../attachments/store.js";
import { remoteImageType, remoteUploadMaxBytes } from "./upload.js";

/** 每块原始字节，与上传分块一致。 */
export const remoteImageChunkBytes = 384 * 1024;
/** 手机中途不再读取时，最多保留这么久。 */
const idleMs = 60_000;

export interface RemoteImageChunk { mimeType: string; size: number; data: string }
export interface RemoteImages {
  read(workspaceRoot: string, path: string, offset: number): Promise<RemoteImageChunk>;
  clear(): void;
}

export function createRemoteImages(): RemoteImages {
  let current: { workspaceRoot: string; path: string; bytes: Buffer; mimeType: string } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clear = (): void => { clearTimeout(timer); current = undefined; };
  return {
    clear,
    async read(workspaceRoot, path, offset) {
      let image = current?.workspaceRoot === workspaceRoot && current.path === path ? current : undefined;
      clear();
      if (!image) {
        let bytes: Buffer | undefined;
        try { bytes = await readAttachmentBytes(workspaceRoot, path, remoteUploadMaxBytes); }
        catch (error) {
          if (error instanceof AttachmentReadLimitError) throw new Error("This attachment is too large to open on the phone.");
          throw error;
        }
        if (!bytes) throw new Error("This attachment no longer exists on the computer.");
        const mimeType = remoteImageType(bytes);
        if (!mimeType) throw new Error("This attachment is not a PNG, JPEG, GIF or WebP image.");
        image = { workspaceRoot, path, bytes, mimeType };
      }
      const size = image.bytes.byteLength;
      if (offset >= size) throw new Error("This position is past the end of the image.");
      const end = Math.min(offset + remoteImageChunkBytes, size);
      if (end < size) {
        current = image;
        timer = setTimeout(clear, idleMs);
        (timer as { unref?(): void }).unref?.();
      }
      return { mimeType: image.mimeType, size, data: image.bytes.subarray(offset, end).toString("base64") };
    }
  };
}
