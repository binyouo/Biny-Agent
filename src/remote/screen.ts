import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";

export type RemoteScreenTarget = "agent" | "desktop";
/** 原画：最高到 4K；1080p：短边不超过 1080；流畅优先：短边 720、每秒 60 帧，网络差时先保帧率。 */
export const remoteScreenQualities = ["original", "hd", "smooth"] as const;
export type RemoteScreenQuality = typeof remoteScreenQualities[number];
/** 手机上画面实际占用的像素（含放大倍数）；实时画面按它收紧分辨率，不传手机看不出来的像素。 */
export const remoteScreenViewSchema = z.object({ w: z.number().int().min(1).max(32_768), h: z.number().int().min(1).max(32_768) }).strict();
export type RemoteScreenView = z.infer<typeof remoteScreenViewSchema>;

export interface RemoteLiveEncoding {
  /** 采集画面的最长边（像素）。 */
  edge: number;
  fps: number;
  maxBitrate: number;
  /** 连接一开始的码率估计；默认从约 300 kbit/s 起步，静止的桌面会一直停在那一帧模糊的关键帧上。 */
  startBitrate: number;
  /** 码率下限，弱网时画面不至于糊成一片。 */
  minBitrate: number;
  /** 网络不够时先降清晰度保帧率；否则保清晰度降帧率（桌面文字优先）。 */
  preferFramerate: boolean;
}

const livePresets: Record<RemoteScreenQuality, { maxShort?: number; fps: number; kbps: number; preferFramerate?: true }> = {
  original: { fps: 30, kbps: 12_000 },
  hd: { maxShort: 1080, fps: 30, kbps: 8_000 },
  smooth: { maxShort: 720, fps: 60, kbps: 4_000, preferFramerate: true }
};

/**
 * 实时画面的编码目标。短边先受清晰度档位限制，再受手机显示像素限制（不低于 360），整体不超过 3840×2160；
 * 与原尺寸只差 4% 以内时不缩放。码率从 min(4 Mbit/s, 上限) 起步，下限为 min(1 Mbit/s, 上限的一半)。
 */
export function liveEncoding(source: { w: number; h: number }, quality: RemoteScreenQuality, view?: RemoteScreenView): RemoteLiveEncoding {
  const long = Math.max(source.w, source.h, 2);
  const short = Math.max(Math.min(source.w, source.h), 2);
  const preset = livePresets[quality];
  let cap = preset.maxShort ?? Infinity;
  if (view) cap = Math.min(cap, Math.max(360, Math.ceil(short * Math.min(view.w / source.w, view.h / source.h))));
  let scale = Math.min(1, cap / short, 3840 / long, 2160 / short);
  if (scale * 1.04 >= 1 && long <= 3840 && short <= 2160) scale = 1;
  const maxBitrate = preset.kbps * 1000;
  return { edge: Math.max(2, Math.round(long * scale)), fps: preset.fps, maxBitrate, startBitrate: Math.min(4_000_000, maxBitrate),
    minBitrate: Math.min(1_000_000, Math.round(maxBitrate / 2)), preferFramerate: preset.preferFramerate === true };
}

export interface RemoteScreenFrame {
  image: { mimeType: "image/jpeg"; dataBase64: string };
  width: number;
  height: number;
  label: string;
  cursor?: { x: number; y: number };
}

const ratio = z.number().min(0).max(1);
const mouseButton = z.enum(["left", "right"]).optional();
export const remoteScreenInputSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("click"), x: ratio, y: ratio, button: mouseButton, clicks: z.number().int().min(1).max(3).optional() }).strict(),
  z.object({ kind: z.literal("move"), x: ratio, y: ratio }).strict(),
  // 拖拽：按下、若干次移动、抬起；按住期间的移动由主机发成拖动事件。clicks 是连击计数，鼠标双击由第二次按下与抬起带 2 表示。
  z.object({ kind: z.literal("down"), x: ratio, y: ratio, button: mouseButton, clicks: z.number().int().min(1).max(3).optional() }).strict(),
  z.object({ kind: z.literal("up"), x: ratio, y: ratio, button: mouseButton, clicks: z.number().int().min(1).max(3).optional() }).strict(),
  z.object({ kind: z.literal("scroll"), x: ratio, y: ratio, dx: z.number().min(-2000).max(2000), dy: z.number().min(-2000).max(2000) }).strict(),
  z.object({ kind: z.literal("text"), text: z.string().min(1).max(2000) }).strict(),
  z.object({ kind: z.literal("key"), key: z.string().regex(/^[a-z0-9_+]{1,40}$/u) }).strict(),
  z.object({ kind: z.literal("paste"), text: z.string().min(1).max(100_000) }).strict()
]);
export type RemoteScreenInput = z.infer<typeof remoteScreenInputSchema>;

