/**
 * Biny iOS 协议引擎：在原生 App 的后台 WKWebView 中运行，复用 Biny 的远程连接与端到端加密实现。
 * Swift 通过 handle() 发送 JSON 命令，结果与主机推送经 post() 回到原生侧；引擎不持久化任何数据。
 */
import { parseRemotePairingUrl, remotePairingUrl } from "../../src/remote/address.js";
import type { RemoteDeviceInfo } from "../../src/remote/api.js";
import { connectRemoteHost, type RemoteHostConnection, type RemoteRequestInput } from "../../src/remote/client.js";

export type EngineCommand =
  | { id: string; type: "connect"; link: string; device?: RemoteDeviceInfo }
  | { id: string; type: "request"; request: RemoteRequestInput }
  | { id: string; type: "disconnect" };

export type EngineEvent =
  | { type: "reply"; id: string; ok: true; result?: unknown }
  | { type: "reply"; id: string; ok: false; error: string }
  | { type: "connected"; hostName?: string; relayHost: string; link: string }
  | { type: "closed"; reason?: string }
  | { type: "update"; view: unknown; event?: string }
  | { type: "turn"; sessionId: string; turn: unknown }
  | { type: "screen"; push: unknown };

export interface RemoteEngine { handle(command: EngineCommand): void }

export function createRemoteEngine(post: (event: EngineEvent) => void, connect = connectRemoteHost): RemoteEngine {
  let connection: RemoteHostConnection | undefined;
  let generation = 0;
  const fail = (id: string, error: unknown): void => post({ type: "reply", id, ok: false, error: error instanceof Error && error.message ? error.message : "操作失败。" });
  const drop = (): void => {
    generation++;
    const current = connection;
    connection = undefined;
    current?.close();
  };
  return {
    handle(command) {
      if (command.type === "disconnect") { drop(); post({ type: "reply", id: command.id, ok: true }); return; }
      if (command.type === "request") {
        if (!connection) { fail(command.id, new Error("尚未连接主机。")); return; }
        connection.request(command.request).then(result => post({ type: "reply", id: command.id, ok: true, result }), error => fail(command.id, error));
        return;
      }
      drop();
      const mine = generation;
      let pairing: ReturnType<typeof parseRemotePairingUrl>;
      try { pairing = parseRemotePairingUrl(command.link); }
      catch (error) { fail(command.id, error); return; }
      connect(pairing, { device: command.device }).then(next => {
        if (mine !== generation) { next.close(); fail(command.id, new Error("连接已被新的请求取代。")); return; }
        connection = next;
        next.onUpdate(update => post({ type: "update", view: update.view, event: update.event }));
        next.onTurn(update => post({ type: "turn", sessionId: update.sessionId, turn: update.turn }));
        next.onScreen(push => post({ type: "screen", push }));
        void next.closed.then(reason => {
          if (connection !== next) return;
          connection = undefined;
          post({ type: "closed", reason });
        });
        post({ type: "connected", hostName: next.hostName, relayHost: new URL(pairing.relay).host, link: remotePairingUrl(pairing.relay, pairing.code) });
        post({ type: "reply", id: command.id, ok: true });
      }, error => { if (mine === generation) fail(command.id, error); });
    }
  };
}

interface WebKitBridge { messageHandlers?: { binyEngine?: { postMessage(value: unknown): void } } }
const webkit = (globalThis as { webkit?: WebKitBridge }).webkit;
const handler = webkit?.messageHandlers?.binyEngine;
if (handler) (globalThis as { binyEngine?: RemoteEngine }).binyEngine = createRemoteEngine(event => handler.postMessage(event));
