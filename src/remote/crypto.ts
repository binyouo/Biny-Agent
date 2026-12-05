const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const label = "biny-relay-e2e/v1";
const replacedLabel = "biny-pairing-replaced";
const replacedMessage = "pairing-replaced";
export const remoteMaxMessageBytes = 1024 * 1024;
const ivBytes = 12;
const sealOverhead = ivBytes + 16;
export const remoteMaxPacketBytes = remoteMaxMessageBytes + sealOverhead;
const binaryFrameMagic = 0;

export function encodeBase64(bytes: Uint8Array): string {
  let value = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) value += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  return btoa(value).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/u.test(value)) throw new Error("Invalid remote encoding.");
  return Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), character => character.charCodeAt(0));
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.length; }
  return out;
}

function equal(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index++) difference |= left[index]! ^ right[index]!;
  return difference === 0;
}

function codeKey(code: string): Uint8Array<ArrayBuffer> {
  const bytes = decodeBase64(code);
  if (bytes.length !== 32 || encodeBase64(bytes) !== code) throw new Error("Invalid connect code.");
  return encoder.encode(code);
}

export function isConnectCode(code: string): boolean {
  try { codeKey(code); return true; }
  catch { return false; }
}

export function generateConnectCode(): string {
  return encodeBase64(crypto.getRandomValues(new Uint8Array(32)));
}

export async function routingToken(code: string): Promise<string> {
  const material = await crypto.subtle.importKey("raw", codeKey(code), "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt: encoder.encode(`${label}/routing`), info: new Uint8Array(0) }, material, 128);
  return encodeBase64(new Uint8Array(bits));
}

export class RemotePairingReplacedError extends Error {
  constructor() { super("这台电脑的配对码已经更换，请在电脑上重新扫码配对。"); }
}

export class RemoteHandshakeError extends Error {
  constructor(message: string, readonly reply?: string) { super(message); }
}

const authFailed = "Handshake authentication failed (wrong code or man-in-the-middle)";

interface Session { c2s: CryptoKey; s2c: CryptoKey; confirmResponder: Uint8Array; confirmInitiator: Uint8Array }

async function ephemeral(): Promise<{ privateKey: CryptoKey; publicKey: Uint8Array<ArrayBuffer> }> {
  const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  return { privateKey: pair.privateKey, publicKey: new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)) };
}

async function deriveSession(code: string, privateKey: CryptoKey, peer: Uint8Array<ArrayBuffer>, initiator: Uint8Array, responder: Uint8Array, initiatorNonce: Uint8Array, responderNonce: Uint8Array): Promise<Session> {
  const publicKey = await crypto.subtle.importKey("raw", peer, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = await crypto.subtle.deriveBits({ name: "ECDH", public: publicKey }, privateKey, 256);
  const material = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveBits"]);
  const transcript = new Uint8Array(await crypto.subtle.digest("SHA-256", concat(encoder.encode(label), initiator, responder, initiatorNonce, responderNonce)));
  const salt = codeKey(code);
  const derive = async (purpose: string): Promise<Uint8Array<ArrayBuffer>> =>
    new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info: concat(encoder.encode(purpose), transcript) }, material, 256));
  const [c2s, s2c, confirmResponder, confirmInitiator] = await Promise.all([derive("c2s|"), derive("s2c|"), derive("confirm-r|"), derive("confirm-i|")]);
  const key = (raw: Uint8Array<ArrayBuffer>) => crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  return { c2s: await key(c2s), s2c: await key(s2c), confirmResponder, confirmInitiator };
}

async function replacedProof(code: string, nonce: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey("raw", codeKey(code), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, concat(encoder.encode(replacedLabel), nonce)));
}

function field(value: unknown, length: number): Uint8Array<ArrayBuffer> {
  if (typeof value !== "string") throw new Error("Invalid remote handshake.");
  const bytes = decodeBase64(value);
  if (bytes.length !== length) throw new Error("Invalid remote handshake.");
  return bytes;
}

function message(text: string): Record<string, unknown> {
  if (text.length > 4096) throw new Error("Invalid remote handshake.");
  const value = JSON.parse(text) as unknown;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid remote handshake.");
  return value as Record<string, unknown>;
}

function peerKey(value: unknown): Uint8Array<ArrayBuffer> {
  const key = field(value, 65);
  if (key[0] !== 4) throw new Error("Bad peer public key.");
  return key;
}

export type RemoteFrame = Record<string, unknown>;

export interface RemoteCipher {
  encode(value: RemoteFrame): Uint8Array<ArrayBuffer>;
  seal(plain: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>>;
  open(packet: Uint8Array): Promise<RemoteFrame>;
}

function iv(counter: bigint): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(ivBytes);
  new DataView(bytes.buffer).setBigUint64(4, counter);
  return bytes;
}

