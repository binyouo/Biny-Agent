/**
 * 历史消息里附件图片的缩略图：只读当前会话所属项目附件存储里的文件，按文件头确认是图片后，
 * 交给主机注入的渲染钩子缩成长边约 512px 的 JPEG，整体收进单条加密消息的上限。
 */
import { AttachmentReadLimitError, readAttachmentBytes } from "../attachments/store.js";
import { remoteImageType, remoteUploadMaxBytes } from "./upload.js";

/** 缩略图长边像素。 */
export const remoteThumbnailSide = 512;
/** 缩略图 JPEG 字节上限；base64 后约 683 KiB，加上响应封装仍低于 1 MiB。 */
export const remoteThumbnailMaxBytes = 512 * 1024;

export interface RemoteThumbnail { data: Buffer; width: number; height: number }
/** 把图片字节缩放到长边不超过 maxSide 并编码为 JPEG；无法解码时抛错。 */
export type RemoteThumbnailRenderer = (bytes: Buffer, maxSide: number) => Promise<RemoteThumbnail>;

export async function readRemoteThumbnail(workspaceRoot: string, path: string, render: RemoteThumbnailRenderer): Promise<{ mimeType: "image/jpeg"; data: string; width: number; height: number }> {
  let bytes: Buffer | undefined;
  // 路径解析、软链接与越界检查都由附件存储完成；大小上限与手机上传一致。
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
