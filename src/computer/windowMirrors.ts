import { decodeWindow } from "./almaProtocol.js";
import type { ComputerImage } from "./protocol.js";

type Send = (cmd: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<Record<string, unknown>>;
type Capture = (target: { pid: number; windowId: string }) => Promise<{ image?: ComputerImage; cursor?: unknown }>;
interface Mirror { pid: number; requestId: string; armed: boolean; image?: ComputerImage; cursor?: unknown; capturedAt?: number; error?: string }
const maxMirrors = 8;

/**
 * 窗口镜像。桌面端自己画预览，只需要逐帧截取目标窗口；没有桌面端时由守护进程开 Alma 的浮窗。
 * request_id 是镜像的所有者，只有它能读帧或关闭。
 */
export class WindowMirrors {
  private readonly previews = new Map<number, Mirror>();
  private readonly floating = new Map<number, string | undefined>();
  constructor(private readonly send: Send, private readonly capture: Capture) {}

  reset(): void { this.previews.clear(); this.floating.clear(); }

  private async window(pid: number, windowId: number, signal?: AbortSignal): Promise<Record<string, unknown> | undefined> {
    const data = await this.send("windows", { pid }, signal);
    return (Array.isArray(data.windows) ? data.windows as Record<string, unknown>[] : []).map(decodeWindow).find(item => item.window_id === windowId);
  }

  private state(windowId: number, mirror: Mirror): Record<string, unknown> {
    return { window_id: windowId, pid: mirror.pid, state: mirror.armed ? "armed" : "open",
      last_frame_age_ms: mirror.capturedAt === undefined ? null : Math.max(0, Date.now() - mirror.capturedAt), ...(mirror.error ? { error: mirror.error } : {}) };
  }

  async open(args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const windowId = Number(args.window_id), requestId = typeof args.request_id === "string" ? args.request_id : undefined;
    if (args.external !== true) {
      const owner = this.floating.get(windowId);
      if (this.floating.has(windowId) && owner !== requestId) throw new Error("pip_owner_conflict");
      const target = { window_id: windowId, pid: args.pid, close_on_disconnect: args.close_on_disconnect };
      this.floating.set(windowId, requestId);
      try { return await this.send(args.on_minimize === true ? "pip_arm" : "pip_open", target, signal); }
      catch (error) { if (owner === undefined) this.floating.delete(windowId); throw error; }
    }
    const pid = Number(args.pid);
    if (!requestId) throw new Error("pip_owner_required");
    const existing = this.previews.get(windowId);
    if (existing && existing.requestId !== requestId) throw new Error("pip_owner_conflict");
    if (existing && existing.pid !== pid) throw new Error("pip_window_identity_changed");
    if (!existing && this.previews.size >= maxMirrors) throw new Error("pip_session_limit");
    // 其他桌面空间的窗口不在应用的窗口列表里，这时靠截图确认窗口存在并属于这个进程。
    const window = await this.window(pid, windowId, signal);
    if (!window) await this.capture({ pid, windowId: String(windowId) }).catch(() => { throw new Error("pip_window_not_found"); });
    const mirror = existing ?? { pid, requestId, armed: true };
    mirror.armed = args.on_minimize === true && window?.minimized !== true;
    this.previews.set(windowId, mirror);
    return this.state(windowId, mirror);
  }

  async frame(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const windowId = Number(args.window_id), mirror = this.previews.get(windowId);
    if (!mirror || mirror.requestId !== args.request_id) throw new Error("pip_owner_conflict");
    try {
      const window = await this.window(mirror.pid, windowId);
      if (window?.minimized === true) mirror.armed = false;
      // 最小化后窗口不再绘制，继续显示之前的最后一帧。
      if (window?.minimized !== true) {
        const shot = await this.capture({ pid: mirror.pid, windowId: String(windowId) });
        if (shot.image) { mirror.image = shot.image; mirror.cursor = shot.cursor; mirror.capturedAt = Date.now(); mirror.error = undefined; }
        else mirror.error = "pip_frame_unavailable";
      } else mirror.error = undefined;
    } catch (error) { mirror.error = error instanceof Error ? error.message : String(error); }
    const state = this.state(windowId, mirror);
    return mirror.armed ? state : { ...state, ...(mirror.image ? { image: mirror.image } : {}), ...(mirror.cursor ? { cursor: mirror.cursor } : {}) };
  }

  async list(args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const native = await this.send("pip_status", {}, signal);
    const owned = (item: Record<string, unknown>): boolean => args.request_id === undefined || this.floating.get(Number(item.window_id)) === args.request_id;
    const own = [...this.previews].filter(([, mirror]) => args.request_id === undefined || mirror.requestId === args.request_id).map(([windowId, mirror]) => this.state(windowId, mirror));
    const rows = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value as Record<string, unknown>[] : []).filter(owned);
    return { sessions: [...own.filter(item => item.state === "open"), ...rows(native.sessions)], armed: [...own.filter(item => item.state === "armed"), ...rows(native.armed)] };
  }

  async close(args: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const requestId = args.request_id, windowId = args.window_id === undefined ? undefined : Number(args.window_id);
    if (args.all !== true && windowId === undefined) throw new Error("pip_close_requires_target: window_id or all=true");
    let closed = 0;
    for (const [id, mirror] of [...this.previews]) {
      if ((args.all !== true && id !== windowId) || (requestId !== undefined && mirror.requestId !== requestId)) continue;
      this.previews.delete(id); closed++;
    }
    // 没有 request_id 的是命令行：守护进程里所有浮窗都归它管理。
    const native = requestId === undefined
      ? [args.all === true ? { all: true } : { window_id: windowId }]
      : [...this.floating].filter(([id, owner]) => owner === requestId && (args.all === true || id === windowId)).map(([id]) => ({ window_id: id }));
    for (const target of native) {
      const result = await this.send("pip_close", target, signal), disarmed = await this.send("pip_disarm", target, signal);
      if (result.closed === true || result.closed === "all" || disarmed.disarmed === true) closed++;
      if (target.window_id === undefined) this.floating.clear(); else this.floating.delete(target.window_id);
    }
    return { closed };
  }
}
