/**
 * 手机历史附件缩略图的渲染钩子，由桌面主进程注入远程访问。与桌面聊天里的附件缩略图一样用 sharp：
 * 能解码协议接受的 PNG、JPEG、GIF、WebP，按 EXIF 方向摆正；动图取第一帧，透明部分铺白底后编码为 JPEG。
 */
import { createHash } from "node:crypto";
import type { RemoteThumbnail } from "../../../remote/thumbnail.js";

let sharpModule: Promise<typeof import("sharp")> | undefined;
const thumbnailCache = new Map<string, RemoteThumbnail>();
const thumbnailCacheLimit = 64;

export async function renderRemoteThumbnail(bytes: Buffer, maxSide: number): Promise<RemoteThumbnail> {
  const key = `${maxSide}:${bytes.byteLength}:${createHash("sha256").update(bytes).digest("hex")}`;
  const cached = thumbnailCache.get(key);
  if (cached) {
    thumbnailCache.delete(key);
    thumbnailCache.set(key, cached);
    return { data: cached.data, width: cached.width, height: cached.height };
  }
  sharpModule ??= import("sharp");
  const { default: sharp } = await sharpModule;
  const { data, info } = await sharp(bytes).rotate().resize(maxSide, maxSide, { fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" }).jpeg({ quality: 80 }).toBuffer({ resolveWithObject: true });
  const result: RemoteThumbnail = { data, width: info.width, height: info.height };
  thumbnailCache.set(key, result);
  while (thumbnailCache.size > thumbnailCacheLimit) {
    const oldest = thumbnailCache.keys().next().value;
    if (oldest === undefined) break;
    thumbnailCache.delete(oldest);
  }
  return result;
}
