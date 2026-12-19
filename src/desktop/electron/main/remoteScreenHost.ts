import { z } from "zod";
import type { DriverReply } from "../../../computer/controller.js";
import type { RemoteScreenHost, RemoteScreenQuality } from "../../../remote/screen.js";

export interface RemoteScreenDriver {
  capturePreview(target?: { pid: number; windowId?: string }, signal?: AbortSignal, options?: { maxWidth?: number; quality?: number }): Promise<DriverReply>;
  daemonCommand(cmd: string, args?: Record<string, unknown>, signal?: AbortSignal): Promise<DriverReply>;
}

export interface AgentWindow { sessionId?: string; projectId?: string; pid: number; windowId?: string; label: string }

// 逐帧画面（实时画面没连通时）的尺寸与 JPEG 质量；原画档给 1920 宽、0.8 质量，其余 1280 宽、0.55。
const qualities: Record<RemoteScreenQuality, { maxWidth: number; quality: number }> = {
  original: { maxWidth: 1920, quality: 0.8 },
  hd: { maxWidth: 1280, quality: 0.55 },
  smooth: { maxWidth: 1280, quality: 0.55 }
};

const consentReply = z.object({ allowed: z.boolean(), always: z.boolean(), timed_out: z.boolean().optional() }).passthrough();
const indicatorReply = z.object({ stop_epoch: z.number() }).passthrough();
const statusReply = z.object({ stop_epoch: z.number(), local_active: z.boolean() }).passthrough();

function checked(reply: DriverReply): Record<string, unknown> {
  if (reply.errorCode) throw new Error(reply.errorCode);
  return reply.data;
}

/**
 * 用 computer-use 守护进程实现手机「电脑」面板：取帧、电脑上的原生确认与提示、整台电脑的输入。
 * 有手机在看时 keepAwake(true) 阻止显示器休眠，最后一路画面结束时 keepAwake(false)。
 */
export function createDesktopRemoteScreenHost(driver: RemoteScreenDriver, agentWindow: () => AgentWindow | undefined, keepAwake?: (on: boolean) => void): RemoteScreenHost {
  const watching = new Set<string>();
  let awake = false;
  return {
    agentWindow: () => {
      const window = agentWindow();
      return window ? { label: window.label, sessionId: window.sessionId, projectId: window.projectId } : undefined;
    },
    async capture(target, quality) {
      const window = target === "agent" ? agentWindow() : undefined;
      if (target === "agent" && !window) return undefined;
      let reply: DriverReply;
      try {
        reply = await driver.capturePreview(window ? { pid: window.pid, windowId: window.windowId } : undefined, undefined, qualities[quality]);
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("capture_busy:")) return "capture_busy";
        throw error;
      }
      const image = reply.images[0];
      if (reply.errorCode || !image?.dataBase64) return undefined;
      const width = typeof reply.data.width === "number" ? reply.data.width : 0;
      const height = typeof reply.data.height === "number" ? reply.data.height : 0;
      return { image: { mimeType: "image/jpeg", dataBase64: image.dataBase64 }, width, height, label: window?.label ?? "整个桌面" };
    },
    async requestControl(deviceName, timeoutMs) {
      const data = consentReply.parse(checked(await driver.daemonCommand("remote_consent", { device: deviceName, timeout_ms: timeoutMs })));
      return { allowed: data.allowed, always: data.always, timedOut: data.timed_out };
    },
    async indicator(key, text) {
      // 撤销时即使守护进程没有回应也不再算作在看，免得显示器一直不休眠。
      try {
        const data = indicatorReply.parse(checked(await driver.daemonCommand("remote_indicator", { key, text })));
        if (text) watching.add(key);
        return { stopEpoch: data.stop_epoch };
      } finally {
        if (!text) watching.delete(key);
        // 并发的开始与结束会交错：与上次实际设置的状态比较，而不是与调用开始时的快照比较。
        if (awake !== watching.size > 0) { awake = watching.size > 0; keepAwake?.(awake); }
      }
    },
    async status() {
      const data = statusReply.parse(checked(await driver.daemonCommand("remote_status")));
      return { stopEpoch: data.stop_epoch, localActive: data.local_active };
    },
    async input(event) {
      checked(await driver.daemonCommand("remote_input", { ...event }));
    }
  };
}
