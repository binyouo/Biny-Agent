import { AttachmentReadLimitError, readAttachmentBytes } from "../attachments/store.js";
import { remoteImageType, remoteUploadMaxBytes } from "./upload.js";

export const remoteThumbnailSide = 512;
export const remoteThumbnailMaxBytes = 512 * 1024;

export interface RemoteThumbnail { data: Buffer; width: number; height: number }
export type RemoteThumbnailRenderer = (bytes: Buffer, maxSide: number) => Promise<RemoteThumbnail>;

export async function readRemoteThumbnail(workspaceRoot: string, path: string, render: RemoteThumbnailRenderer): Promise<{ mimeType: "image/jpeg"; data: string; width: number; height: number }> {
  let bytes: Buffer | undefined;
  try { bytes = await readAttachmentBytes(workspaceRoot, path, remoteUploadMaxBytes); }
  catch (error) {
    if (error instanceof AttachmentReadLimitError) throw new Error("This attachment is too large to preview.");
    throw error;
  }
  if (!bytes) throw new Error("This attachment no longer exists on the computer.");
  if (!remoteImageType(bytes)) throw new Error("This attachment is not a PNG, JPEG, GIF or WebP image.");
  const thumbnail = await render(bytes, remoteThumbnailSide);
  if (thumbnail.data.byteLength === 0 || thumbnail.data.byteLength > remoteThumbnailMaxBytes) throw new Error("Unable to create a thumbnail for this image.");
  return { mimeType: "image/jpeg", data: thumbnail.data.toString("base64"), width: thumbnail.width, height: thumbnail.height };
}
