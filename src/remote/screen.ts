import { createHash } from "node:crypto";
import { z } from "zod";

/** 手机「电脑」面板看什么：Biny 正在操作的窗口，或整个桌面（远程控制）。 */
export type RemoteScreenTarget = "agent" | "desktop";
export type RemoteScreenQuality = "low" | "balanced" | "high";

export interface RemoteScreenFrame {
  image: { mimeType: "image/jpeg"; dataBase64: string };
  width: number;
  height: number;
  /** 画面标题，例如应用名或「整个桌面」。 */
  label: string;
  /** 光标在画面中的比例位置。 */
  cursor?: { x: number; y: number };
}

export const remoteScreenInputSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("click"), x: z.number().min(0).max(1), y: z.number().min(0).max(1), button: z.enum(["left", "right"]).optional(), clicks: z.number().int().min(1).max(3).optional() }).strict(),
  z.object({ kind: z.literal("move"), x: z.number().min(0).max(1), y: z.number().min(0).max(1) }).strict(),
  z.object({ kind: z.literal("scroll"), x: z.number().min(0).max(1), y: z.number().min(0).max(1), dx: z.number().min(-2000).max(2000), dy: z.number().min(-2000).max(2000) }).strict(),
  z.object({ kind: z.literal("text"), text: z.string().min(1).max(2000) }).strict(),
  z.object({ kind: z.literal("key"), key: z.string().regex(/^[a-z0-9_+]{1,40}$/u) }).strict(),
  z.object({ kind: z.literal("paste"), text: z.string().min(1).max(100_000) }).strict()
]);
export type RemoteScreenInput = z.infer<typeof remoteScreenInputSchema>;

/** 宿主提供的屏幕能力；macOS 桌面端由 computer-use 守护进程实现。 */
export interface RemoteScreenHost {
  /** Biny 最近在操作的窗口；没有时返回 undefined。 */
  agentWindow(): { label: string } | undefined;
  capture(target: RemoteScreenTarget, quality: RemoteScreenQuality): Promise<RemoteScreenFrame | undefined>;
  /** 在电脑上弹出原生确认框。 */
  requestControl(deviceName: string, timeoutMs: number): Promise<{ allowed: boolean; always: boolean; timedOut?: boolean }>;
  /** 登记或撤销某个会话的屏幕提示；text 为 undefined 时撤销。返回当前的停止计数。 */
  indicator(key: string, text: string | undefined): Promise<{ stopEpoch: number }>;
  status(): Promise<{ stopEpoch: number; localActive: boolean }>;
  input(event: RemoteScreenInput): Promise<void>;
}

/** 这台手机的远程控制授权；「始终允许」由设备记录保存，移除设备即失效。 */
export interface RemoteScreenDevice {
  name: string;
  controlAlwaysAllowed(): boolean;
  rememberControl(): void;
}

export interface RemoteScreenOptions {
  /** 测试注入；默认用真实计时器。 */
  setTimer?: (callback: () => void, ms: number) => () => void;
  now?: () => number;
}

const tickMs: Record<RemoteScreenQuality, number> = { low: 500, balanced: 333, high: 500 };
const consentTimeoutMs = 30_000;
const maxInFlight = 2;
// 手机切到后台或断网后不再确认帧；超过这个时间没有确认就结束，免得电脑一直显示「正在查看」。
const ackTimeoutMs = 60_000;

export type RemoteScreenEnd = "stopped" | "stopped_on_computer" | "phone_inactive" | "agent_window_gone" | "capture_failed" | "closed";

/**
 * 每个手机连接最多一个画面会话。主机按节奏取帧，只在画面变化时推送；手机逐帧确认，在途最多 2 帧，
 * 网速慢时自然降帧。整个桌面需要电脑上确认（或已对这台手机始终允许）后才开始，并且只有这时才接受输入。
 */
