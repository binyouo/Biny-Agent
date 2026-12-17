import { randomUUID } from "node:crypto";
import type { MessageBoxReturnValue, OpenDialogReturnValue, SaveDialogReturnValue } from "electron";
import type { DesktopShell } from "../electron/main/desktopShell.js";

/** 需要窗口参与的动作。适配器只发出请求，由原生界面执行并回复。 */
type WindowRequest = "dialog.open" | "dialog.save" | "dialog.message" | "shell.external" | "shell.path" | "shell.reveal" | "accessibility.prompt" | "window.show" | "window.hide" | "theme";

interface Waiter {
  resolve(value: unknown): void;
  reject(error: Error): void;
}

/** 适配器到界面的反向请求。界面断开时等待中的请求全部失败，不会永远挂起。 */
export class BridgeWindowPort {
  private readonly waiting = new Map<string, Waiter>();

  constructor(private readonly send: (message: unknown) => void) {}

  async request(action: WindowRequest, params: unknown): Promise<unknown> {
    const id = randomUUID();
    return await new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.send({ type: "window", id, action, params });
    });
  }

  settle(id: string, result: unknown, error?: string): void {
    const waiter = this.waiting.get(id);
    this.waiting.delete(id);
    if (error === undefined) waiter?.resolve(result);
    else waiter?.reject(new Error(error));
  }

  close(): void {
    for (const waiter of this.waiting.values()) waiter.reject(new Error("窗口已关闭。"));
    this.waiting.clear();
  }
}

export type DesktopHandler = Parameters<DesktopShell["ipc"]["handle"]>[1];

/** 用反向请求实现桌面接口需要的窗口能力。对话框重载只取最后一个参数，归属窗口由界面决定。 */
export function createBridgeShell(port: BridgeWindowPort, handlers: Map<string, DesktopHandler>, systemDark: () => boolean): DesktopShell {
  const ask = async <Result>(action: WindowRequest, args: readonly unknown[]): Promise<Result> => await port.request(action, args.at(-1)) as Result;
  let themeSource: DesktopShell["nativeTheme"]["themeSource"] = "system";
  return {
    ipc: {
      handle: (channel, listener) => { handlers.set(channel, listener); },
      // 单向通道与请求通道同样登记，调用方不等待结果即可。
      on(channel: string, listener: (...args: never[]) => void) { handlers.set(channel, listener as unknown as DesktopHandler); return this as never; },
      removeHandler: (channel) => { handlers.delete(channel); }
    },
    dialog: {
      showOpenDialog: async (...args: unknown[]) => await ask<OpenDialogReturnValue>("dialog.open", args),
      showSaveDialog: async (...args: unknown[]) => await ask<SaveDialogReturnValue>("dialog.save", args),
      showMessageBox: async (...args: unknown[]) => await ask<MessageBoxReturnValue>("dialog.message", args)
    },
    shell: {
      openExternal: async (url) => { await port.request("shell.external", { url }); },
      openPath: async (file) => await port.request("shell.path", { path: file }) as string,
      showItemInFolder: (file) => { void port.request("shell.reveal", { path: file }).catch(() => undefined); }
    },
    nativeTheme: {
      get themeSource() { return themeSource; },
      set themeSource(value) { themeSource = value; void port.request("theme", { theme: value }).catch(() => undefined); },
      get shouldUseDarkColors() { return themeSource === "dark" || (themeSource === "system" && systemDark()); }
    },
    systemPreferences: {
      isTrustedAccessibilityClient: (prompt) => { if (prompt) void port.request("accessibility.prompt", {}).catch(() => undefined); return false; }
    }
  };
}
