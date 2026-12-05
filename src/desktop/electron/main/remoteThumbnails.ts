import sharp from "sharp";
import type { RemoteThumbnail } from "../../../remote/thumbnail.js";

export async function renderRemoteThumbnail(bytes: Buffer, maxSide: number): Promise<RemoteThumbnail> {
  const { data, info } = await sharp(bytes).rotate().resize(maxSide, maxSide, { fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" }).jpeg({ quality: 80 }).toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}
