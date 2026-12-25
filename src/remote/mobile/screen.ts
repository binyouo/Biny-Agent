/**
 * 手机应用的远程画面 WebSocket（/ws/screen）：把它的消息换成主机已有的远程画面会话。
 *
 * 征求电脑上的同意、可见提示、一键停止、截图帧限流和实时画面都由 createRemoteScreenSession 负责，这里只做格式转换。
 */
import { createRemoteScreenSession, remoteRtcCandidateSchema, remoteScreenInputSchema, type RemoteScreenDevice, type RemoteScreenHost, type RemoteScreenInput, type RemoteScreenQuality, type RemoteScreenView } from "../screen.js";
import type { MobileSocket, MobileSocketHandler } from "./tunnel.js";

type Json = Record<string, unknown>;

const doubleClickMs = 400;
const doubleClickDistance = 0.02;
const endMessages: Record<string, string> = {
  stopped_on_computer: "电脑上已停止这次远程控制。", phone_inactive: "太久没有收到手机的响应，画面已停止。",
  capture_failed: "电脑截取画面失败。请检查「屏幕录制」权限。"
};

const keyNames: Record<string, string> = {
  enter: "return", return: "return", tab: "tab", backspace: "delete", delete: "delete", forwarddelete: "forwarddelete", escape: "escape", esc: "escape",
  space: "space", " ": "space", left: "left", arrowleft: "left", right: "right", arrowright: "right", up: "up", arrowup: "up", down: "down", arrowdown: "down",
  home: "home", end: "end", pageup: "pageup", pagedown: "pagedown"
};
const modifierNames: Record<string, string> = { cmd: "cmd", command: "cmd", meta: "cmd", ctrl: "ctrl", control: "ctrl", alt: "alt", option: "alt", opt: "alt", shift: "shift", fn: "fn" };

/** 「cmd+c」「Enter」这样的按键名换成主机的写法；认不出时返回 undefined。 */
export function mobileKey(value: string): string | undefined {
  const parts = value === "+" || value.endsWith("++") ? [...value.slice(0, -1).split("+").filter(Boolean), "+"] : value.split("+");
  const last = parts.pop();
  if (!last) return undefined;
  const modifiers = parts.map(part => modifierNames[part.toLowerCase()]);
  if (modifiers.some(part => part === undefined)) return undefined;
  const name = keyNames[last.toLowerCase()] ?? last.toLowerCase();
  const key = [...modifiers, name].join("+");
  return remoteScreenInputSchema.safeParse({ kind: "key", key }).success ? key : undefined;
}

/** 有状态：连续两次点在同一处时，第二次换成双击。 */
export function createMobileInputTranslator(now: () => number = Date.now): (message: unknown) => RemoteScreenInput | undefined {
  let last: { at: number; x: number; y: number; clicks: number } | undefined;
  const clicksAt = (x: number, y: number): number => {
    const at = now();
    const near = last && at - last.at < doubleClickMs && Math.abs(last.x - x) < doubleClickDistance && Math.abs(last.y - y) < doubleClickDistance;
    const clicks = near ? Math.min(3, last!.clicks + 1) : 1;
    last = { at, x, y, clicks };
    return clicks;
  };
  let held = 1;
  const raw = (value: Json): unknown => {
    const { x, y } = value;
    if (value.type === "pointer" && typeof x === "number" && typeof y === "number") {
      if (value.action === "move") return { kind: "move", x, y };
      if (value.action === "right") return { kind: "click", x, y, button: "right" };
      if (value.action === "click" || value.action === "double") return { kind: "click", x, y, clicks: value.action === "double" ? 2 : clicksAt(x, y) };
      if (value.action === "down") {
        if (value.fresh === true) last = undefined;
        held = clicksAt(x, y);
        return { kind: "down", x, y, clicks: held };
      }
      if (value.action === "up") return { kind: "up", x, y, clicks: held };
      return undefined;
    }
    if (value.type === "scroll") return { kind: "scroll", x, y, dx: clamp(value.dx), dy: clamp(value.dy) };
    if (value.type === "text") return { kind: "text", text: value.text };
    if (value.type === "key" && typeof value.key === "string" && value.phase !== "up") {
      const key = mobileKey(value.key);
      return key && { kind: "key", key };
    }
    if (value.type === "clipboard" && value.paste === true) return { kind: "paste", text: value.text };
    return undefined;
  };
  return message => {
    if (!message || typeof message !== "object" || Array.isArray(message)) return undefined;
    const parsed = remoteScreenInputSchema.safeParse(raw(message as Json));
    return parsed.success ? parsed.data : undefined;
  };
}

/** 手机按数值描述画质；对应到主机的三档。 */
export function mobileQuality(value: unknown): RemoteScreenQuality | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { fps, maxShort } = value as Json;
  if (typeof maxShort !== "number") return undefined;
  if (maxShort <= 0 || maxShort > 1080) return "original";
  return maxShort < 1080 || typeof fps === "number" && fps > 30 ? "smooth" : "hd";
}

