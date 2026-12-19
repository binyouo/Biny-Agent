/**
 * 侧栏顶部的个人助手（Biny）：只有圆底里的人物，当前状态写在悬停提示和无障碍名称里。
 *
 * 作息、活动和情绪由主进程算好推过来（personalPresence.ts），这里只补「在听」——正在给它打字。人物怎么动见 `../mascot/`。
 * 第一帧画好之前、以及没有 WebGL 时显示静态立绘；窗口隐藏或头像不在视口内时停画，系统减弱动态效果时只在状态变化时画一张静止的。
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { personalPresenceText, restingPresence, type PersonalPresence } from "../../../../runtime/personalPresence.js";
import type { MascotStage } from "../mascot/stage.js";
import type { MascotState } from "../mascot/pose.js";
import { isPersonalTyping, subscribePersonalTyping } from "./personal/personalTyping.js";

const portrait = new URL("../assets/mascot/portrait.webp", import.meta.url).href;
/** 画布宽度是圆盘直径的 1.0889 倍，高宽比 1410:1470，与 biny.css 的 .biny-mascot-stage 一致。 */
const stageRatio = 1410 / 1470;
const frameSeconds = 1 / 30;
/** 静止待机时降低刷新频率，减少空闲 GPU/CPU 占用。 */
const idleFrameSeconds = 1 / 20;
/** 睡着时动作很慢，少画几帧。 */
const sleepFrameSeconds = 1 / 12;
/** 指针在这个距离以内时注视方向随距离线性变化，更远就只看方向。 */
const gazeReach = 160;
/** 「没做成」至少让人看见这么久再收起。 */
const failureSeenMs = 6_000;

function usePersonalPresence(active: boolean): MascotState {
  const [presence, setPresence] = useState<PersonalPresence>(restingPresence);
  const typing = useSyncExternalStore(subscribePersonalTyping, isPersonalTyping, () => false);
  useEffect(() => {
    let pushed = false;
    const unsubscribe = window.biny.onPersonalPresence((next) => { pushed = true; setPresence(next); });
    // 读到的结果可能晚于推送；头像读不到状态时保持平静的样子。
    void window.biny.personalPresence().then((next) => { if (!pushed) setPresence(next); }, () => undefined);
    return () => { pushed = true; unsubscribe(); };
  }, []);
  const failed = presence.act === "fail";
  useEffect(() => {
    if (!active || !failed) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => { if (document.hasFocus()) void window.biny.personalPresenceSeen().catch(() => undefined); }, failureSeenMs);
    };
    start();
    window.addEventListener("focus", start);
    return () => { clearTimeout(timer); window.removeEventListener("focus", start); };
  }, [active, failed]);
  const listening = typing && (presence.act === "idle" || presence.act === "music" || presence.act === "done" || presence.act === "fail");
  return listening ? { ...presence, act: "listen" } : presence;
}

export function PersonalMascot({ active, visible = true, onOpen }: { active: boolean; visible?: boolean; onOpen(): void }): React.JSX.Element {
  const state = usePersonalPresence(active);
  const text = personalPresenceText(state);
  const label = text ? `Biny，${text}` : "Biny";
  return (
    <button
      aria-current={active ? "page" : undefined}
      aria-label={label}
      className={`biny-sidebar-mascot${active ? " is-active" : ""}`}
      onClick={onOpen}
      title={label}
      type="button"
    >
      <MascotFigure state={state} shown={visible} />
    </button>
  );
}

