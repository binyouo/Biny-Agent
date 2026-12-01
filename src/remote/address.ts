import { isConnectCode } from "./crypto.js";

/** 内置的 Biny 中继；注册仍需要用户自己的中继令牌，令牌不随应用分发。 */
export const binyRelayOrigin = "https://relay.biny.online";

export function remoteRelayUrl(input: string): URL {
  const url = new URL(input);
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/" || !(url.protocol === "https:" || url.protocol === "http:" && local)) {
    throw new Error("Relay must be an HTTPS origin (HTTP is allowed only on loopback).");
  }
  return url;
}

export function remotePairingUrl(relay: string, code: string): string {
  const url = new URL("biny://connect");
  url.search = new URLSearchParams({ v: "1", e2e: "1", u: remoteRelayUrl(relay).origin, k: code }).toString();
  return url.href;
}

export interface RemotePairing { relay: string; code: string }

/** 配对链接来自扫码、粘贴或系统深链，均视为外部输入：只接受 remotePairingUrl 生成的字段集合。 */
export function parseRemotePairingUrl(input: string): RemotePairing {
  const invalid = new Error("配对链接无效，请在主机 Biny 的「设置 → 远程访问」中重新复制或扫码。");
  let url: URL;
  try { url = new URL(input.trim()); }
  catch { throw invalid; }
  const params = [...url.searchParams.keys()];
  if (url.protocol !== "biny:" || url.hostname !== "connect" || url.pathname !== "" || url.hash || url.username || url.password
    || params.length !== 4 || new Set(params).size !== 4 || url.searchParams.get("v") !== "1" || url.searchParams.get("e2e") !== "1") throw invalid;
  const code = url.searchParams.get("k") ?? "";
  let relay: string;
  try { relay = remoteRelayUrl(url.searchParams.get("u") ?? "").origin; }
  catch { throw invalid; }
  if (relay !== url.searchParams.get("u") || !isConnectCode(code)) throw invalid;
  return { relay, code };
}
