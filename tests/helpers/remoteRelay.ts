import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import type { TestContext } from "node:test";
import { WebSocketServer, WebSocket as NodeWebSocket } from "ws";
import type { RemoteRequest } from "../../src/remote/api.js";
import { runRemoteTunnel } from "../../src/remote/tunnel.js";

/** 中继替身只按路由 token 转发帧，不解密也不执行领域逻辑：文本帧以 s、二进制帧以 base64 的 b 转发。 */
export async function relayWithHost(t: TestContext, hostCode: string, handle: (request: RemoteRequest, emit: (value: unknown) => void) => unknown) {
  const relay = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await once(relay, "listening");
  const address = relay.address();
  assert.ok(address && typeof address !== "string");
  const relayUrl = `http://127.0.0.1:${address.port}`;
  let agent: NodeWebSocket | undefined;
  let tokenHash = "";
  const phones = new Map<string, NodeWebSocket>();
  const wire: string[] = [];
  let registered!: () => void;
  const ready = new Promise<void>(resolve => { registered = resolve; });
  let nextPhone = 0;
  relay.on("connection", (socket, request) => {
    const url = new URL(request.url!, relayUrl);
    if (url.pathname === "/agent") {
      agent = socket;
      socket.on("message", data => {
        const frame = JSON.parse(data.toString());
        wire.push(data.toString());
        if (frame.t === "register") { tokenHash = frame.tokenHash; socket.send(JSON.stringify({ t: "registered", proto: 1 })); registered(); }
        else if (frame.t === "wmsg") phones.get(frame.id)?.send(typeof frame.b === "string" ? Buffer.from(frame.b, "base64") : frame.s);
        else if (frame.t === "wclose") phones.get(frame.id)?.close(4000, "closed");
      });
      return;
    }
    const [, prefix, token, channel] = url.pathname.split("/");
    if (prefix !== "c" || channel !== "__biny_e2e__" || createHash("sha256").update(token!).digest("hex") !== tokenHash) { socket.close(4004, "unknown"); return; }
    const id = `phone-${++nextPhone}`;
    phones.set(id, socket);
    agent!.send(JSON.stringify({ t: "wopen", id, path: "/__biny_e2e__" }));
    socket.on("message", (data, binary) => {
      const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
      wire.push(binary ? bytes.toString("latin1") : bytes.toString());
      agent!.send(JSON.stringify(binary ? { t: "wmsg", id, b: bytes.toString("base64") } : { t: "wmsg", id, s: bytes.toString() }));
    });
    socket.on("close", () => { phones.delete(id); if (agent?.readyState === NodeWebSocket.OPEN) agent.send(JSON.stringify({ t: "wclose", id })); });
  });
  const controller = new AbortController();
  let closedPeers = 0;
  const running = runRemoteTunnel({ relay: relayUrl, code: hostCode, createPeer: emit => ({ handle: async request => await handle(request, emit), close() { closedPeers++; } }) }, controller.signal);
  void running.catch(() => undefined);
  t.after(async () => {
    controller.abort();
    await running.catch(() => undefined);
    for (const socket of relay.clients) socket.terminate();
    await new Promise<void>(resolve => relay.close(() => resolve()));
  });
  await ready;
  return { relayUrl, wire, phones, closedPeers: () => closedPeers };
}

export async function until(condition: () => boolean, message: string): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, message);
    await new Promise(resolve => setImmediate(resolve));
  }
}
