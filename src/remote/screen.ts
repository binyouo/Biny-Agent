import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";

export type RemoteScreenTarget = "agent" | "desktop";
export type RemoteScreenQuality = "low" | "balanced" | "high";

export interface RemoteScreenFrame {
  image: { mimeType: "image/jpeg"; dataBase64: string };
  width: number;
  height: number;
  label: string;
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

export type RemoteRtcSignal =
  | { kind: "offer"; sdp: string; iceServers: Array<{ urls: string | string[]; username?: string; credential?: string }> }
  | { kind: "ice"; candidate: RemoteRtcCandidate }
  | { kind: "state"; state: "connecting" | "connected" | "failed" | "closed"; error?: string };

export const remoteRtcCandidateSchema = z.object({ candidate: z.string().max(2000), sdpMid: z.string().max(64).nullable().optional(), sdpMLineIndex: z.number().int().min(0).max(64).nullable().optional() }).strict();
export type RemoteRtcCandidate = z.infer<typeof remoteRtcCandidateSchema>;

export interface RemoteRtcStream {
  answer(sdp: string): Promise<void>;
  ice(candidate: RemoteRtcCandidate): Promise<void>;
  close(): Promise<void>;
}

export interface RemoteRtcHost {
  open(request: { target: RemoteScreenTarget; quality: RemoteScreenQuality; audio: boolean }, signal: (value: RemoteRtcSignal) => void): Promise<RemoteRtcStream>;
}

export interface RemoteScreenHost {
  rtc?: RemoteRtcHost;
  agentWindow(): { label: string } | undefined;
  capture(target: RemoteScreenTarget, quality: RemoteScreenQuality): Promise<RemoteScreenFrame | "capture_busy" | undefined>;
  requestControl(deviceName: string, timeoutMs: number): Promise<{ allowed: boolean; always: boolean; timedOut?: boolean }>;
  indicator(key: string, text: string | undefined): Promise<{ stopEpoch: number }>;
  status(): Promise<{ stopEpoch: number; localActive: boolean }>;
  input(event: RemoteScreenInput): Promise<void>;
}

export interface RemoteScreenDevice {
  name: string;
  controlAlwaysAllowed(): boolean;
  rememberControl(): void;
}

export interface RemoteScreenOptions {
  setTimer?: (callback: () => void, ms: number) => () => void;
  now?: () => number;
}

const tickMs: Record<RemoteScreenQuality, number> = { low: 500, balanced: 333, high: 500 };
const consentTimeoutMs = 30_000;
const ackTimeoutMs = 60_000;

export class ScreenSendWindow {
  static readonly min = 256 * 1024;
  static readonly max = 4 * 1024 * 1024;
  private static readonly minRttTtlMs = 30_000;
  bytes = ScreenSendWindow.min;
  private sent = 0;
  private acked = 0;
  private log: Array<{ end: number; at: number }> = [];
  private minRtt = Infinity;
  private minRttAt = 0;
  private roundEnd = 0;
  private limited = false;

  constructor(private readonly now: () => number) {}

  get unacked(): number { return this.sent - this.acked; }

  hasRoom(): boolean {
    if (this.unacked < this.bytes) return true;
    this.limited = true;
    return false;
  }

  onSent(bytes: number): void {
    this.sent += bytes;
    this.log.push({ end: this.sent, at: this.now() });
  }

