/**
 * 缩略图与大图预览之间的放大与缩回。
 *
 * 大图在最终布局里就位后，用 transform 从缩略图的位置和尺寸展开；关闭时从当前帧缩回同一张缩略图，
 * 缩略图在移动期间隐藏，交接回真实元素时没有重影。不支持 Web Animations 的环境直接切换状态。
 */
export interface Box { left: number; top: number; width: number; height: number }

/**
 * transform-origin 为中心时，把 `layout` 盒变成 `target` 盒的 transform。
 * `cover` 等比放大到盖住目标，配合外层裁切还原缩略图 object-fit: cover 的取景。
 */
export function boxTransform(layout: Box, target: Box, fit: "fill" | "cover"): string {
  const dx = target.left + target.width / 2 - (layout.left + layout.width / 2);
  const dy = target.top + target.height / 2 - (layout.top + layout.height / 2);
  let sx = target.width / layout.width;
  let sy = target.height / layout.height;
  if (fit === "cover") sx = sy = Math.max(sx, sy);
  return `translate(${round(dx)}px, ${round(dy)}px) scale(${round(sx)}, ${round(sy)})`;
}

/**
 * 弹窗外框等比缩放到盖住缩略图，再只露出与缩略图同尺寸的居中区域：起始帧与缩略图的取景一致，内容不变形。
 * clip-path 在缩放前的坐标里生效，所以裁切尺寸和圆角都要除以缩放比例。
 */
export function coverFrame(frame: Box, target: Box, radius: number): { transform: string; clipPath: string } {
  const scale = Math.max(target.width / frame.width, target.height / frame.height);
  const x = (frame.width - target.width / scale) / 2;
  const y = (frame.height - target.height / scale) / 2;
  return {
    transform: boxTransform(frame, target, "cover"),
    clipPath: `inset(${round(y)}px ${round(x)}px ${round(y)}px ${round(x)}px round ${round(radius / scale)}px)`
  };
}

const round = (value: number): number => Math.round(value * 1000) / 1000;

/** 不带内联 transform 的布局盒；调用前先取消元素上在跑的补间，否则读到的是补间中的位置。 */
export function layoutBox(element: HTMLElement): DOMRect {
  const inline = element.style.transform;
  element.style.transform = "none";
  const rect = element.getBoundingClientRect();
  element.style.transform = inline;
  return rect;
}

/** 桌面端全屏展开取手机端时长的约三分之二，键盘触发再短一些。 */
export function zoomTiming(keyboard: boolean): { duration: number; easing: string } {
  return { duration: keyboard ? 280 : 360, easing: "cubic-bezier(.32, .72, 0, 1)" };
}

/** 运行环境是否支持 Web Animations；测试用的 DOM 实现没有时直接切换状态。 */
export function canAnimate(): boolean {
  return typeof document !== "undefined" && typeof document.documentElement.animate === "function";
}

export function prefersReducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/** 可见的缩略图位置；已卸载、被收起或滚出窗口时返回 undefined，由调用方改用淡入淡出。 */
export function visibleBox(element: HTMLElement | null | undefined): DOMRect | undefined {
  if (!element?.isConnected) return undefined;
  const rect = element.getBoundingClientRect();
  if (!rect.width || !rect.height) return undefined;
  if (rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth) return undefined;
  return rect;
}
