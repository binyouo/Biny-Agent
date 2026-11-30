import type { RemoteDeviceInfo } from "../../../../remote/api.js";

export interface RemoteClientPlatform {
  initialLink(): Promise<string | undefined>;
  device(): Promise<RemoteDeviceInfo | undefined>;
}

export function desktopWindowPlatform(): RemoteClientPlatform {
  const params = new URLSearchParams(window.location.hash.slice(1));
  if (window.location.hash) history.replaceState(null, "", window.location.pathname + window.location.search);
  const id = params.get("deviceId");
  const name = params.get("deviceName");
  const link = params.get("link") ?? undefined;
  const device = id && name ? { id, name, app: params.get("deviceApp") ?? undefined } : undefined;
  return { initialLink: async () => link, device: async () => device };
}