  onAck(bytes: number): void {
    this.acked = Math.min(this.sent, this.acked + bytes);
    let sentAt: number | undefined;
    let count = 0;
    while (count < this.log.length && this.log[count]!.end <= this.acked) sentAt = this.log[count++]!.at;
    this.log.splice(0, count);
    if (sentAt === undefined) return;
    const at = this.now();
    const rtt = at - sentAt;
    if (rtt <= this.minRtt || at - this.minRttAt > ScreenSendWindow.minRttTtlMs) { this.minRtt = rtt; this.minRttAt = at; }
    if (this.acked < this.roundEnd) return;
    if (rtt > this.minRtt * 2 + 50) this.bytes = Math.max(ScreenSendWindow.min, Math.floor(this.bytes * 0.7));
    else if (this.limited && rtt <= this.minRtt * 1.25 + 20) this.bytes = Math.min(ScreenSendWindow.max, Math.floor(this.bytes * 1.5));
    this.limited = false;
    this.roundEnd = this.sent;
  }
}

export type RemoteScreenEnd = "stopped" | "stopped_on_computer" | "phone_inactive" | "agent_window_gone" | "capture_failed" | "closed";

export function createRemoteScreenSession(host: RemoteScreenHost, device: RemoteScreenDevice, emit: (value: unknown) => void, options: RemoteScreenOptions = {}) {
  const setTimer = options.setTimer ?? ((callback, ms) => { const timer = setTimeout(callback, ms); return () => clearTimeout(timer); });
  const now = options.now ?? Date.now;
  let active: { id: number; indicatorKey: string; target: RemoteScreenTarget; quality: RemoteScreenQuality; stopEpoch: number; seq: number; inFlight: Map<number, number>; window: ScreenSendWindow; lastHash?: string; lastAck: number; cancel?: () => void; capturing: boolean;
    rtc?: { opening: Promise<RemoteRtcStream>; connected: boolean } } | undefined;
  let generation = 0;
  let starting: Promise<unknown> | undefined;

  let indicatorSetup: Promise<void> | undefined;

  async function end(reason: RemoteScreenEnd, notify = true): Promise<void> {
    const current = active;
    if (!current) return;
    active = undefined;
    current.cancel?.();
    await current.rtc?.opening.then(stream => stream.close()).catch(() => undefined);
    await host.indicator(current.indicatorKey, undefined).catch(() => undefined);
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
      if (current.rtc?.connected) { current.lastAck = now(); return; }
      if (!current.window.hasRoom()) return;
      const frame = await host.capture(current.target, current.quality);
      if (active !== current) return;
      if (frame === "capture_busy") return;
      if (!frame) { await end(current.target === "agent" ? "agent_window_gone" : "capture_failed"); return; }
      const hash = createHash("sha1").update(frame.image.dataBase64).digest("hex");
      if (hash === current.lastHash) return;
      current.lastHash = hash;
      current.seq += 1;
      const bytes = Buffer.from(frame.image.dataBase64, "base64");
      current.inFlight.set(current.seq, bytes.length);
      current.window.onSent(bytes.length);
      emit({ t: "screen", seq: current.seq, target: current.target, ...frame, image: { mimeType: frame.image.mimeType }, b: bytes });
    } catch {
      if (active === current) await end("capture_failed");
    } finally {
      current.capturing = false;
      if (active === current) schedule(id);
    }
  }

  function openRtc(id: number, request: { target: RemoteScreenTarget; quality: RemoteScreenQuality; audio: boolean }): boolean {
    const current = active;
    if (!current || current.id !== id || !host.rtc) return false;
    const state = { connected: false } as { opening?: Promise<RemoteRtcStream>; connected: boolean };
    current.rtc = state as { opening: Promise<RemoteRtcStream>; connected: boolean };
    const fallBack = (error?: string): void => {
      if (active !== current || current.rtc !== state) return;
      current.rtc = undefined;
      current.lastAck = now();
      current.lastHash = undefined;
      void state.opening?.then(stream => stream.close()).catch(() => undefined);
      emit({ t: "rtc", kind: "state", state: "closed", error });
    };
    const opening = host.rtc.open(request, signal => {
      if (active !== current || current.rtc !== state) return;
      if (signal.kind === "state") {
        if (signal.state === "connected") { state.connected = true; current.lastAck = now(); }
        if (signal.state === "failed" || signal.state === "closed") { fallBack(signal.error); return; }
      }
      emit({ t: "rtc", ...signal });
    });
    state.opening = opening;
    opening.then(stream => {
      if (active !== current || current.rtc !== state) void stream.close().catch(() => undefined);
    }, (error: unknown) => fallBack(error instanceof Error ? error.message : "实时画面不可用。"));
    return true;
  }

