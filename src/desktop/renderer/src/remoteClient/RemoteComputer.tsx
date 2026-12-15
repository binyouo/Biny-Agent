/**
 * 远程窗口的「电脑」页：看另一台电脑的整个桌面并用本机鼠标键盘操作，或只看那台 Biny 正在操作的窗口。
 * 整个桌面要对方电脑上允许后才能操作；正在看时改清晰度、声音或窗口大小只调整画面，不重新征求同意。
 * 实时画面连通前先显示逐帧截图，连通后操作走数据通道；没有数据通道时经加密通道发送，光标移动与滚动合并后约每 50 毫秒发一次。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RemoteHostConnection, RemoteScreenPush } from "../../../../remote/client.js";
import type { RemoteScreenInput, RemoteScreenQuality, RemoteScreenView } from "../../../../remote/screen.js";
import { LiveReceiver } from "./liveReceiver.js";
import { keyInput, pictureRatio, pictureView, wheelScroll } from "./screenInput.js";
import { NativeSelect } from "../components/NativeSelect.js";

type Target = "desktop" | "agent";
type Phase = { kind: "idle" } | { kind: "starting" } | { kind: "streaming" } | { kind: "ended"; text: string } | { kind: "failed"; text: string };
interface LiveStats { codec: string; fps: number; kbps: number; rttMs: number; width: number; height: number }

const qualities: Array<{ value: RemoteScreenQuality; title: string }> = [
  { value: "original", title: "原画（最高 4K · 30 帧）" },
  { value: "hd", title: "1080p · 30 帧" },
  { value: "smooth", title: "流畅优先（720p · 60 帧）" }
];
const relayFlushMs = 50;
const viewSettleMs = 400;

function message(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

function endText(reason: unknown): string {
  switch (reason) {
    case "stopped_on_computer": return "电脑上点了停止。";
    case "phone_inactive": return "长时间没有响应，已结束。";
    case "agent_window_gone": return "Biny 已经不再操作这个窗口。";
    case "capture_failed": return "电脑上截取不了画面，请检查「屏幕录制」授权。";
    default: return "画面已结束。";
  }
}

export function RemoteComputer({ connection }: { connection?: RemoteHostConnection }): React.JSX.Element {
  const [target, setTarget] = useState<Target>("desktop");
  const [quality, setQuality] = useState<RemoteScreenQuality>("hd");
  const [audio, setAudio] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const [label, setLabel] = useState("");
  const [image, setImage] = useState<string>();
  const [stream, setStream] = useState<MediaStream>();
  const [live, setLive] = useState(false);
  const [stats, setStats] = useState<LiveStats>();
  const [notice, setNotice] = useState<string>();
  const stage = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const picture = useRef<HTMLImageElement>(null);
  const keys = useRef<HTMLTextAreaElement>(null);
  /** 每次开始、停止或断线加一；旧会话的回复与信令据此丢弃。 */
  const session = useRef(0);
  const view = useRef<RemoteScreenView>(undefined);
  const latest = useRef({ connection, phase, live, controlling: false });
  const relay = useRef<{ move?: RemoteScreenInput; scroll?: { x: number; y: number; dx: number; dy: number }; timer?: ReturnType<typeof setTimeout> }>({});
  const wheel = useRef({ dx: 0, dy: 0 });
  const pressed = useRef<{ right: boolean; clicks: number }>(undefined);
  const noticeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const viewTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const active = phase.kind === "starting" || phase.kind === "streaming";
  const controlling = target === "desktop" && phase.kind === "streaming";
  useLayoutEffect(() => { latest.current = { connection, phase, live, controlling }; });

  const showNotice = useCallback((text: string): void => {
    setNotice(text);
    clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(undefined), 4000);
  }, []);

  const request = useCallback(async <T,>(input: Parameters<RemoteHostConnection["request"]>[0]): Promise<T> => {
    const current = latest.current.connection;
    if (!current) throw new Error("与电脑的连接断开了。");
    return await current.request<T>(input);
  }, []);

  const receiver = useRef<LiveReceiver>(undefined);
  // 实时画面断开时回到逐帧截图，电脑随即恢复发送。
  const endLive = useCallback((): void => {
    receiver.current?.close();
    setLive(false);
    setStream(undefined);
    setStats(undefined);
  }, []);
  useEffect(() => {
    const created = new LiveReceiver({
      stream: next => setStream(next),
      connected: () => { setLive(true); setPhase(value => value.kind === "starting" ? { kind: "streaming" } : value); },
      failed: endLive,
      candidate: candidate => { void request({ method: "screen.rtc.ice", candidate }).catch(() => undefined); }
    });
    receiver.current = created;
    return () => {
      created.close();
      receiver.current = undefined;
    };
  }, [endLive, request]);

  const receive = useCallback((push: RemoteScreenPush): void => {
    if (push.t === "screen") {
      const frame = push as { seq: number; label?: unknown; image?: { mimeType?: unknown; dataBase64?: unknown } };
      if (typeof frame.image?.dataBase64 !== "string") return;
      setImage(`data:${typeof frame.image.mimeType === "string" ? frame.image.mimeType : "image/jpeg"};base64,${frame.image.dataBase64}`);
      if (typeof frame.label === "string") setLabel(frame.label);
      setPhase(value => value.kind === "starting" ? { kind: "streaming" } : value);
      void request({ method: "screen.ack", seq: frame.seq }).catch(() => undefined);
    } else if (push.t === "screen.end") {
      session.current++;
      endLive();
      setPhase({ kind: "ended", text: endText(push.reason) });
    } else if (push.t === "screen.notice") {
      showNotice(push.message);
    } else if (push.t === "rtc") {
      if (push.kind === "offer" && typeof push.sdp === "string") {
        const mine = session.current;
        const servers = Array.isArray(push.iceServers) ? push.iceServers as RTCIceServer[] : [];
        // 实时画面建不起来时继续看截图帧；电脑那边超时后也会自行放弃。
        receiver.current?.answer(push.sdp, servers)
          .then(sdp => mine === session.current ? request({ method: "screen.rtc.answer", sdp }) : undefined)
          .catch(() => { if (mine === session.current) endLive(); });
      } else if (push.kind === "state" && (push.state === "closed" || push.state === "failed")) {
        endLive();
      } else if (push.kind === "stats" && push.stats && typeof push.stats === "object") {
        const value = push.stats as Partial<LiveStats>;
        setStats({ codec: String(value.codec ?? ""), fps: Number(value.fps ?? 0), kbps: Number(value.kbps ?? 0), rttMs: Number(value.rttMs ?? 0), width: Number(value.width ?? 0), height: Number(value.height ?? 0) });
      }
    }
  }, [endLive, request, showNotice]);

  useEffect(() => connection?.onScreen(receive), [connection, receive]);

  // 换了连接（断线重连或换线路）时，电脑上的画面已随旧通道结束。
  const seen = useRef(connection);
  useEffect(() => {
    if (seen.current === connection) return;
    seen.current = connection;
    session.current++;
    endLive();
    setPhase(value => value.kind === "starting" || value.kind === "streaming" ? { kind: "ended", text: "与电脑的连接断开了。" } : value);
  }, [connection, endLive]);

  // 离开这一页时结束画面，电脑随即撤掉「正在查看」的提示。
  useEffect(() => () => {
    session.current++;
    clearTimeout(relay.current.timer);
    clearTimeout(noticeTimer.current);
    clearTimeout(viewTimer.current);
    const { connection: current, phase: last } = latest.current;
    if (last.kind === "starting" || last.kind === "streaming") void current?.request({ method: "screen.stop" }).catch(() => undefined);
  }, []);

  const start = async (next: Target): Promise<void> => {
    if (!connection) return;
    const mine = ++session.current;
    setTarget(next);
    endLive();
    setImage(undefined);
    setNotice(undefined);
    setPhase({ kind: "starting" });
    try {
      // 电脑支持时先发截图帧，同时在后台建立实时画面，连通后自动换过去。
      const started = await connection.request<{ label: string }>({ method: "screen.start", target: next, quality, view: view.current, rtc: connection.screenRtc ? { audio } : undefined });
      if (mine !== session.current) return;
      setLabel(started.label);
      setPhase(value => value.kind === "starting" ? { kind: "streaming" } : value);
    } catch (error) {
      if (mine === session.current) setPhase({ kind: "failed", text: message(error, "无法查看电脑画面。") });
    }
  };

  // 正在看时换目标立即重新开始；没在看时只选中，等点「开始」。
  const choose = (next: Target): void => {
    if (active && next !== target) void start(next);
    else if (!active) setTarget(next);
  };

  const stop = (): void => {
    session.current++;
    endLive();
    setImage(undefined);
    setPhase({ kind: "idle" });
    if (active) void request({ method: "screen.stop" }).catch(() => undefined);
  };

  const changeQuality = (next: RemoteScreenQuality): void => {
    setQuality(next);
    if (phase.kind === "streaming") void request({ method: "screen.update", quality: next }).catch(error => showNotice(message(error, "调整清晰度失败。")));
  };

  // 换声音要让电脑重新采集，期间先看逐帧画面。
  const changeAudio = (next: boolean): void => {
    setAudio(next);
    if (phase.kind !== "streaming" || !connection?.screenRtc) return;
    endLive();
    void request({ method: "screen.update", audio: next }).catch(error => showNotice(message(error, "切换声音失败。")));
  };

  const pictureSize = (): { width: number; height: number } | undefined => {
    const media = video.current;
    if (media && media.videoWidth > 0) return { width: media.videoWidth, height: media.videoHeight };
    const still = picture.current;
    return still && still.naturalWidth > 0 ? { width: still.naturalWidth, height: still.naturalHeight } : undefined;
  };

  // 窗口大小变了：停下来 0.4 秒后再告诉电脑画面实际占用的像素，免得拖动窗口时反复调整。
  const reportView = useCallback((): void => {
    const box = stage.current?.getBoundingClientRect();
    const size = pictureSize();
    const next = box && size ? pictureView(box, size, window.devicePixelRatio || 1) : undefined;
    if (!next || (view.current?.w === next.w && view.current.h === next.h)) return;
    view.current = next;
    clearTimeout(viewTimer.current);
    viewTimer.current = setTimeout(() => {
      const { phase: now, live: isLive, connection: current } = latest.current;
      if (now.kind === "streaming" && (isLive || current?.screenRtc)) void current?.request({ method: "screen.update", view: next }).catch(() => undefined);
    }, viewSettleMs);
  }, []);

  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    const observer = new ResizeObserver(reportView);
    observer.observe(element);
    return () => observer.disconnect();
  }, [reportView]);

  useEffect(() => {
    if (video.current) video.current.srcObject = stream ?? null;
  }, [stream]);

  const flushRelay = useCallback((): void => {
    const pending = relay.current;
    clearTimeout(pending.timer);
    pending.timer = undefined;
    const events = [pending.move, pending.scroll && { kind: "scroll" as const, ...pending.scroll }].filter((event): event is RemoteScreenInput => event !== undefined);
    pending.move = undefined;
    pending.scroll = undefined;
    for (const event of events) void request({ method: "screen.input", event }).catch(error => showNotice(message(error, "操作没有送达。")));
  }, [request, showNotice]);

  /** motion：悬停时的光标移动，丢一次无妨，只要最新位置；按住鼠标时的拖动要有序送达。 */
  const send = useCallback((event: RemoteScreenInput, motion = false): void => {
    if (!latest.current.controlling) return;
    if (latest.current.live && receiver.current?.send(event, motion)) return;
    const pending = relay.current;
    if (event.kind === "move" || event.kind === "scroll") {
      if (event.kind === "move") pending.move = event;
      else pending.scroll = { x: event.x, y: event.y, dx: Math.max(-2000, Math.min(2000, (pending.scroll?.dx ?? 0) + event.dx)), dy: Math.max(-2000, Math.min(2000, (pending.scroll?.dy ?? 0) + event.dy)) };
      pending.timer ??= setTimeout(flushRelay, relayFlushMs);
      return;
    }
    // 点按与按键自带位置：先送出排在前面的滚动，丢掉还没发的光标移动，保持先后顺序。
    pending.move = undefined;
    flushRelay();
    void request({ method: "screen.input", event }).catch(error => showNotice(message(error, "操作没有送达。")));
  }, [flushRelay, request, showNotice]);

  const pointAt = (clientX: number, clientY: number, clamp = false): { x: number; y: number } | undefined => {
    const box = stage.current?.getBoundingClientRect();
    const size = pictureSize();
    return box && size ? pictureRatio({ x: clientX - box.left, y: clientY - box.top }, box, size, clamp) : undefined;
  };

  const onMouseDown = (event: React.MouseEvent): void => {
    if (!controlling || (event.button !== 0 && event.button !== 2)) return;
    event.preventDefault();
    keys.current?.focus();
    const point = pointAt(event.clientX, event.clientY);
    if (!point) return;
    // Control+点按在 Mac 上就是右键。
    const right = event.button === 2 || event.ctrlKey;
    const clicks = Math.min(3, Math.max(1, event.detail));
    pressed.current = { right, clicks };
    send({ kind: "down", ...point, button: right ? "right" : undefined, clicks });
    const move = (next: MouseEvent): void => {
      const at = pointAt(next.clientX, next.clientY, true);
      if (at) send({ kind: "move", ...at });
    };
    const up = (next: MouseEvent): void => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      const held = pressed.current;
      pressed.current = undefined;
      const at = pointAt(next.clientX, next.clientY, true);
      if (held && at) send({ kind: "up", ...at, button: held.right ? "right" : undefined, clicks: held.clicks });
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  const onMouseMove = (event: React.MouseEvent): void => {
    if (!controlling || pressed.current) return;
    const point = pointAt(event.clientX, event.clientY);
    if (point) send({ kind: "move", ...point }, true);
  };

  // React 的滚轮监听是被动的，不能阻止页面滚动；直接挂在画面上。
  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    const onWheel = (event: WheelEvent): void => {
      if (!latest.current.controlling) return;
      event.preventDefault();
      const box = element.getBoundingClientRect();
      const size = pictureSize();
      const point = size ? pictureRatio({ x: event.clientX - box.left, y: event.clientY - box.top }, box, size, true) : undefined;
      if (!point) return;
      const delta = wheelScroll(event, box.height);
      const total = wheel.current;
      total.dx += delta.dx;
      total.dy += delta.dy;
      const dx = Math.trunc(total.dx);
      const dy = Math.trunc(total.dy);
      total.dx -= dx;
      total.dy -= dy;
      if (dx || dy) send({ kind: "scroll", ...point, dx: Math.max(-2000, Math.min(2000, dx)), dy: Math.max(-2000, Math.min(2000, dy)) });
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [send]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (!controlling || event.nativeEvent.isComposing || event.key === "Process") return;
    const input = keyInput(event);
    if (!input) return;
    event.preventDefault();
    send(input);
  };

  // 可打印字符与输入法上屏的文字从输入框读出后作为文字发送，输入框随即清空。
  const sendTyped = (): void => {
    const box = keys.current;
    if (!box?.value) return;
    const text = box.value;
    box.value = "";
    if (controlling) send({ kind: "text", text: text.slice(0, 2000) });
  };

  const onPaste = (event: React.ClipboardEvent): void => {
    event.preventDefault();
    const text = event.clipboardData.getData("text/plain");
    if (controlling && text) send({ kind: "paste", text: text.slice(0, 100_000) });
  };

  const fullscreen = (): void => { void stage.current?.requestFullscreen().catch(() => undefined); };

  const hasPicture = live ? stream !== undefined : image !== undefined;
  const status = phase.kind === "starting" ? (target === "desktop" ? "正在等电脑上允许远程控制…" : "正在打开画面…")
    : phase.kind === "ended" || phase.kind === "failed" ? phase.text
      : phase.kind === "idle" ? (target === "desktop" ? "查看并控制这台电脑的整个桌面，需要电脑上允许。" : "查看 Biny 正在操作的窗口，只能看不能操作。")
        : !hasPicture ? "正在接收画面…" : undefined;
  const rate = live && stats ? `${stats.width}×${stats.height} · ${stats.fps} 帧 · ${(stats.kbps / 1000).toFixed(1)} Mbps · ${stats.codec}${stats.rttMs ? ` · ${stats.rttMs} ms` : ""}`
    : phase.kind === "streaming" && hasPicture ? "逐帧截图" : "";

  return <div className="rc-computer">
    <div className="rc-computer-bar">
      <div className="rc-segment" role="group" aria-label="查看内容">
        <button type="button" aria-pressed={target === "desktop"} disabled={!connection} onClick={() => choose("desktop")}>整个桌面</button>
        <button type="button" aria-pressed={target === "agent"} disabled={!connection} onClick={() => choose("agent")}>Biny 的窗口</button>
      </div>
      <NativeSelect className="rc-select" value={quality} aria-label="清晰度" onChange={event => changeQuality(event.target.value as RemoteScreenQuality)}>
        {qualities.map(item => <option key={item.value} value={item.value}>{item.title}</option>)}
      </NativeSelect>
      {connection?.screenRtc ? <label className="rc-check"><input type="checkbox" checked={audio} onChange={event => changeAudio(event.target.checked)} />电脑声音</label> : null}
      <span className="rc-computer-spacer" />
      {active ? <>
        <button type="button" className="rc-button rc-ghost" disabled={!hasPicture} onClick={fullscreen}>全屏</button>
        <button type="button" className="rc-button" onClick={stop}>停止</button>
      </> : <button type="button" className="rc-button rc-primary" disabled={!connection} onClick={() => void start(target)}>{phase.kind === "idle" ? "开始" : "重新开始"}</button>}
    </div>
    <div ref={stage} className={`rc-stage${controlling ? " rc-stage-control" : ""}`} onMouseDown={onMouseDown} onMouseMove={onMouseMove} onContextMenu={event => event.preventDefault()}>
      <video ref={video} autoPlay playsInline hidden={!live || !stream} onResize={reportView} />
      {!live && image ? <img ref={picture} src={image} alt={label || "电脑画面"} draggable={false} onLoad={reportView} /> : null}
      {status ? <p className="rc-stage-status">{status}</p> : null}
      {notice ? <p className="rc-stage-notice" role="status">{notice}</p> : null}
      <textarea ref={keys} className="rc-keys" aria-label="发送到电脑的键盘输入" tabIndex={-1} autoComplete="off" spellCheck={false}
        onKeyDown={onKeyDown} onInput={event => { if (!(event.nativeEvent as InputEvent).isComposing) sendTyped(); }} onCompositionEnd={sendTyped} onPaste={onPaste} />
    </div>
    <div className="rc-computer-foot rc-muted rc-small">
      <span>{label}{label && rate ? " · " : ""}{rate}</span>
      {controlling ? <span>点画面后可直接打字；Command+Tab 等系统快捷键仍作用在本机。</span> : null}
    </div>
  </div>;
}