function MascotFigure({ state, shown }: { state: MascotState; shown: boolean }): React.JSX.Element {
  const rootRef = useRef<HTMLSpanElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef(state);
  const shownRef = useRef(shown);
  const wakeRef = useRef<() => void>(undefined);

  useEffect(() => {
    stateRef.current = state;
    wakeRef.current?.();
  }, [state]);

  useEffect(() => {
    shownRef.current = shown;
    wakeRef.current?.();
  }, [shown]);

  useEffect(() => {
    const root = rootRef.current;
    const canvas = canvasRef.current;
    if (!root || !canvas) return;
    let disposed = false;
    let dispose = (): void => undefined;
    void (async () => {
      const [{ loadMascotArt }, { MascotStage }, { MascotActor }] = await Promise.all([import("../mascot/assets.js"), import("../mascot/stage.js"), import("../mascot/actor.js")]);
      const art = await loadMascotArt();
      if (disposed) return;
      const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
      let stage: MascotStage | undefined = new MascotStage(canvas, art);
      const actor = new MascotActor(Math.random() * 20);
      let intersecting = true;
      let frame = 0;
      let nextTimer: ReturnType<typeof setTimeout> | undefined;
      let last = 0;
      let cachedWidth = canvas.clientWidth;
      let cachedRect: DOMRect | undefined;
      const invalidateRect = (): void => { cachedRect = undefined; };
      const targetIntervalSeconds = (): number => {
        const current = stateRef.current;
        if (current.vital === "sleeping") return sleepFrameSeconds;
        if (current.act === "idle" && current.mood === "calm") return idleFrameSeconds;
        return frameSeconds;
      };
      const scheduleNext = (delayMs: number): void => {
        if (frame || nextTimer !== undefined) return;
        if (delayMs <= 4) {
          frame = requestAnimationFrame(draw);
        } else {
          // 用定时器跳过无需重绘的刷新周期，避免在 120Hz 屏幕上空转 rAF。
          nextTimer = setTimeout(() => {
            nextTimer = undefined;
            if (!disposed && !frame) frame = requestAnimationFrame(draw);
          }, delayMs);
        }
      };
      const draw = (now: number): void => {
        frame = 0;
        if (!stage || !intersecting || !shownRef.current || document.hidden) return;
        const still = motion.matches;
        const interval = targetIntervalSeconds();
        const elapsed = last ? (now - last) / 1000 : interval;
        if (!still && elapsed < interval - 0.002) {
          scheduleNext(Math.max(4, Math.round((interval - elapsed) * 1000)));
          return;
        }
        last = now;
        const cssWidth = cachedWidth || canvas.clientWidth;
        const width = Math.round(cssWidth * Math.max(2, window.devicePixelRatio));
        const height = Math.round(width * stageRatio);
        if (width === 0) return;
        if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
        try {
          stage.draw(actor.frame(stateRef.current, now / 1000, Math.min(0.25, Math.max(0.001, elapsed)), still));
        } catch {
          // 显卡重置会丢掉上下文；退回静态立绘，不为装饰反复重建。
          stage.dispose();
          stage = undefined;
          delete root.dataset.live;
          return;
        }
        root.dataset.live = "true";
        if (!still) scheduleNext(Math.round(targetIntervalSeconds() * 1000));
      };
      const wake = (): void => {
        if (nextTimer !== undefined) { clearTimeout(nextTimer); nextTimer = undefined; }
        if (!intersecting || !shownRef.current || document.hidden) {
          if (frame) { cancelAnimationFrame(frame); frame = 0; }
          return;
        }
        if (!frame) frame = requestAnimationFrame(draw);
      };
      const onPointerMove = (event: PointerEvent): void => {
        if (!intersecting || !shownRef.current || document.hidden) return;
        const rect = cachedRect ?? (cachedRect = root.getBoundingClientRect());
        const x = event.clientX - rect.left - rect.width / 2;
        const y = event.clientY - rect.top - rect.height / 2;
        const reach = Math.max(Math.hypot(x, y), gazeReach);
        actor.lookAt({ x: x / reach, y: y / reach }, performance.now() / 1000);
      };
      const onPointerOut = (event: MouseEvent): void => { if (!event.relatedTarget) actor.lookAt(undefined, 0); };
      const onTap = (): void => actor.tap(stateRef.current.vital, performance.now() / 1000);
      const observer = new IntersectionObserver(([entry]) => { intersecting = entry?.isIntersecting ?? true; invalidateRect(); wake(); });
      observer.observe(root);
      const resizeObserver = typeof ResizeObserver === "function"
        ? new ResizeObserver(() => { cachedWidth = canvas.clientWidth; invalidateRect(); wake(); })
        : undefined;
      resizeObserver?.observe(canvas);
      root.addEventListener("click", onTap);
      window.addEventListener("pointermove", onPointerMove, { passive: true });
      window.addEventListener("mouseout", onPointerOut);
      window.addEventListener("resize", invalidateRect, { passive: true });
      document.addEventListener("visibilitychange", wake);
      motion.addEventListener("change", wake);
      wakeRef.current = wake;
      wake();
      dispose = () => {
        cancelAnimationFrame(frame);
        if (nextTimer !== undefined) clearTimeout(nextTimer);
        observer.disconnect();
        resizeObserver?.disconnect();
        root.removeEventListener("click", onTap);
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("mouseout", onPointerOut);
        window.removeEventListener("resize", invalidateRect);
        document.removeEventListener("visibilitychange", wake);
        motion.removeEventListener("change", wake);
        wakeRef.current = undefined;
        stage?.dispose();
        stage = undefined;
      };
    })().catch((error: unknown) => { console.warn("[Mascot]", error); });
    return () => {
      disposed = true;
      dispose();
    };
  }, []);

  return (
    <span aria-hidden="true" className="biny-mascot" ref={rootRef}>
      <span className="biny-mascot-disc"><img alt="" draggable={false} src={portrait} /></span>
      <canvas className="biny-mascot-stage" ref={canvasRef} />
    </span>
  );
}
