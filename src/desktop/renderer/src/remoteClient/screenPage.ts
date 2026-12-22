/**
 * 原生远程窗口里的画面区：显示主机送来的画面，把鼠标键盘换算成操作。
 * 工具栏、状态和请求的发送都在原生一侧；这里只收推送、交回要发送的请求。
 */
import type { RemoteScreenInput, RemoteScreenView } from "../../../../remote/screen.js";
import { LiveReceiver } from "./liveReceiver.js";
import { keyInput, pictureRatio, pictureView, wheelScroll } from "./screenInput.js";

const relayFlushMs = 50;
const viewSettleMs = 400;
const limit = (value: number): number => Math.max(-2000, Math.min(2000, value));

/** 原生一侧发来的消息。 */
export type ScreenCommand =
  | { type: "push"; push: { t: string; [key: string]: unknown } }
  | { type: "control"; control: boolean }
  /** 退回逐帧截图，已有的截图保留。 */
  | { type: "still" }
  | { type: "clear" };

/** 交给原生一侧的消息。 */
export type ScreenMessage =
  | { type: "ready" }
  | { type: "request"; input: { method: string; [key: string]: unknown } }
  | { type: "picture"; shown: boolean; live: boolean }
  | { type: "view"; view: RemoteScreenView };

interface NativeHost {
  call(method: string, ...args: unknown[]): Promise<unknown>;
  on(event: string, listener: (value: ScreenCommand) => void): unknown;
}

/** 一次只交一批，前一批收下后才交下一批：绑定的方法各自并发执行，逐条调用不能保证先后。 */
export function orderedPost(deliver: (batch: ScreenMessage[]) => Promise<unknown>): (message: ScreenMessage) => void {
  let waiting: ScreenMessage[] = [];
  let busy = false;
  const pump = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    while (waiting.length) {
      const batch = waiting.splice(0, 200);
      // 窗口正在关闭时交不出去，剩下的操作也没有意义。
      try { await deliver(batch); } catch { waiting = []; }
    }
    busy = false;
  };
  return (message) => { waiting.push(message); void pump(); };
}

