import { respondRemoteHandshake, retiredRemoteReply, type RemoteCipher, type RemoteFrame } from "./crypto.js";
import { remoteRequestSchema, type RemotePeerApi } from "./api.js";
import { redactSecrets } from "../utils/secrets.js";

export interface RemoteChannelTransport {
  sendText(text: string): void;
  sendPacket(packet: Uint8Array): void;
  close(): void;
}

export interface RemoteChannelOptions {
  code: string;
  createPeer?(emit: (value: unknown) => void, close: () => void): RemotePeerApi;
  onAuthenticated?(): void;
  onReleased?(authenticated: boolean): void;
}

export interface RemoteChannel {
  receive(frame: { text: string } | { packet: Uint8Array }): Promise<void>;
  release(): Promise<void>;
}

const handshakeTimeoutMs = 10_000;
const maxQueuedFrames = 16;
const maxOutputBytes = 2 * 1024 * 1024;

export function openRemoteChannel(options: RemoteChannelOptions, transport: RemoteChannelTransport): RemoteChannel {
  let confirm: ((ok: string) => Promise<RemoteCipher>) | undefined;
  let cipher: RemoteCipher | undefined;
  let api: RemotePeerApi | undefined;
  let input = Promise.resolve();
  let handling = Promise.resolve();
  let output = Promise.resolve();
  let queued = 0;
  let outputBytes = 0;
  let released: Promise<void> | undefined;
  const timer = setTimeout(() => close(), handshakeTimeoutMs);
  (timer as { unref?(): void }).unref?.();

  const release = (): Promise<void> => {
    if (released) return released;
    clearTimeout(timer);
    const current = api;
    api = undefined;
    released = Promise.resolve(current?.close()).then(() => undefined, () => undefined).finally(() => options.onReleased?.(current !== undefined));
    return released;
  };
  const close = (): void => {
    if (released) return;
    void release();
    transport.close();
  };
  const encryptedSend = (value: unknown): void => {
    if (released || !cipher) return;
    let plain: Uint8Array<ArrayBuffer>;
    try { plain = cipher.encode(value as RemoteFrame); }
    catch { close(); return; }
    const bytes = plain.length;
    outputBytes += bytes;
    if (outputBytes > maxOutputBytes) { close(); return; }
    const sealing = cipher;
    output = output.then(async () => {
      if (released) return;
      const packet = await sealing.seal(plain);
      if (!released) transport.sendPacket(packet);
    }).catch(() => close()).finally(() => { outputBytes -= bytes; });
  };

  const accept = async (frame: { text: string } | { packet: Uint8Array }): Promise<{ handled?: Promise<void> }> => {
    if (released) return {};
    if (!cipher) {
      if (!("text" in frame)) throw new Error("Handshake expected.");
      if (!options.createPeer) {
        const reply = await retiredRemoteReply(options.code, frame.text);
        if (released) return {};
        transport.sendText(reply);
        close();
        return {};
      }
      if (!confirm) {
        const accepted = await respondRemoteHandshake(options.code, frame.text);
        if (released) return {};
        confirm = accepted.finish;
        transport.sendText(accepted.reply);
        return {};
      }
      const ready = await confirm(frame.text);
      if (released) return {};
      cipher = ready;
      clearTimeout(timer);
      api = options.createPeer(encryptedSend, close);
      options.onAuthenticated?.();
      return {};
    }
    if (!("packet" in frame)) throw new Error("Encrypted frame expected.");
    const parsed = remoteRequestSchema.safeParse(await cipher.open(frame.packet));
    if (released) return {};
    if (!parsed.success) throw new Error("Invalid remote request.");
    const request = parsed.data;
    const peer = api!;
    const respond = async (): Promise<void> => {
      if (released) return;
      try {
        const result = await peer.handle(request);
        encryptedSend({ t: "response", id: request.id, result });
      } catch (error) {
        encryptedSend({ t: "response", id: request.id, error: redactSecrets(error instanceof Error ? error.message : "Remote request failed.") });
      }
    };
    if (request.method === "projects") return { handled: respond().catch(close) };
    handling = handling.then(respond).catch(close);
    return { handled: handling };
  };

  return {
    receive(frame) {
      if (released) return Promise.resolve();
      if (++queued > maxQueuedFrames) { queued--; close(); return Promise.resolve(); }
      let handled: Promise<void> | undefined;
      const work = input.then(async () => { handled = (await accept(frame)).handled; }).catch(() => close());
      input = work;
      return work.then(() => handled).finally(() => { queued--; });
    },
    release
  };
}