function cipher(send: CryptoKey, receive: CryptoKey, binary: boolean): RemoteCipher {
  let sent = 0n;
  let expected = 0n;
  return {
    encode(value) {
      const raw = value.b instanceof Uint8Array ? value.b : undefined;
      let bytes: Uint8Array<ArrayBuffer>;
      if (raw && binary) {
        const fields: RemoteFrame = { ...value, $: "b" };
        delete fields.b;
        const header = encoder.encode(JSON.stringify(fields));
        bytes = new Uint8Array(5 + header.length + raw.length);
        bytes[0] = binaryFrameMagic;
        new DataView(bytes.buffer).setUint32(1, header.length);
        bytes.set(header, 5);
        bytes.set(raw, 5 + header.length);
      } else {
        bytes = encoder.encode(JSON.stringify(raw ? { ...value, b: encodeBase64(raw) } : value));
      }
      if (bytes.length > remoteMaxMessageBytes) throw new Error("Remote message exceeds limit.");
      return bytes;
    },
    async seal(plain) {
      const nonce = iv(sent++);
      return concat(nonce, new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, send, plain)));
    },
    async open(packet) {
      if (packet.length < sealOverhead) throw new Error("E2E frame too short");
      if (packet.length > remoteMaxPacketBytes) throw new Error("Remote message exceeds limit.");
      const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
      if (view.getUint32(0) !== 0 || view.getBigUint64(4) !== expected) throw new Error(`E2E frame out of order (expected #${expected})`);
      const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: iv(expected) }, receive, packet.slice(ivBytes)));
      expected++;
      return decodeFrame(plain);
    }
  };
}

function decodeFrame(bytes: Uint8Array): RemoteFrame {
  if (bytes.length > 0 && bytes[0] === binaryFrameMagic) {
    if (bytes.length < 5) throw new Error("E2E frame header truncated");
    const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(1);
    if (5 + length > bytes.length) throw new Error("E2E frame header truncated");
    const header = JSON.parse(decoder.decode(bytes.subarray(5, 5 + length))) as RemoteFrame;
    if (header.$ !== "b") throw new Error("Invalid remote message.");
    delete header.$;
    return { ...header, b: bytes.slice(5 + length) };
  }
  const value = JSON.parse(decoder.decode(bytes)) as unknown;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid remote message.");
  const frame = value as RemoteFrame;
  return typeof frame.b === "string" ? { ...frame, b: decodeBase64(frame.b) } : frame;
}

export async function initiateRemoteHandshake(code: string): Promise<{ hi: string; finish(reply: string): Promise<{ ok: string; cipher: RemoteCipher }> }> {
  codeKey(code);
  const local = await ephemeral();
  const nonce = crypto.getRandomValues(new Uint8Array(16));
  const hi = JSON.stringify({ t: "hi", epk: encodeBase64(local.publicKey), n: encodeBase64(nonce), bin: 1 });
  return { hi, async finish(reply) {
    const frame = message(reply);
    if (frame.t === "err") {
      if (frame.message === replacedMessage && typeof frame.proof === "string" && equal(decodeBase64(frame.proof), await replacedProof(code, nonce))) {
        throw new RemotePairingReplacedError();
      }
      throw new RemoteHandshakeError(`Peer rejected handshake: ${typeof frame.message === "string" ? frame.message.slice(0, 200) : "unknown"}`);
    }
    if (frame.t !== "hi") throw new Error("Invalid remote handshake.");
    const peer = peerKey(frame.epk);
    const session = await deriveSession(code, local.privateKey, peer, local.publicKey, peer, nonce, field(frame.n, 16));
    if (!equal(field(frame.cr, 32), session.confirmResponder)) throw new RemoteHandshakeError(authFailed, JSON.stringify({ t: "err", message: "auth-failed" }));
    return { ok: JSON.stringify({ t: "ok", ci: encodeBase64(session.confirmInitiator) }), cipher: cipher(session.c2s, session.s2c, frame.bin === 1) };
  } };
}

export async function respondRemoteHandshake(code: string, hi: string): Promise<{ reply: string; finish(ok: string): Promise<RemoteCipher> }> {
  const frame = message(hi);
  if (frame.t !== "hi") throw new Error("Invalid remote handshake.");
  const peer = peerKey(frame.epk);
  const peerNonce = field(frame.n, 16);
  const binary = frame.bin === 1;
  const local = await ephemeral();
  const nonce = crypto.getRandomValues(new Uint8Array(16));
  const session = await deriveSession(code, local.privateKey, peer, peer, local.publicKey, peerNonce, nonce);
  const reply = JSON.stringify({ t: "hi", epk: encodeBase64(local.publicKey), n: encodeBase64(nonce), cr: encodeBase64(session.confirmResponder), bin: binary ? 1 : undefined });
  return { reply, async finish(ok) {
    const answer = message(ok);
    if (answer.t !== "ok" || !equal(field(answer.ci, 32), session.confirmInitiator)) throw new RemoteHandshakeError(authFailed);
    return cipher(session.s2c, session.c2s, binary);
  } };
}

export async function retiredRemoteReply(code: string, hi: string): Promise<string> {
  const frame = message(hi);
  if (frame.t !== "hi") throw new Error("Invalid remote handshake.");
  return JSON.stringify({ t: "err", message: replacedMessage, proof: encodeBase64(await replacedProof(code, field(frame.n, 16))) });
}
