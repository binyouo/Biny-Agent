import { parseRemotePairingUrl, remotePairingUrl, type RemotePairing } from "../../src/remote/address.js";
import type { RemoteDeviceInfo } from "../../src/remote/api.js";
import { connectRemoteHost, RemoteOutcomeUnknownError, RemotePairingReplacedError, type RemoteRequestInput } from "../../src/remote/client.js";
import type { RemoteLanCandidates } from "../../src/remote/lan.js";
import { createRemoteRouter, RemoteConnectSupersededError, type RemoteNetwork, type RemoteRouteTiming } from "../../src/remote/router.js";

/** 手机当前所在的网络：key 区分不同网络，local 表示 Wi-Fi、有线或 VPN（可能与电脑同网）。 */
export type EngineNetwork = RemoteNetwork;

export type EngineCommand =
  | { id: string; type: "connect"; link: string; device?: RemoteDeviceInfo; timeoutMs?: number; lan?: RemoteLanCandidates; network?: EngineNetwork; direct?: boolean }
  | { id: string; type: "request"; request: RemoteRequestInput; requestId?: string }
  | { id: string; type: "probe"; timeoutMs?: number }
  | { id: string; type: "network"; network: EngineNetwork }
  | { id: string; type: "disconnect" };

export type EngineEvent =
  | { type: "reply"; id: string; ok: true; result?: unknown }
  | { type: "reply"; id: string; ok: false; error: string; superseded?: true; unknown?: true; replaced?: true }
  | { type: "connected"; hostName?: string; relayHost: string; link: string; features?: readonly string[]; attachmentThumbnails?: true; screenRtc?: true; personalPages?: true; personalPresence?: true; route?: "direct" }
  | { type: "closed"; reason?: string }
  | { type: "update"; view: unknown; event?: string }
  | { type: "turn"; sessionId: string; turn: unknown }
  | { type: "reactions"; sessionId: string; messageId: string; reactions: unknown }
  | { type: "screen"; push: unknown }
  | { type: "personal.changed" }
  | { type: "personal.presence"; presence: unknown }
  | { type: "personal.notice"; projectId: string; sessionId: string; runId: string }
  | { type: "running"; items: unknown }
  | { type: "lan"; candidates: RemoteLanCandidates | null };

export interface RemoteEngine { handle(command: EngineCommand): void }

export function createRemoteEngine(post: (event: EngineEvent) => void, connect = connectRemoteHost, timing: Partial<RemoteRouteTiming> = {}): RemoteEngine {
  // unknown：请求已发出但没有回复，原生侧按「结果未知」核对，而不是当作失败。
  // replaced：电脑已换用新配对码，旧链接不会再连上，原生侧停止自动重连。
  const fail = (id: string, error: unknown): void => post({ type: "reply", id, ok: false, error: error instanceof Error && error.message ? error.message : "操作失败。",
    unknown: error instanceof RemoteOutcomeUnknownError ? true : undefined, replaced: error instanceof RemotePairingReplacedError ? true : undefined });

  // 换线路时装上新连接也会发 connected；被换下的旧连接关闭不算断线。
  const router = createRemoteRouter({
    connected(next, target: RemotePairing) {
      next.onUpdate(update => post({ type: "update", view: update.view, event: update.event }));
      next.onTurn(update => post({ type: "turn", sessionId: update.sessionId, turn: update.turn }));
      next.onReactions(update => post({ type: "reactions", sessionId: update.sessionId, messageId: update.messageId, reactions: update.reactions }));
      next.onScreen(push => post({ type: "screen", push }));
      next.onPersonalChanged(notice => post(notice ? { type: "personal.notice", ...notice } : { type: "personal.changed" }));
      next.onPersonalPresence(presence => post({ type: "personal.presence", presence }));
      next.onRunning(push => post({ type: "running", items: push.items }));
      post({ type: "connected", hostName: next.hostName, relayHost: new URL(target.relay).host, link: remotePairingUrl(target.relay, target.code),
        features: next.features, attachmentThumbnails: next.attachmentThumbnails ? true : undefined, screenRtc: next.screenRtc ? true : undefined,
        personalPages: next.personalPages ? true : undefined, personalPresence: next.personalPresence ? true : undefined, route: next.route === "direct" ? "direct" : undefined });
    },
    closed: reason => post({ type: "closed", reason }),
    lan: candidates => post({ type: "lan", candidates })
  }, connect, timing);

  return {
    handle(command) {
      if (command.type === "disconnect") { router.disconnect(); post({ type: "reply", id: command.id, ok: true }); return; }
      const connection = router.current();
      if (command.type === "probe") {
        // 没有连接时如实回答不可用；探测失败会关闭连接，随后照常发出 closed。
        if (!connection) { post({ type: "reply", id: command.id, ok: true, result: false }); return; }
        void connection.probe(command.timeoutMs).then(alive => post({ type: "reply", id: command.id, ok: true, result: alive }));
        return;
      }
      if (command.type === "network") { router.network(command.network); post({ type: "reply", id: command.id, ok: true }); return; }
      if (command.type === "request") {
        if (!connection) { fail(command.id, new Error("尚未连接主机。")); return; }
        connection.request(command.request, { id: command.requestId }).then(result => post({ type: "reply", id: command.id, ok: true, result }), error => fail(command.id, error));
        return;
      }
      let target: RemotePairing;
      try { target = parseRemotePairingUrl(command.link); }
      catch (error) { router.disconnect(); fail(command.id, error); return; }
      // 被更新的 connect 取代的请求总要回复，并带上标记，原生侧据此忽略它而不改动当前连接状态。
      router.connect(target, { device: command.device, timeoutMs: command.timeoutMs, lan: command.lan, network: command.network, direct: command.direct }).then(
        () => post({ type: "reply", id: command.id, ok: true }),
        error => error instanceof RemoteConnectSupersededError ? post({ type: "reply", id: command.id, ok: false, error: error.message, superseded: true }) : fail(command.id, error));
    }
  };
}

interface WebKitBridge { messageHandlers?: { binyEngine?: { postMessage(value: unknown): void } } }
const webkit = (globalThis as { webkit?: WebKitBridge }).webkit;
const handler = webkit?.messageHandlers?.binyEngine;
if (handler) (globalThis as { binyEngine?: RemoteEngine }).binyEngine = createRemoteEngine(event => handler.postMessage(event));
