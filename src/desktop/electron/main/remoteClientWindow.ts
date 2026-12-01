import { randomUUID } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { app, BrowserWindow, session } from "electron";
import { parseRemotePairingUrl, remotePairingUrl } from "../../../remote/address.js";
import type { RemoteDeviceInfo } from "../../../remote/api.js";

const loopbackHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function findRemotePairingArgument(argv: readonly string[]): string | undefined {
  return argv.find(arg => arg.startsWith("biny://connect"));
}

export function remoteClientRequestAllowed(target: string, source: { rendererDir: string; developmentUrl?: string }): boolean {
  let url: URL;
  try { url = new URL(target); }
  catch { return false; }
  const { developmentUrl } = source;
  if (url.protocol === "file:") return url.href.startsWith(pathToFileURL(source.rendererDir).href + "/");
  if (["data:", "blob:", "devtools:"].includes(url.protocol)) return true;
  if (url.protocol === "wss:") return true;
  if (url.protocol === "ws:") return loopbackHosts.has(url.hostname);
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
  partition.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  partition.setPermissionCheckHandler(() => false);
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
