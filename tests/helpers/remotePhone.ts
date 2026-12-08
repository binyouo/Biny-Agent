import { initiateRemoteHandshake, type RemoteCipher, type RemoteFrame } from "../../src/remote/crypto.js";

/** 手机侧握手：经任意文本通道发 hi，收主机的 hi，回 ok。 */
export async function phoneHandshake(code: string, send: (text: string) => void, receive: () => Promise<string>): Promise<RemoteCipher> {
  const handshake = await initiateRemoteHandshake(code);
  send(handshake.hi);
  const ready = await handshake.finish(await receive());
  send(ready.ok);
  return ready.cipher;
}

/** 中继在主机连接上以 base64 的 b 转发二进制加密包。 */
export async function sealForRelay(cipher: RemoteCipher, value: RemoteFrame): Promise<string> {
  return Buffer.from(await cipher.seal(cipher.encode(value))).toString("base64");
}

export async function openFromRelay(cipher: RemoteCipher, b: string): Promise<RemoteFrame> {
  return await cipher.open(Buffer.from(b, "base64"));
}