export function mountRemoteScreen(document: Document, post: (message: ScreenMessage) => void): (command: ScreenCommand) => void {
  const window = document.defaultView!;
  const video = document.querySelector("video")!;
  const image = document.querySelector("img")!;
  const keys = document.querySelector("textarea")!;
  let control = false;
  let live = false;
  /** 每次清空或退回截图加一，迟到的应答据此丢弃。 */
  let session = 0;
  let view: RemoteScreenView | undefined;
  let viewTimer: ReturnType<typeof setTimeout> | undefined;
  let pressed: { right: boolean; clicks: number } | undefined;
  const wheel = { dx: 0, dy: 0 };
  const relay: { move?: RemoteScreenInput; scroll?: { x: number; y: number; dx: number; dy: number }; timer?: ReturnType<typeof setTimeout> } = {};
  const request = (input: { method: string; [key: string]: unknown }): void => post({ type: "request", input });

  const show = (): void => {
    const streaming = live && video.srcObject !== null;
    video.hidden = !streaming;
    image.hidden = live || !image.src;
    post({ type: "picture", shown: streaming || !image.hidden, live });
  };
  const receiver = new LiveReceiver({
    stream: (stream) => {
      video.srcObject = stream;
      // 不允许有声自动播放时先静音显示画面，点一下画面后恢复声音。
      void video.play()?.catch(() => { video.muted = true; void video.play()?.catch(() => undefined); });
      show();
    },
    connected: () => { live = true; show(); },
    failed: () => still(),
    candidate: (candidate) => request({ method: "screen.rtc.ice", candidate })
  });
  const still = (): void => {
    session++;
    receiver.close();
    live = false;
    video.srcObject = null;
    show();
  };

  const box = (): { left: number; top: number; width: number; height: number } => document.documentElement.getBoundingClientRect();
  const pictureSize = (): { width: number; height: number } | undefined =>
    live && video.videoWidth > 0 ? { width: video.videoWidth, height: video.videoHeight }
      : !live && image.naturalWidth > 0 ? { width: image.naturalWidth, height: image.naturalHeight } : undefined;
  const pointAt = (event: { clientX: number; clientY: number }, clamp = false): { x: number; y: number } | undefined => {
    const area = box();
    const size = pictureSize();
    return size && pictureRatio({ x: event.clientX - area.left, y: event.clientY - area.top }, area, size, clamp);
  };
  // 窗口大小变了：停下来 0.4 秒后再告诉电脑画面实际占用的像素，免得拖动窗口时反复调整。
  const reportView = (): void => {
    clearTimeout(viewTimer);
    viewTimer = setTimeout(() => {
      const size = pictureSize();
      const next = size && pictureView(box(), size, window.devicePixelRatio || 1);
      if (!next || (view?.w === next.w && view.h === next.h)) return;
      view = next;
      post({ type: "view", view: next });
    }, viewSettleMs);
  };

  const flush = (): void => {
    clearTimeout(relay.timer);
    const { move, scroll } = relay;
    relay.timer = relay.move = relay.scroll = undefined;
    if (move) request({ method: "screen.input", event: move });
    if (scroll) request({ method: "screen.input", event: { kind: "scroll", ...scroll } });
  };
  /** motion：悬停时的光标移动，丢一次无妨，只要最新位置；按住鼠标时的拖动要有序送达。 */
  const send = (event: RemoteScreenInput, motion = false): void => {
    if (!control || (live && receiver.send(event, motion))) return;
    if (event.kind === "move" || event.kind === "scroll") {
      if (event.kind === "move") relay.move = event;
      else relay.scroll = { x: event.x, y: event.y, dx: limit((relay.scroll?.dx ?? 0) + event.dx), dy: limit((relay.scroll?.dy ?? 0) + event.dy) };
      relay.timer ??= setTimeout(flush, relayFlushMs);
      return;
    }
    // 点按与按键自带位置：先送出排在前面的滚动，丢掉还没发的光标移动，保持先后顺序。
    relay.move = undefined;
    flush();
    request({ method: "screen.input", event });
  };

  const move = (event: MouseEvent): void => {
    const at = pointAt(event, true);
    if (at) send({ kind: "move", ...at });
  };
  const up = (event: MouseEvent): void => {
    window.removeEventListener("mousemove", move);
    window.removeEventListener("mouseup", up);
    const held = pressed;
    pressed = undefined;
    const at = pointAt(event, true);
    if (held && at) send({ kind: "up", ...at, button: held.right ? "right" : undefined, clicks: held.clicks });
  };
  document.addEventListener("mousedown", (event) => {
    if (video.muted && live) video.muted = false;
    if (!control || (event.button !== 0 && event.button !== 2)) return;
    event.preventDefault();
    keys.focus();
    const at = pointAt(event);
    if (!at || pressed) return;
    // Control+点按在 Mac 上就是右键。
    const right = event.button === 2 || event.ctrlKey;
    pressed = { right, clicks: Math.min(3, Math.max(1, event.detail)) };
    send({ kind: "down", ...at, button: right ? "right" : undefined, clicks: pressed.clicks });
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  });
  document.addEventListener("mousemove", (event) => {
    if (!control || pressed) return;
    const at = pointAt(event);
    if (at) send({ kind: "move", ...at }, true);
  });
  document.addEventListener("contextmenu", (event) => event.preventDefault());
  document.addEventListener("wheel", (event) => {
    if (!control) return;
    event.preventDefault();
    const at = pointAt(event, true);
    if (!at) return;
    const delta = wheelScroll(event, box().height);
    wheel.dx += delta.dx;
    wheel.dy += delta.dy;
    const dx = Math.trunc(wheel.dx);
    const dy = Math.trunc(wheel.dy);
    wheel.dx -= dx;
    wheel.dy -= dy;
    if (dx || dy) send({ kind: "scroll", ...at, dx: limit(dx), dy: limit(dy) });
  }, { passive: false });
  keys.addEventListener("keydown", (event) => {
    if (!control || event.isComposing || event.key === "Process") return;
    const input = keyInput(event);
    if (!input) return;
    event.preventDefault();
    send(input);
  });
  // 可打印字符与输入法上屏的文字从输入框读出后作为文字发送，输入框随即清空。
  const typed = (): void => {
    const text = keys.value;
    keys.value = "";
    if (text) send({ kind: "text", text: text.slice(0, 2000) });
  };
  keys.addEventListener("input", (event) => { if (!(event as InputEvent).isComposing) typed(); });
  keys.addEventListener("compositionend", typed);
  keys.addEventListener("paste", (event) => {
    event.preventDefault();
    const text = event.clipboardData?.getData("text/plain");
    if (text) send({ kind: "paste", text: text.slice(0, 100_000) });
  });
  image.addEventListener("load", reportView);
  video.addEventListener("resize", reportView);
  window.addEventListener("resize", reportView);

  const receive = (push: { t: string; [key: string]: unknown }): void => {
    if (push.t === "screen") {
      const frame = push.image as { mimeType?: unknown; dataBase64?: unknown } | undefined;
      if (typeof frame?.dataBase64 !== "string") return;
      image.src = `data:${typeof frame.mimeType === "string" ? frame.mimeType : "image/jpeg"};base64,${frame.dataBase64}`;
      show();
      request({ method: "screen.ack", seq: push.seq });
    } else if (push.t === "rtc" && push.kind === "offer" && typeof push.sdp === "string") {
      const mine = session;
      // 实时画面建不起来时继续看截图帧；电脑那边超时后也会自行放弃。
      receiver.answer(push.sdp, Array.isArray(push.iceServers) ? push.iceServers as RTCIceServer[] : [])
        .then((sdp) => { if (mine === session) request({ method: "screen.rtc.answer", sdp }); }, () => { if (mine === session) still(); });
    } else if (push.t === "rtc" && push.kind === "state" && (push.state === "closed" || push.state === "failed")) still();
  };
  return (command) => {
    switch (command.type) {
      case "push": receive(command.push); break;
      case "control": control = command.control; break;
      case "still": still(); break;
      case "clear":
        image.removeAttribute("src");
        relay.move = relay.scroll = undefined;
        still();
        break;
    }
  };
}

const host = (globalThis as { mygo?: NativeHost }).mygo;
if (host) {
  const post = orderedPost(async (batch) => await host.call("RemoteScreen.Post", batch));
  host.on("remoteScreen", mountRemoteScreen(document, post));
  post({ type: "ready" });
}