export function createRemoteScreenSession(host: RemoteScreenHost, device: RemoteScreenDevice, emit: (value: unknown) => void, options: RemoteScreenOptions = {}) {
  const setTimer = options.setTimer ?? ((callback, ms) => { const timer = setTimeout(callback, ms); return () => clearTimeout(timer); });
  const now = options.now ?? Date.now;
  let active: { id: number; target: RemoteScreenTarget; quality: RemoteScreenQuality; stopEpoch: number; seq: number; inFlight: Set<number>; lastHash?: string; lastAck: number; cancel?: () => void; capturing: boolean } | undefined;
  let generation = 0;
  let starting: Promise<unknown> | undefined;

  const indicatorKey = (id: number): string => `${device.name}#${id}`;

  async function end(reason: RemoteScreenEnd, notify = true): Promise<void> {
    const current = active;
    if (!current) return;
    active = undefined;
    current.cancel?.();
    await host.indicator(indicatorKey(current.id), undefined).catch(() => undefined);
    if (notify) emit({ t: "screen.end", reason });
  }

  function schedule(id: number): void {
    const current = active;
    if (!current || current.id !== id) return;
    current.cancel = setTimer(() => { void tick(id); }, tickMs[current.quality]);
  }

  async function tick(id: number): Promise<void> {
    const current = active;
    if (!current || current.id !== id || current.capturing) return;
    current.capturing = true;
    try {
      const status = await host.status();
      if (active !== current) return;
      if (status.stopEpoch > current.stopEpoch) { await end("stopped_on_computer"); return; }
      if (now() - current.lastAck > ackTimeoutMs) { await end("phone_inactive"); return; }
      if (current.target === "agent" && !host.agentWindow()) { await end("agent_window_gone"); return; }
      if (current.inFlight.size >= maxInFlight) return;
      const frame = await host.capture(current.target, current.quality);
      if (active !== current) return;
      if (!frame) { await end(current.target === "agent" ? "agent_window_gone" : "capture_failed"); return; }
      const hash = createHash("sha1").update(frame.image.dataBase64).digest("hex");
      if (hash === current.lastHash) return;
      current.lastHash = hash;
      current.seq += 1;
      current.inFlight.add(current.seq);
      emit({ t: "screen", seq: current.seq, target: current.target, ...frame });
    } catch {
      if (active === current) await end("capture_failed");
    } finally {
      current.capturing = false;
      if (active === current) schedule(id);
    }
  }

  return {
    get target(): RemoteScreenTarget | undefined { return active?.target; },

    async start(target: RemoteScreenTarget, quality: RemoteScreenQuality = "balanced"): Promise<{ target: RemoteScreenTarget; label: string }> {
      if (starting) throw new Error("A screen request is already pending.");
      const run = (async () => {
        await end("stopped", false);
        const mine = ++generation;
        let label: string;
        if (target === "agent") {
          const window = host.agentWindow();
          if (!window) throw new Error("Biny 现在没有在操作电脑上的窗口。");
          label = window.label;
        } else {
          label = "整个桌面";
          if (!device.controlAlwaysAllowed()) {
            const answer = await host.requestControl(device.name, consentTimeoutMs);
            if (!answer.allowed) throw new Error(answer.timedOut ? "电脑上 30 秒内没有人处理，已自动拒绝。" : "电脑上拒绝了这次远程控制。");
            if (answer.always) device.rememberControl();
          }
        }
        if (mine !== generation) throw new Error("Screen request was replaced.");
        const text = target === "agent" ? `「${device.name}」正在看 Biny 操作的 ${label} 窗口` : `「${device.name}」正在控制这台电脑`;
        const { stopEpoch } = await host.indicator(indicatorKey(mine), text);
        active = { id: mine, target, quality, stopEpoch, seq: 0, inFlight: new Set(), lastAck: now(), capturing: false };
        void tick(mine);
        return { target, label };
      })();
      starting = run;
      try { return await run; } finally { starting = undefined; }
    },

    ack(seq: number): void {
      if (!active) return;
      active.lastAck = now();
      for (const pending of active.inFlight) if (pending <= seq) active.inFlight.delete(pending);
    },

    async input(event: RemoteScreenInput): Promise<void> {
      if (active?.target !== "desktop") throw new Error("只有在远程控制整台电脑时才能操作。");
      active.lastAck = now();
      if ((await host.status()).localActive) throw new Error("电脑这边有人正在使用，手机操作已暂停。");
      await host.input(event);
    },

    async stop(): Promise<void> { generation++; await end("stopped", false); },
    async close(): Promise<void> { generation++; await end("closed", false); }
  };
}

export type RemoteScreenSession = ReturnType<typeof createRemoteScreenSession>;