/** 实时画面编码器每两秒的实际状况，手机显示在面板上。 */
export interface RemoteRtcStats {
  width: number;
  height: number;
  fps: number;
  kbps: number;
  codec: string;
  rttMs: number;
  /** 本端到对端的候选类型，例如 host->srflx、relay->host。 */
  path: string;
  /** 编码器受限的原因：bandwidth、cpu 或空。 */
  limit: string;
}

/** 主机经加密通道发给手机的 WebRTC 信令；手机只应答，候选地址双向交换。 */
export type RemoteRtcSignal =
  | { kind: "offer"; sdp: string; iceServers: Array<{ urls: string | string[]; username?: string; credential?: string }> }
  | { kind: "ice"; candidate: RemoteRtcCandidate }
  | { kind: "state"; state: "connecting" | "connected" | "failed" | "closed"; error?: string }
  | { kind: "stats"; stats: RemoteRtcStats };

export const remoteRtcCandidateSchema = z.object({ candidate: z.string().max(2000), sdpMid: z.string().max(64).nullable().optional(), sdpMLineIndex: z.number().int().min(0).max(64).nullable().optional() }).strict();
export type RemoteRtcCandidate = z.infer<typeof remoteRtcCandidateSchema>;

/** 一路实时画面（含可选的电脑声音）：由宿主的浏览器内核采集并编码，手机侧解码播放。 */
export interface RemoteRtcStream {
  answer(sdp: string): Promise<void>;
  ice(candidate: RemoteRtcCandidate): Promise<void>;
  /** 改清晰度或手机显示尺寸：就地调整采集尺寸、帧率和码率，连接不断。 */
  update(request: { quality: RemoteScreenQuality; view?: RemoteScreenView }): Promise<void>;
  close(): Promise<void>;
}

export interface RemoteRtcRequest { target: RemoteScreenTarget; quality: RemoteScreenQuality; view?: RemoteScreenView; audio: boolean }

export interface RemoteRtcHost {
  /** input 收到手机经实时连接的数据通道发来的操作（未校验），与加密通道上的 screen.input 走同一套检查。 */
  open(request: RemoteRtcRequest, signal: (value: RemoteRtcSignal) => void, input: (event: unknown) => void): Promise<RemoteRtcStream>;
}

export interface RemoteScreenHost {
  /** 实时画面；未提供时只发送逐帧截图。 */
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
  /** 实时画面数据通道上的操作不是 RemoteScreenInput 时，先换成它；返回 undefined 表示忽略。 */
  translateInput?: (message: unknown) => unknown;
}

// 逐帧画面约每秒 8 帧；在途字节窗口满时跳过，网络慢时自然降帧。
const tickMs = 125;
const consentTimeoutMs = 30_000;
// 经数据通道的操作失败时，同一条说明 2 秒内只提示一次。
const noticeGapMs = 2000;
const ackTimeoutMs = 60_000;

/**
 * 画面的在途字节窗口：确认往返明显变慢（超过最小往返的两倍加 50 毫秒）时收缩到 0.7 倍；
 * 窗口被用满且往返接近最小值时放大到 1.5 倍。每轮发送只调整一次，最小往返 30 秒后重新采样。
 */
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

/** 数据通道上一条操作消息的上限：粘贴最多 10 万字，加上外层字段。 */
const liveInputLimit = 120_000;

/** 手机经数据通道发来的一条操作：{ seq?, event }。光标移动走不排序的通道，晚到的旧移动丢掉。 */
export function createRtcInputReader(deliver: (event: unknown) => void): (channel: unknown, text: unknown) => void {
  let lastMotion = 0;
  return (channel, text) => {
    if (typeof text !== "string" || text.length > liveInputLimit) return;
    let message: unknown;
    try { message = JSON.parse(text); } catch { return; }
    if (!message || typeof message !== "object") return;
    const { seq, event, type } = message as { seq?: unknown; event?: unknown; type?: unknown };
    if (channel === "motion") {
      if (typeof seq !== "number" || !Number.isFinite(seq) || seq <= lastMotion) return;
      lastMotion = seq;
    } else if (channel !== "input") return;
    // 手机应用发的是平铺的 { type, …, seq }，由会话的 translateInput 换成操作。
    deliver(event === undefined && typeof type === "string" ? message : event);
  };
}

export type RemoteScreenEnd = "stopped" | "stopped_on_computer" | "phone_inactive" | "agent_window_gone" | "capture_failed" | "closed";

