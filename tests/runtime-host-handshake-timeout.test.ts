import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { RuntimeHostClient } from "../src/runtime/host/client.js";
import { runtimeHostPaths } from "../src/runtime/host/lifecycle.js";
import { runtimeHostProtocolVersion } from "../src/runtime/host/protocol.js";
import type { HostRegistration } from "../src/runtime/host/types.js";

const root = await mkdtemp(path.join(os.tmpdir(), "biny-host-handshake-"));
const servers: net.Server[] = [];
const acceptedSockets = new Set<net.Socket>();
try {
  const paths = runtimeHostPaths(root);
  await mkdir(path.dirname(paths.endpoint), { recursive: true });
  const listenAt = (server: net.Server): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.on("connection", (socket) => {
        acceptedSockets.add(socket);
        socket.once("close", () => acceptedSockets.delete(socket));
      });
      server.listen(paths.endpoint, () => resolve());
    });
  const registration: HostRegistration = {
    protocolVersion: runtimeHostProtocolVersion,
    endpoint: paths.endpoint,
    registrationPath: paths.registrationPath,
    lockPath: paths.lockPath,
    rootHash: paths.rootHash,
    persistenceRoot: root,
    configRoot: "/biny-test/config",
    agentRoot: "/biny-test/agent",
    hostEpoch: randomUUID(),
    token: "test-token",
    pid: process.pid,
    createdAt: new Date().toISOString()
  };

  async function connectOutcome(handshakeTimeoutMs: number): Promise<string> {
    const attempt = RuntimeHostClient.connect({ registration, clientId: "probe", surface: "tui", handshakeTimeoutMs });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome = await Promise.race([
      attempt.then(
        () => "resolved",
        (error: unknown) => `rejected: ${error instanceof Error ? error.message : String(error)}`
      ),
      new Promise<string>((resolve) => {
        timer = setTimeout(() => resolve("hung"), 5_000);
      })
    ]);
    clearTimeout(timer);
    return outcome;
  }

  const silent = net.createServer(() => {});
  servers.push(silent);
  await listenAt(silent);
  const silentOutcome = await connectOutcome(300);
  assert.match(silentOutcome, /handshake timed out/iu);

  await rm(paths.endpoint, { force: true });
  const answersHelloOnly = net.createServer((socket) => {
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      buffer += chunk;
      let separator = buffer.indexOf("\n");
      while (separator >= 0) {
        const line = buffer.slice(0, separator);
        buffer = buffer.slice(separator + 1);
        separator = buffer.indexOf("\n");
        let frame: unknown;
        try {
          frame = JSON.parse(line) as unknown;
        } catch {
          continue;
        }
        if (
          frame !== null && typeof frame === "object"
          && (frame as { kind?: string }).kind === "hello"
        ) {
          const requestId = (frame as { requestId?: unknown }).requestId;
          socket.write(`${JSON.stringify({
            kind: "response",
            requestId,
            ok: true,
            result: {
              hostEpoch: registration.hostEpoch,
              persistenceRoot: root,
              sequence: 0,
              protocolVersion: runtimeHostProtocolVersion,
              capabilities: [],
              negotiatedCapabilities: [],
              eventCursor: 0
            }
          })}\n`);
        }
      }
    });
  });
  servers.push(answersHelloOnly);
  await listenAt(answersHelloOnly);
  const subscribeOutcome = await connectOutcome(300);
  assert.match(subscribeOutcome, /timed out/iu);
  assert.doesNotMatch(subscribeOutcome, /^hung$/u);
} finally {
  for (const socket of acceptedSockets) socket.destroy();
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  await rm(root, { recursive: true, force: true });
}
console.log("runtime host handshake timeout tests passed");
