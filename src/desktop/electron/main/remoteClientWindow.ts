import { randomUUID } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { app, BrowserWindow, session } from "electron";
import { parseRemotePairingUrl, remotePairingUrl } from "../../../remote/address.js";
import type { RemoteDeviceInfo } from "../../../remote/api.js";
import { remoteLanPath } from "../../../remote/lan.js";

const loopbackHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function findRemotePairingArgument(argv: readonly string[]): string | undefined {
  return argv.find(arg => arg.startsWith("biny://connect"));
}

/** 局域网直连的地址：私有 IPv4、Tailscale 网段（100.64.0.0/10）与 .local 名称，与主机公布的候选地址范围一致。 */
function directHost(hostname: string): boolean {
  if (hostname.endsWith(".local")) return true;
  const octets = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/u.exec(hostname);
  if (!octets) return false;
  const a = Number(octets[1]);
  const b = Number(octets[2]);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

/** 只放行应用自身页面资源、中继 WebSocket 和局域网直连路径；窗口不能借此读取其他本地文件或访问其他 HTTP 服务。 */
export function remoteClientRequestAllowed(target: string, source: { rendererDir: string; developmentUrl?: string }): boolean {
  let url: URL;
  try { url = new URL(target); }
  catch { return false; }
  const { developmentUrl } = source;
  if (url.protocol === "file:") return url.href.startsWith(pathToFileURL(source.rendererDir).href + "/");
  if (["data:", "blob:", "devtools:"].includes(url.protocol)) return true;
  if (url.protocol === "wss:") return true;
  if (url.protocol === "ws:") return loopbackHosts.has(url.hostname) || (url.pathname === remoteLanPath && directHost(url.hostname));
  return developmentUrl !== undefined && (url.protocol === "http:" || url.protocol === "https:") && url.origin === new URL(developmentUrl).origin;
}

function canonicalPairing(link: string): string | undefined {
  try {
    const pairing = parseRemotePairingUrl(link);
    return remotePairingUrl(pairing.relay, pairing.code);
  } catch { return undefined; }
}

export function remoteClientHash(link: string, device: RemoteDeviceInfo): string {
  const params = new URLSearchParams({ deviceId: device.id, deviceName: device.name });
  const pairing = canonicalPairing(link);
  if (pairing) params.set("link", pairing);
  if (device.app) params.set("deviceApp", device.app);
  return params.toString();
}

export function openRemoteClientWindow(link: string, device: RemoteDeviceInfo): BrowserWindow {
  const developmentUrl = process.env.ELECTRON_RENDERER_URL;
  const rendererDir = path.join(app.getAppPath(), "out/renderer");
  const partition = session.fromPartition(`biny-remote-client-${randomUUID()}`);
  // 只允许「电脑画面」页把画面铺满屏幕；其余浏览器权限一律拒绝。
  partition.setPermissionRequestHandler((_contents, permission, callback) => callback(permission === "fullscreen"));
  partition.setPermissionCheckHandler((_contents, permission) => permission === "fullscreen");
  partition.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !remoteClientRequestAllowed(details.url, { rendererDir, developmentUrl }) }));

  const window = new BrowserWindow({
    width: 460,
    height: 760,
    minWidth: 360,
    minHeight: 480,
    show: false,
    title: "Biny 远程",
    autoHideMenuBar: true,
    webPreferences: {
      session: partition,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: false
    }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", event => event.preventDefault());
  window.webContents.on("will-frame-navigate", event => { if (!event.isMainFrame) event.preventDefault(); });
  window.once("ready-to-show", () => window.show());
  window.on("closed", () => {
    void partition.clearStorageData().catch(() => undefined);
    void partition.clearCache().catch(() => undefined);
  });

  const hash = remoteClientHash(link, device);
  if (developmentUrl) void window.loadURL(`${new URL("remote.html", developmentUrl.endsWith("/") ? developmentUrl : `${developmentUrl}/`).href}#${hash}`);
  else void window.loadFile(path.join(rendererDir, "remote.html"), { hash });
  return window;
}
