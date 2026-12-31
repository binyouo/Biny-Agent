import { EventEmitter } from "node:events";
import type { WebProxyEndpoint } from "../webProxy.js";

export interface Box { x: number; y: number; width: number; height: number }
export interface NativeDisplay { id: number; bounds: Box; workArea: Box; scaleFactor: number; primary: boolean }
export interface NativeStart { displays: NativeDisplay[]; screenRecording: boolean; accessibility: boolean; proxy?: WebProxyEndpoint }

type Send = (op: string, body: Record<string, unknown>) => Promise<unknown>;

/** 到界面进程的通道。网页和小窗口都在那边，操作名称见 native/mygo-desktop/internal/webhost。 */
export const native = {
  events: new EventEmitter().setMaxListeners(0),
  send: undefined as Send | undefined,
  start: { displays: [], screenRecording: false, accessibility: false } as NativeStart,
  paths: { userData: "", downloads: "" },

  async call<Result = unknown>(op: string, body: object = {}): Promise<Result> {
    if (!this.send) throw new Error("窗口还没有准备好。");
    return await this.send(op, body as Record<string, unknown>) as Result;
  },

  /** 不关心结果的操作。网页或窗口可能刚被关掉，失败没有影响。 */
  post(op: string, body: object = {}): void {
    void this.call(op, body).catch(() => undefined);
  }
};

/** 必须在使用其他接口前完成，之后显示器和权限可以同步读取。 */
export async function connectNative(send: Send, paths: { userData: string; downloads: string }): Promise<void> {
  native.send = send;
  native.paths = paths;
  native.start = await native.call<NativeStart>("system.start");
  native.events.on("system.displays", ({ displays }: Pick<NativeStart, "displays">) => { native.start.displays = displays; });
}

/** 界面发来的事件，按发生的顺序到达。 */
export function receiveNative(name: string, payload: Record<string, unknown>): void {
  native.events.emit(name, payload);
  if (typeof payload.id === "string") native.events.emit(`${name}:${payload.id}`, payload);
}
