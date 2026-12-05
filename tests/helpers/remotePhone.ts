import { initiateRemoteHandshake, type RemoteCipher, type RemoteFrame } from "../../src/remote/crypto.js";

export async function phoneHandshake(code: string, send: (text: string) => void, receive: () => Promise<string>): Promise<RemoteCipher> {
  const handshake = await initiateRemoteHandshake(code);
  send(handshake.hi);
  const ready = await handshake.finish(await receive());
  send(ready.ok);
  return ready.cipher;
}

export async function sealForRelay(cipher: RemoteCipher, value: RemoteFrame): Promise<string> {
  return Buffer.from(await cipher.seal(cipher.encode(value))).toString("base64");
}

export async function openFromRelay(cipher: RemoteCipher, b: string): Promise<RemoteFrame> {
  return await cipher.open(Buffer.from(b, "base64"));
}
