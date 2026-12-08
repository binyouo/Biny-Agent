import assert from "node:assert/strict";
import { hkdfSync } from "node:crypto";
import { test } from "node:test";
import { generateConnectCode, initiateRemoteHandshake, remoteMaxMessageBytes, RemoteHandshakeError, RemotePairingReplacedError, respondRemoteHandshake, retiredRemoteReply, routingToken, type RemoteCipher } from "../src/remote/crypto.js";

async function pair(code: string, initiatorCode = code, dropBinary = false): Promise<{ phone: RemoteCipher; host: RemoteCipher }> {
  const phone = await initiateRemoteHandshake(initiatorCode);
  const hi = dropBinary ? JSON.stringify({ ...JSON.parse(phone.hi), bin: undefined }) : phone.hi;
  const host = await respondRemoteHandshake(code, hi);
  const ready = await phone.finish(host.reply);
  return { phone: ready.cipher, host: await host.finish(ready.ok) };
}

test("the routing key is HKDF-SHA256 of the code under the routing label, 128 bits, and never the code itself", async () => {
  const code = generateConnectCode();
  assert.match(code, /^[A-Za-z0-9_-]{43}$/u);
  const expected = Buffer.from(hkdfSync("sha256", Buffer.from(code, "utf8"), Buffer.from("biny-relay-e2e/v1/routing"), Buffer.alloc(0), 16)).toString("base64url");
  assert.equal(await routingToken(code), expected);
  assert.equal(expected.length, 22);
  await assert.rejects(routingToken("not-a-code"), /Invalid connect code/u);
});

test("both ends derive the same directional keys; packets carry a zero-prefixed counter IV and open only in order", async () => {
  const { phone, host } = await pair(generateConnectCode());
  const first = await phone.seal(phone.encode({ message: "private request" }));
  const second = await phone.seal(phone.encode({ message: "second" }));
  assert.deepEqual([...first.subarray(0, 12)], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual([...second.subarray(0, 12)], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
  assert.ok(!Buffer.from(first).toString("latin1").includes("private request"));
  await assert.rejects(host.open(second), /out of order \(expected #0\)/u, "a skipped packet is refused");
  assert.deepEqual(await host.open(first), { message: "private request" });
  await assert.rejects(host.open(first), /out of order/u, "a replayed packet is refused");
  assert.deepEqual(await host.open(second), { message: "second" });
  const reply = await host.seal(host.encode({ answer: "private reply" }));
  await assert.rejects(host.open(reply), "a reflected packet does not open with the sender's own receive key");
  assert.deepEqual(await phone.open(reply), { answer: "private reply" });
});

test("tampered, truncated or foreign-session packets are refused", async () => {
  const code = generateConnectCode();
  const { phone, host } = await pair(code);
  const packet = await phone.seal(phone.encode({ action: "send" }));
  const modified = packet.slice();
  modified[20] = modified[20]! ^ 1;
  await assert.rejects(host.open(modified));
  await assert.rejects(host.open(packet.subarray(0, 20)), /too short/u);
  const other = await pair(code);
  await assert.rejects(other.host.open(packet), "a new session with the same code has fresh keys");
  assert.deepEqual(await host.open(packet), { action: "send" });
});

test("a wrong code is detected by the initiator, which tells the host, and a forged confirmation is refused by the host", async () => {
  const code = generateConnectCode();
  const phone = await initiateRemoteHandshake(generateConnectCode());
  const host = await respondRemoteHandshake(code, phone.hi);
  const failure = await phone.finish(host.reply).then(() => undefined, (error: unknown) => error);
  assert.ok(failure instanceof RemoteHandshakeError);
  assert.match(failure.message, /wrong code or man-in-the-middle/u);
  assert.deepEqual(JSON.parse(failure.reply!), { t: "err", message: "auth-failed" });
  await assert.rejects(host.finish(failure.reply!), /authentication failed/u);

  const honest = await initiateRemoteHandshake(code);
  const responder = await respondRemoteHandshake(code, honest.hi);
  await assert.rejects(responder.finish(JSON.stringify({ t: "ok", ci: "A".repeat(43) })), /authentication failed/u);
  await assert.rejects(respondRemoteHandshake(code, JSON.stringify({ t: "hi", epk: "A".repeat(87), n: "A".repeat(22) })), /public key/u);
});

test("pairing-replaced is believed only with a proof from the old code over this initiator's nonce", async () => {
  const code = generateConnectCode();
  const phone = await initiateRemoteHandshake(code);
  await assert.rejects(phone.finish(await retiredRemoteReply(code, phone.hi)), RemotePairingReplacedError);
  const forged = await retiredRemoteReply(generateConnectCode(), phone.hi);
  await assert.rejects(phone.finish(forged), (error: Error) => !(error instanceof RemotePairingReplacedError) && /Peer rejected handshake: pairing-replaced/u.test(error.message));
  const replayed = await retiredRemoteReply(code, (await initiateRemoteHandshake(code)).hi);
  await assert.rejects(phone.finish(replayed), (error: Error) => !(error instanceof RemotePairingReplacedError));
});

test("binary fields travel as raw bytes after the 0x00 header when both ends offer bin, and as base64 JSON otherwise", async () => {
  const code = generateConnectCode();
  const raw = Uint8Array.from([0, 1, 2, 250, 255]);
  const binary = await pair(code);
  const plain = binary.host.encode({ t: "screen", seq: 1, b: raw });
  const headerLength = new DataView(plain.buffer).getUint32(1);
  assert.equal(plain[0], 0);
  assert.deepEqual(JSON.parse(Buffer.from(plain.subarray(5, 5 + headerLength)).toString()), { t: "screen", seq: 1, $: "b" });
  assert.deepEqual([...plain.subarray(5 + headerLength)], [...raw]);
  assert.deepEqual(await binary.phone.open(await binary.host.seal(plain)), { t: "screen", seq: 1, b: raw });

  const text = await pair(code, code, true);
  const json = text.host.encode({ t: "screen", seq: 1, b: raw });
  assert.deepEqual(JSON.parse(Buffer.from(json).toString()), { t: "screen", seq: 1, b: Buffer.from(raw).toString("base64url") });
  assert.deepEqual(await text.phone.open(await text.host.seal(json)), { t: "screen", seq: 1, b: raw });
  assert.throws(() => text.phone.encode({ data: "x".repeat(remoteMaxMessageBytes) }), /exceeds limit/u);
});
