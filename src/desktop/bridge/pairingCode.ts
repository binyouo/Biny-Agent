import type { RemoteAccessStatus } from "../../remote/access.js";

export async function pairingCode(status: () => Pick<RemoteAccessStatus, "state" | "pairingUrl">, expected: unknown): Promise<string> {
  const current = status();
  if (current.state !== "connected" || !current.pairingUrl || current.pairingUrl !== expected) throw new Error("配对链接已变更，请刷新连接状态。");
  const { default: QRCode } = await import("qrcode");
  const image = await QRCode.toBuffer(current.pairingUrl, { type: "png", errorCorrectionLevel: "M", margin: 4, width: 560 });
  const next = status();
  if (next.state !== "connected" || next.pairingUrl !== expected) throw new Error("配对链接已失效。");
  return image.toString("base64");
}
