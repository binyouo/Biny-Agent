/**
 * 手机历史附件缩略图的渲染钩子，由桌面主进程注入远程访问。与桌面聊天里的附件缩略图一样用 sharp：
 * 能解码协议接受的 PNG、JPEG、GIF、WebP，按 EXIF 方向摆正；动图取第一帧，透明部分铺白底后编码为 JPEG。
 */
import sharp from "sharp";
import type { RemoteThumbnail } from "../../../remote/thumbnail.js";

export async function renderRemoteThumbnail(bytes: Buffer, maxSide: number): Promise<RemoteThumbnail> {
  const { data, info } = await sharp(bytes).rotate().resize(maxSide, maxSide, { fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" }).jpeg({ quality: 80 }).toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}