  async function stop(reason: "stopped" | "closed"): Promise<void> {
    generation++;
    const setup = indicatorSetup;
    await end(reason, false);
    await setup?.catch(() => undefined);
  }

  return {
    get target(): RemoteScreenTarget | undefined { return active?.target; },

    async start(target: RemoteScreenTarget, quality: RemoteScreenQuality = "balanced", rtc?: { audio: boolean }): Promise<{ target: RemoteScreenTarget; label: string; rtc?: true }> {
      if (starting) throw new Error("A screen request is already pending.");
      const mine = ++generation;
      const checkCurrent = (): void => {
        if (mine !== generation) throw new Error("Screen request was replaced.");
      };
      const run = (async () => {
        await end("stopped", false);
        checkCurrent();
        let label: string;
        if (target === "agent") {
          const window = host.agentWindow();
          if (!window) throw new Error("Biny 现在没有在操作电脑上的窗口。");
          label = window.label;
        } else {
          label = "整个桌面";
          if (!device.controlAlwaysAllowed()) {
            const answer = await host.requestControl(device.name, consentTimeoutMs);
            checkCurrent();
            if (!answer.allowed) throw new Error(answer.timedOut ? "电脑上 30 秒内没有人处理，已自动拒绝。" : "电脑上拒绝了这次远程控制。");
            if (answer.always) device.rememberControl();
          }
        }
        const text = target === "agent" ? `「${device.name}」正在看 Biny 操作的 ${label} 窗口` : `「${device.name}」正在控制这台电脑`;
        const indicatorKey = randomUUID();
        const setup = (async () => {
          try {
            const status = await host.indicator(indicatorKey, text);
            checkCurrent();
            active = { id: mine, indicatorKey, target, quality, stopEpoch: status.stopEpoch, seq: 0, inFlight: new Map(), window: new ScreenSendWindow(now), lastAck: now(), capturing: false };
          } catch (error) {
            await host.indicator(indicatorKey, undefined);
            throw error;
          }
        })();
        indicatorSetup = setup;
        try { await setup; } finally { indicatorSetup = undefined; }
        checkCurrent();
        void tick(mine);
        const live = rtc && host.rtc ? openRtc(mine, { target, quality, audio: rtc.audio }) : false;
        return live ? { target, label, rtc: true as const } : { target, label };
      })();
      starting = run;
      try { return await run; } finally { starting = undefined; }
    },

    ack(seq: number): void {
      if (!active) return;
      active.lastAck = now();
      let bytes = 0;
      for (const [pending, size] of active.inFlight) if (pending <= seq) { bytes += size; active.inFlight.delete(pending); }
      if (bytes) active.window.onAck(bytes);
    },

    async input(event: RemoteScreenInput): Promise<void> {
      if (active?.target !== "desktop") throw new Error("只有在远程控制整台电脑时才能操作。");
      active.lastAck = now();
      if ((await host.status()).localActive) throw new Error("电脑这边有人正在使用，手机操作已暂停。");
      await host.input(event);
    },

    async rtcAnswer(sdp: string): Promise<void> {
      const opening = active?.rtc?.opening;
      if (!opening) throw new Error("实时画面已经结束。");
      await (await opening).answer(sdp);
    },

    async rtcCandidate(candidate: RemoteRtcCandidate): Promise<void> {
      const opening = active?.rtc?.opening;
      if (opening) await (await opening).ice(candidate);
    },

    async stop(): Promise<void> { await stop("stopped"); },
    async close(): Promise<void> { await stop("closed"); }
  };
}

export type RemoteScreenSession = ReturnType<typeof createRemoteScreenSession>;
