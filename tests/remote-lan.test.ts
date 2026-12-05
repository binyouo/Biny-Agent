import assert from "node:assert/strict";
import { test } from "node:test";
import { connectRemoteHost } from "../src/remote/client.js";
import { generateConnectCode } from "../src/remote/crypto.js";
import { remoteLanCandidates, startRemoteLanListener } from "../src/remote/lan.js";
import { until } from "./helpers/remoteRelay.js";

test("LAN candidates list the .local name and private addresses with the main interface first, and keep Tailscale apart", () => {
  const entry = (address: string, internal = false) => ({ address, family: "IPv4" as const, internal, netmask: "255.255.255.0", mac: "00:00:00:00:00:00", cidr: null });
  const candidates = remoteLanCandidates(23019, {
    lo0: [entry("127.0.0.1", true)],
    en7: [entry("10.0.0.8")],
    en0: [entry("192.168.1.20"), { address: "fe80::1", family: "IPv6", internal: false, netmask: "ffff::", mac: "00:00:00:00:00:00", cidr: null, scopeid: 4 }],
    bridge100: [entry("192.168.64.1")],
    utun3: [entry("100.101.102.103")],
    en1: [entry("203.0.113.9")]
  }, "Studio-Mac.lan");
  assert.deepEqual(candidates, { port: 23019, hosts: ["Studio-Mac.local", "192.168.1.20", "10.0.0.8"], tailnet: ["100.101.102.103"] });
  assert.deepEqual(remoteLanCandidates(4000, { bridge100: [entry("192.168.64.1")] }, "mac"), { port: 4000, hosts: ["mac.local", "192.168.64.1"], tailnet: undefined },
    "a virtual interface is listed only when nothing else is available");
});

test("the LAN listener speaks the same encrypted protocol as the relay and only to holders of the pairing code", { timeout: 15_000 }, async t => {
  const code = generateConnectCode();
  const counts: number[] = [];
  const listener = await startRemoteLanListener({
    code, port: 0, host: "127.0.0.1", onPeerCount: count => counts.push(count),
    createPeer: () => ({ handle: async request => (request.method === "projects" ? { items: [] } : { host: { name: "Studio Mac" } }), close() {} })
  });
  t.after(() => listener.close());
  assert.notEqual(listener.port, 0);

  const plain = await fetch(`http://127.0.0.1:${listener.port}/__biny_e2e__`);
  assert.equal(plain.status, 404, "nothing is served without the encrypted handshake");

  const connection = await connectRemoteHost({ relay: "https://relay.example", code }, { direct: { host: "127.0.0.1", port: listener.port }, handshakeTimeoutMs: 3000 });
  assert.equal(connection.route, "direct");
  assert.deepEqual(await connection.request({ method: "projects" }), { items: [] });
  connection.close();
  await until(() => counts.length === 2, "the host releases the closed channel");
  assert.deepEqual(counts, [1, 0]);

  await assert.rejects(connectRemoteHost({ relay: "https://relay.example", code: generateConnectCode() }, { direct: { host: "127.0.0.1", port: listener.port }, handshakeTimeoutMs: 3000 }),
    "a different pairing code cannot complete the handshake");
});