export function createRemoteScreenSession(host: RemoteScreenHost, device: RemoteScreenDevice, emit: (value: unknown) => void, options: RemoteScreenOptions = {}) {
  const setTimer = options.setTimer ?? ((callback, ms) => { const timer = setTimeout(callback, ms); return () => clearTimeout(timer); });
  const now = options.now ?? Date.now;
  type Pending = { event: RemoteScreenInput; waiters: Array<{ resolve(): void; reject(error: unknown): void }> };
  let active: { id: number; indicatorKey: string; target: RemoteScreenTarget; quality: RemoteScreenQuality; view?: RemoteScreenView; stopEpoch: number; seq: number; inFlight: Map<number, number>; window: ScreenSendWindow; lastHash?: string; lastAck: number; cancel?: () => void; capturing: boolean;
    /** 手机要求的实时画面；undefined 表示只看逐帧画面。 */
    live?: { audio: boolean };
    /** 实时画面连通后不再发截图帧；断开或失败时退回截图帧。 */
    rtc?: { opening: Promise<RemoteRtcStream>; connected: boolean };
    queue: Pending[]; draining: boolean;
    /** 按住未放的鼠标键；会话结束时替手机抬起，免得电脑上的键一直按着。 */
    pressed?: { x: number; y: number; button?: "left" | "right" };
    notice?: { message: string; at: number } } | undefined;
  let generation = 0;
  let starting: Promise<unknown> | undefined;

  let indicatorSetup: Promise<void> | undefined;

  async function end(reason: RemoteScreenEnd, notify = true): Promise<void> {
    const current = active;
    if (!current) return;
    active = undefined;
    current.cancel?.();
    for (const item of current.queue.splice(0)) for (const waiter of item.waiters) waiter.reject(new Error("画面已经结束。"));
    if (current.pressed) await host.input({ kind: "up", ...current.pressed }).catch(() => undefined);
    await current.rtc?.opening.then(stream => stream.close()).catch(() => undefined);
    await host.indicator(current.indicatorKey, undefined).catch(() => undefined);
    if (notify) emit({ t: "screen.end", reason });
  }

  function schedule(id: number): void {
    const current = active;
    if (!current || current.id !== id) return;
    current.cancel = setTimer(() => { void tick(id); }, tickMs);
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
      // 实时画面连通时手机不再逐帧确认，连接本身就说明手机还在看。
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

  /** 截图帧先行，实时画面在后台建立；它连通后截图帧停下，失败或断开时截图帧继续。 */
  function openRtc(id: number): boolean {
    const current = active;
    if (!current || current.id !== id || !host.rtc || !current.live) return false;
    // 主机可能在 open 兑现前就发出 offer，信令回调也可能在 open 返回前同步触发；应答与候选地址都先等这次 open。
    const state = { connected: false } as { opening?: Promise<RemoteRtcStream>; connected: boolean };
    current.rtc = state as { opening: Promise<RemoteRtcStream>; connected: boolean };
    const fallBack = (error?: string): void => {
      if (active !== current || current.rtc !== state) return;
      current.rtc = undefined;
      current.lastAck = now();
      // 截图帧从新的一帧开始，不沿用实时画面之前的去重结果。
      current.lastHash = undefined;
      void state.opening?.then(stream => stream.close()).catch(() => undefined);
      emit({ t: "rtc", kind: "state", state: "closed", error });
    };
    const request = { target: current.target, quality: current.quality, view: current.view, audio: current.live.audio };
    const opening = host.rtc.open(request, signal => {
      if (active !== current || current.rtc !== state) return;
      if (signal.kind === "state") {
        if (signal.state === "connected") { state.connected = true; current.lastAck = now(); }
        if (signal.state === "failed" || signal.state === "closed") { fallBack(signal.error); return; }
      }
      emit({ t: "rtc", ...signal });
    }, message => {
      if (active !== current || current.rtc !== state) return;
      const parsed = remoteScreenInputSchema.safeParse(options.translateInput ? options.translateInput(message) : message);
      if (!parsed.success) return;
      // 数据通道没有回复，失败原因以提示推给手机。
      enqueue(current, parsed.data).catch((error: unknown) => notice(current, error instanceof Error ? error.message : String(error)));
    });
    state.opening = opening;
    opening.then(stream => {
      if (active !== current || current.rtc !== state) void stream.close().catch(() => undefined);
    }, (error: unknown) => fallBack(error instanceof Error ? error.message : "实时画面不可用。"));
    return true;
  }

  function notice(current: NonNullable<typeof active>, message: string): void {
    if (active !== current) return;
    const at = now();
    if (current.notice && current.notice.message === message && at - current.notice.at < noticeGapMs) return;
    current.notice = { message, at };
    emit({ t: "screen.notice", message });
  }

  function enqueue(current: NonNullable<typeof active>, event: RemoteScreenInput): Promise<void> {
    if (current.target !== "desktop") return Promise.reject(new Error("只有在远程控制整台电脑时才能操作。"));
    current.lastAck = now();
    return new Promise<void>((resolve, reject) => {
      const waiter = { resolve, reject };
      const last = current.queue.at(-1);
      if (last?.event.kind === "move" && event.kind === "move") {
        last.event = event;
        last.waiters.push(waiter);
      } else if (last?.event.kind === "scroll" && event.kind === "scroll") {
        const clamp = (value: number): number => Math.max(-2000, Math.min(2000, value));
        last.event = { ...event, dx: clamp(last.event.dx + event.dx), dy: clamp(last.event.dy + event.dy) };
        last.waiters.push(waiter);
      } else {
        current.queue.push({ event, waiters: [waiter] });
      }
      void drain(current);
    });
  }

  async function drain(current: NonNullable<typeof active>): Promise<void> {
    if (current.draining) return;
    current.draining = true;
    try {
      for (let item = current.queue.shift(); item; item = current.queue.shift()) {
        try {
          if (active !== current) throw new Error("画面已经结束。");
          if ((await host.status()).localActive) throw new Error("电脑这边有人正在使用，手机操作已暂停。");
          if (active !== current) throw new Error("画面已经结束。");
          const event = item.event;
          await host.input(event);
          if (event.kind === "down") current.pressed = { x: event.x, y: event.y, button: event.button };
          else if (event.kind === "up" || event.kind === "click") current.pressed = undefined;
          else if (event.kind === "move" && current.pressed) current.pressed = { ...current.pressed, x: event.x, y: event.y };
          for (const waiter of item.waiters) waiter.resolve();
        } catch (error) {
          for (const waiter of item.waiters) waiter.reject(error);
        }
      }
    } finally {
      current.draining = false;
    }
  }

  async function stop(reason: "stopped" | "closed"): Promise<void> {
    generation++;
    const setup = indicatorSetup;
    await end(reason, false);
    await setup?.catch(() => undefined);
  }

  return {
    get target(): RemoteScreenTarget | undefined { return active?.target; },

    async start(target: RemoteScreenTarget, quality: RemoteScreenQuality = "hd", rtc?: { audio: boolean }, view?: RemoteScreenView): Promise<{ target: RemoteScreenTarget; label: string; rtc?: true }> {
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
            active = { id: mine, indicatorKey, target, quality, view, live: rtc && host.rtc ? { audio: rtc.audio } : undefined, stopEpoch: status.stopEpoch, seq: 0,
              inFlight: new Map(), window: new ScreenSendWindow(now), lastAck: now(), capturing: false, queue: [], draining: false };
          } catch (error) {
            await host.indicator(indicatorKey, undefined);
            throw error;
          }
        })();
        indicatorSetup = setup;
        try { await setup; } finally { indicatorSetup = undefined; }
        checkCurrent();
        void tick(mine);
        return openRtc(mine) ? { target, label, rtc: true as const } : { target, label };
      })();
      starting = run;
      try { return await run; } finally { starting = undefined; }
    },

    /**
     * 正在看时改清晰度、手机显示尺寸或电脑声音，不重新征求电脑上的同意。清晰度和尺寸就地调整实时画面；
     * 声音要重新采集，所以只重建实时画面，截图帧在这期间继续。
     */
    async update(change: { quality?: RemoteScreenQuality; view?: RemoteScreenView; audio?: boolean }): Promise<void> {
      const current = active;
      if (!current) throw new Error("画面已经结束。");
      current.lastAck = now();
      if (change.quality) current.quality = change.quality;
      if (change.view) current.view = change.view;
      if (change.audio !== undefined && current.live && change.audio !== current.live.audio) {
        current.live = { audio: change.audio };
        const previous = current.rtc;
        current.rtc = undefined;
        current.lastHash = undefined;
        await previous?.opening.then(stream => stream.close()).catch(() => undefined);
        if (active === current) openRtc(current.id);
        return;
      }
      if (!change.quality && !change.view) return;
      const stream = await current.rtc?.opening.catch(() => undefined);
      if (stream && active === current) await stream.update({ quality: current.quality, view: current.view });
    },

    /** 已经在看截图帧时再打开实时画面；重复调用会换掉前一路。没有实时画面能力时返回 false。 */
    async startRtc(audio: boolean): Promise<boolean> {
      const current = active;
      if (!current || !host.rtc) return false;
      const previous = current.rtc;
      current.live = { audio };
      current.rtc = undefined;
      await previous?.opening.then(stream => stream.close()).catch(() => undefined);
      return active === current && openRtc(current.id);
    },

    /** 只关掉实时画面，截图帧接着发。 */
    async stopRtc(): Promise<void> {
      const current = active;
      const previous = current?.rtc;
      if (!current) return;
      current.live = undefined;
      current.rtc = undefined;
      current.lastHash = undefined;
      current.lastAck = now();
      await previous?.opening.then(stream => stream.close()).catch(() => undefined);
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
      await enqueue(active, event);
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
