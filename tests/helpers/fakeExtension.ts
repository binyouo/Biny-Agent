import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import { BrowserRelay, type BrowserRelayOptions } from "../../src/browser/BrowserRelay.js";

export const extensionOrigin = `chrome-extension://${"a".repeat(32)}`;
export interface Call { id: string; method: string; params: { session?: string; tool?: string; args?: Record<string, unknown>; tabId?: number } }

export interface FakeExtension { socket: WebSocket; instance: string; ready: Record<string, unknown>; calls: Call[]; cancelled: string[] }

/** 代替浏览器里的扩展连上 Relay。answer 返回 undefined 时不回答。 */
export async function connectExtension(relay: BrowserRelay, answer: (call: Call, socket: WebSocket) => unknown = () => undefined, options: { instance?: string; version?: number; name?: string } = {}): Promise<FakeExtension> {
  const socket = new WebSocket(relay.pairingUrl(), { origin: extensionOrigin });
  await once(socket, "open");
  const instance = options.instance ?? randomUUID();
  const fake: FakeExtension = { socket, instance, ready: {}, calls: [], cancelled: [] };
  let greeted!: () => void;
  const ready = new Promise<void>((resolve) => { greeted = resolve; });
  // 操作可能紧跟着 ready 到达，要从一开始就收着。
  socket.on("message", (raw) => {
    const message = JSON.parse(String(raw)) as Call & { type?: string };
    if (message.type === "ready") { fake.ready = message as unknown as Record<string, unknown>; greeted(); return; }
    if (message.type === "cancel") { fake.cancelled.push(message.id); return; }
    if (message.type) return;
    fake.calls.push(message);
    const result = answer(message, socket);
    if (result !== undefined) socket.send(JSON.stringify({ id: message.id, ok: true, result }));
  });
  socket.send(JSON.stringify({ type: "hello", version: options.version ?? 3, browserName: options.name ?? "Chrome test", ...(options.version === 2 ? {} : { instance }) }));
  await ready;
  return fake;
}

export async function withRelay(run: (relay: BrowserRelay, file: string) => Promise<void>, options: BrowserRelayOptions = {}): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), "biny-relay-"));
  const file = path.join(root, "relay.json");
  const relay = new BrowserRelay(file, { returnMs: 300, ...options });
  try { await relay.start(); await run(relay, file); }
  finally { await relay.close(); await rm(root, { recursive: true, force: true }); }
}

/** 等到条件成立，最多两秒。 */
export async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; !condition(); i++) {
    if (i > 200) throw new Error("condition was not met in time");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
