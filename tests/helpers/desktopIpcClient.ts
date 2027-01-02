import { desktopIpc, type DesktopApi } from "../../src/desktop/protocol.js";

/** 按接口名调用已注册的桌面处理函数，参数原样传入。 */
export function desktopIpcClient(invoke: (channel: string, ...args: unknown[]) => Promise<unknown>): DesktopApi {
  return new Proxy({}, {
    get: (_target, method: string) => (...args: unknown[]) => invoke(desktopIpc[method as keyof typeof desktopIpc], ...args)
  }) as DesktopApi;
}
