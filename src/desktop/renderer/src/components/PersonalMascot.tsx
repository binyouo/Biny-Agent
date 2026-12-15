/**
 * 侧栏顶部的个人助手（Biny）头像：去掉白底的透明立绘上叠两只眼的分层，眼睛和头部跟着指针看，隔几秒眨一次眼。
 *
 * 立绘和眼睛分层都由 `build/icon-source.png` 切出（坐标是原稿像素），立绘圆盘里只画角色，周围露出侧栏底色。
 * 眼白带眼睛开口的 alpha，同时作为整只眼的遮罩；虹膜在开口里平移，眼睑是皮肤色，眨眼时从上往下盖住开口，
 * 原稿的上睫毛留在立绘里。换原稿时这些分层要一起重切。
 * 动画只写 CSS 变量和 data 属性，不触发 React 渲染；系统减弱动态效果、窗口隐藏或头像不在视口内时都不动。
 */
import { useEffect, useRef } from "react";

const portrait = new URL("../assets/mascot/portrait.webp", import.meta.url).href;
const SOURCE_SIZE = 1254;
/** 虹膜最大平移（原稿像素）：横向够看到眼角，纵向只露出一点下方眼白。 */
const IRIS_RANGE = { x: 18, y: 7 };
/** 指针在这个距离以内时注视方向随距离线性变化，更远就只看方向。 */
const GAZE_REACH = 240;
const STIFFNESS = 170;
const DAMPING = 20;

const EYES = [
  { name: "left", box: [392, 570, 170, 114], white: new URL("../assets/mascot/eye-left-white.png", import.meta.url).href, iris: new URL("../assets/mascot/eye-left-iris.png", import.meta.url).href, lid: new URL("../assets/mascot/eye-left-lid.png", import.meta.url).href },
  { name: "right", box: [676, 570, 190, 114], white: new URL("../assets/mascot/eye-right-white.png", import.meta.url).href, iris: new URL("../assets/mascot/eye-right-iris.png", import.meta.url).href, lid: new URL("../assets/mascot/eye-right-lid.png", import.meta.url).href }
] as const;

const percent = (value: number, of: number): string => `${(value / of * 100).toFixed(3)}%`;

/** 指针相对头像中心的位移换成单位圆内的注视方向：`GAZE_REACH` 以内线性，之外保持方向、长度为 1。 */
function gazeToward(dx: number, dy: number): { x: number; y: number } {
  const scale = Math.max(Math.hypot(dx, dy), GAZE_REACH);
  return { x: dx / scale, y: dy / scale };
}

export function PersonalMascot(): React.JSX.Element {
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const pointer = { x: 0, y: 0, inside: false };
    const position = { x: 0, y: 0 };
    const velocity = { x: 0, y: 0 };
    let visible = true;
    let frame = 0;
    let last = 0;
    let blinkTimer: ReturnType<typeof setTimeout> | undefined;
    const still = (): boolean => !visible || document.hidden || (motion?.matches ?? false);

    const step = (now: number): void => {
      // rAF 的时间戳取帧开始时刻，可能早于唤醒时记下的 performance.now()。
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      let target = { x: 0, y: 0 };
      if (pointer.inside && !still()) {
        const rect = node.getBoundingClientRect();
        target = gazeToward(pointer.x - rect.left - rect.width / 2, pointer.y - rect.top - rect.height / 2);
      }
      for (const axis of ["x", "y"] as const) {
        velocity[axis] += (STIFFNESS * (target[axis] - position[axis]) - DAMPING * velocity[axis]) * dt;
        position[axis] += velocity[axis] * dt;
      }
      const settled = Math.abs(target.x - position.x) + Math.abs(target.y - position.y) < 0.002 && Math.abs(velocity.x) + Math.abs(velocity.y) < 0.01;
      if (settled) { position.x = target.x; position.y = target.y; velocity.x = 0; velocity.y = 0; }
      node.style.setProperty("--gaze-x", position.x.toFixed(4));
      node.style.setProperty("--gaze-y", position.y.toFixed(4));
      frame = settled ? 0 : requestAnimationFrame(step);
    };
    const wake = (): void => {
      if (frame) return;
      last = performance.now();
      frame = requestAnimationFrame(step);
    };
    const onPointerMove = (event: PointerEvent): void => {
      pointer.x = event.clientX;
      pointer.y = event.clientY;
      pointer.inside = true;
      if (!still()) wake();
    };
    // 指针离开窗口时回到正视。
    const onPointerOut = (event: MouseEvent): void => {
      if (event.relatedTarget) return;
      pointer.inside = false;
      wake();
    };

    const scheduleBlink = (): void => {
      blinkTimer = setTimeout(() => {
        if (still()) { scheduleBlink(); return; }
        node.dataset.blink = "true";
        blinkTimer = setTimeout(() => { delete node.dataset.blink; scheduleBlink(); }, 110);
      }, 2600 + Math.random() * 3800);
    };
    const onStillChange = (): void => {
      if (still()) delete node.dataset.blink;
      wake();
    };

    const observer = typeof IntersectionObserver === "undefined" ? undefined : new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting ?? true;
      onStillChange();
    });
    observer?.observe(node);
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("mouseout", onPointerOut);
    document.addEventListener("visibilitychange", onStillChange);
    motion?.addEventListener("change", onStillChange);
    scheduleBlink();
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(blinkTimer);
      observer?.disconnect();
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("mouseout", onPointerOut);
      document.removeEventListener("visibilitychange", onStillChange);
      motion?.removeEventListener("change", onStillChange);
    };
  }, []);

  return (
    <span aria-hidden="true" className="biny-mascot" ref={ref}>
      <span className="biny-mascot-art">
        <img alt="" draggable={false} src={portrait} />
        {EYES.map(({ name, box: [x, y, width, height], white, iris, lid }) => (
          <span
            className="biny-mascot-eye"
            key={name}
            style={{
              left: percent(x, SOURCE_SIZE), top: percent(y, SOURCE_SIZE), width: percent(width, SOURCE_SIZE), height: percent(height, SOURCE_SIZE),
              maskImage: `url("${white}")`,
              "--iris-x": percent(IRIS_RANGE.x, width), "--iris-y": percent(IRIS_RANGE.y, height)
            } as React.CSSProperties}
          >
            <img alt="" draggable={false} src={white} />
            <img alt="" className="biny-mascot-iris" draggable={false} src={iris} />
            <img alt="" className="biny-mascot-lid" draggable={false} src={lid} />
          </span>
        ))}
      </span>
    </span>
  );
}
