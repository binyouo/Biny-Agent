import { z } from "zod";
import type { DriverReply } from "../../../computer/controller.js";
import type { RemoteScreenHost, RemoteScreenQuality } from "../../../remote/screen.js";

export interface RemoteScreenDriver {
  capturePreview(target?: { pid: number; windowId?: string }, signal?: AbortSignal, options?: { maxWidth?: number; quality?: number }): Promise<DriverReply>;
  daemonCommand(cmd: string, args?: Record<string, unknown>, signal?: AbortSignal): Promise<DriverReply>;
}

export interface AgentWindow { pid: number; windowId?: string; label: string }

const qualities: Record<RemoteScreenQuality, { maxWidth: number; quality: number }> = {
  low: { maxWidth: 960, quality: 0.5 },
  balanced: { maxWidth: 1280, quality: 0.6 },
  high: { maxWidth: 1920, quality: 0.6 }
};

const consentReply = z.object({ allowed: z.boolean(), always: z.boolean(), timed_out: z.boolean().optional() }).passthrough();
const indicatorReply = z.object({ stop_epoch: z.number() }).passthrough();
const statusReply = z.object({ stop_epoch: z.number(), local_active: z.boolean() }).passthrough();

function checked(reply: DriverReply): Record<string, unknown> {
  if (reply.errorCode) throw new Error(reply.errorCode);
  return reply.data;
}

export function createDesktopRemoteScreenHost(driver: RemoteScreenDriver, agentWindow: () => AgentWindow | undefined): RemoteScreenHost {
  return {
    agentWindow: () => {
      const window = agentWindow();
      return window ? { label: window.label } : undefined;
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
      const data = indicatorReply.parse(checked(await driver.daemonCommand("remote_indicator", { key, text })));
      return { stopEpoch: data.stop_epoch };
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
