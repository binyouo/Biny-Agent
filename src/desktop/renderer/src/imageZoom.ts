export interface Box { left: number; top: number; width: number; height: number }

export function boxTransform(layout: Box, target: Box, fit: "fill" | "cover"): string {
  const dx = target.left + target.width / 2 - (layout.left + layout.width / 2);
  const dy = target.top + target.height / 2 - (layout.top + layout.height / 2);
  let sx = target.width / layout.width;
  let sy = target.height / layout.height;
  if (fit === "cover") sx = sy = Math.max(sx, sy);
  return `translate(${round(dx)}px, ${round(dy)}px) scale(${round(sx)}, ${round(sy)})`;
}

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

export function layoutBox(element: HTMLElement): DOMRect {
  const inline = element.style.transform;
  element.style.transform = "none";
  const rect = element.getBoundingClientRect();
  element.style.transform = inline;
  return rect;
}

export function zoomTiming(keyboard: boolean): { duration: number; easing: string } {
  return { duration: keyboard ? 280 : 360, easing: "cubic-bezier(.32, .72, 0, 1)" };
}

export function canAnimate(): boolean {
  return typeof document !== "undefined" && typeof document.documentElement.animate === "function";
}

export function prefersReducedMotion(): boolean {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

export function visibleBox(element: HTMLElement | null | undefined): DOMRect | undefined {
  if (!element?.isConnected) return undefined;
  const rect = element.getBoundingClientRect();
  if (!rect.width || !rect.height) return undefined;
  if (rect.bottom < 0 || rect.top > window.innerHeight || rect.right < 0 || rect.left > window.innerWidth) return undefined;
  return rect;
}
