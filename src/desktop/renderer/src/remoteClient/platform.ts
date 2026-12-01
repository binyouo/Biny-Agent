/** 桌面接力窗口提供给远程客户端页面的启动信息：配对链接与本机设备身份。 */
import type { RemoteDeviceInfo } from "../../../../remote/api.js";

export interface RemoteClientPlatform {
  /** 启动时要连接的配对链接。 */
  initialLink(): Promise<string | undefined>;
  /** 本机设备身份；没有时不登记设备。 */
  device(): Promise<RemoteDeviceInfo | undefined>;
}

/** 桌面接力窗口：主进程经 hash 传入配对链接与本机设备身份，读取一次后立即从地址中清除。 */
export function desktopWindowPlatform(): RemoteClientPlatform {
  const params = new URLSearchParams(window.location.hash.slice(1));
  if (window.location.hash) history.replaceState(null, "", window.location.pathname + window.location.search);
  const id = params.get("deviceId");
  const name = params.get("deviceName");
  const link = params.get("link") ?? undefined;
  const device = id && name ? { id, name, app: params.get("deviceApp") ?? undefined } : undefined;
  return { initialLink: async () => link, device: async () => device };
}