export function openMobileScreen(host: RemoteScreenHost, device: RemoteScreenDevice, socket: MobileSocket): MobileSocketHandler {
  const translate = createMobileInputTranslator();
  const send = (value: Json): void => socket.text(JSON.stringify(value));
  let size: { width: number; height: number } | undefined;
  let quality: RemoteScreenQuality = "hd";
  let view: RemoteScreenView | undefined;
  let closed = false;
  const status = (): void => send({ type: "status", bound: true, platform: "darwin", mode: "jpeg", ...size });
  const problem = (error: unknown): void => { if (!closed) send({ type: "error", message: error instanceof Error ? error.message : String(error) }); };

  const session = createRemoteScreenSession(host, device, value => {
    if (closed) return;
    const event = value as Json & { t: string };
    if (event.t === "screen") {
      const { width, height, seq, b } = event as unknown as { width: number; height: number; seq: number; b: Uint8Array };
      if (size?.width !== width || size.height !== height) { size = { width, height }; status(); }
      socket.binary(encodeMobileFrame(seq, width, height, b));
    } else if (event.t === "rtc") {
      if (event.kind === "offer") send({ type: "rtc_offer", sdp: event.sdp, iceServers: event.iceServers, motion: true });
      else if (event.kind === "ice") send({ type: "rtc_ice", candidate: event.candidate });
      else if (event.kind === "state") send({ type: "rtc", state: event.state, error: event.error });
      else if (event.kind === "stats") send({ type: "rtc_stats", ...event.stats as Json });
    } else if (event.t === "screen.notice") send({ type: "error", message: event.message });
    else if (event.t === "screen.end") {
      const message = endMessages[event.reason as string];
      if (message) send({ type: "status", bound: false, error: message });
      socket.close(1000, "Screen ended");
    }
  }, { translateInput: translate });

  // 同意在电脑上等待期间，手机要显示原因，也不能重连造成第二次询问。
  if (!device.controlAlwaysAllowed()) send({ type: "status", bound: false, waiting: true, error: "请在电脑上允许这次远程控制。" });
  void session.start("desktop", quality).then(() => { if (!closed) status(); }, (error: unknown) => {
    if (closed) return;
    send({ type: "status", bound: false, waiting: true, error: error instanceof Error ? error.message : "无法开始远程控制。" });
  });

  const receive = async (message: Json): Promise<void> => {
    switch (message.type) {
      case "frame_ack": if (typeof message.frame === "number") session.ack(message.frame); return;
      case "rtc_start": {
        applyView(message);
        if (session.target) await session.update({ quality, view });
        if (!await session.startRtc(message.audio === true)) send({ type: "rtc", state: "unavailable" });
        return;
      }
      case "rtc_quality": applyView(message); if (session.target) await session.update({ quality, view }); return;
      case "rtc_answer": if (typeof message.sdp === "string" && message.sdp.length <= 200_000) await session.rtcAnswer(message.sdp); return;
      case "rtc_ice": {
        const { candidate, sdpMid, sdpMLineIndex } = (message.candidate ?? {}) as Json;
        const parsed = remoteRtcCandidateSchema.safeParse({ candidate, sdpMid, sdpMLineIndex });
        if (parsed.success) await session.rtcCandidate(parsed.data);
        return;
      }
      case "rtc_stop": await session.stopRtc(); return;
      case "leave": await session.stop(); return;
      default: {
        const input = translate(message);
        if (input && session.target) await session.input(input);
      }
    }
  };
  function applyView(message: Json): void {
    quality = mobileQuality(message.quality) ?? quality;
    const next = message.view as { w?: unknown; h?: unknown } | undefined;
    if (typeof next?.w === "number" && typeof next.h === "number" && next.w >= 1 && next.h >= 1) view = { w: Math.min(32_768, Math.round(next.w)), h: Math.min(32_768, Math.round(next.h)) };
  }

  return {
    text(value) {
      let message: unknown;
      try { message = JSON.parse(value); } catch { return; }
      if (message && typeof message === "object" && !Array.isArray(message)) receive(message as Json).catch(problem);
    },
    close() { closed = true; void session.close(); }
  };
}

/** 0x01、4 字节帧序号、2 字节宽、2 字节高，然后是 JPEG。 */
export function encodeMobileFrame(seq: number, width: number, height: number, jpeg: Uint8Array): Buffer {
  const header = Buffer.alloc(9);
  header[0] = 1;
  header.writeUInt32BE(seq >>> 0, 1);
  header.writeUInt16BE(Math.min(width, 0xffff), 5);
  header.writeUInt16BE(Math.min(height, 0xffff), 7);
  return Buffer.concat([header, jpeg]);
}

function clamp(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(-2000, Math.min(2000, value)) : 0;
}
