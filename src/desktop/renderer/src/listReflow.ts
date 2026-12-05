import { useLayoutEffect, useRef, type RefObject } from "react";

export interface ReflowPoint { x: number; y: number }
export type ReflowMove =
  | { key: string; kind: "move" | "fly"; dx: number; dy: number }
  | { key: string; kind: "enter" };

export function planReflow(
  before: ReadonlyMap<string, ReflowPoint>,
  after: ReadonlyMap<string, ReflowPoint>,
  sources: ReadonlyMap<string, string>
): ReflowMove[] {
  const moves: ReflowMove[] = [];
  for (const [key, point] of after) {
    const previous = before.get(key);
    if (previous) {
      const dx = previous.x - point.x;
      const dy = previous.y - point.y;
      if (Math.abs(dx) >= 0.5 || Math.abs(dy) >= 0.5) moves.push({ key, kind: "move", dx, dy });
      continue;
    }
    const source = sources.get(key);
    const origin = source === undefined ? undefined : before.get(source);
    moves.push(origin ? { key, kind: "fly", dx: origin.x - point.x, dy: origin.y - point.y } : { key, kind: "enter" });
  }
  return moves;
}

const ANIMATION_ID = "list-reflow";
const ARM_TTL_MS = 1500;

function measure(container: HTMLElement): { points: Map<string, ReflowPoint>; elements: Map<string, HTMLElement> } {
  const box = container.getBoundingClientRect();
  const points = new Map<string, ReflowPoint>();
  const elements = new Map<string, HTMLElement>();
  for (const element of container.querySelectorAll<HTMLElement>("[data-reflow-key]")) {
    const key = element.dataset.reflowKey!;
    if (elements.has(key)) continue;
    const rect = element.getBoundingClientRect();
    if (!rect.width && !rect.height) continue;
    elements.set(key, element);
    points.set(key, { x: rect.left - box.left + container.scrollLeft, y: rect.top - box.top + container.scrollTop });
  }
  return { points, elements };
}

export function useListReflow(container: RefObject<HTMLElement | null>): { arm(): void } {
  const pending = useRef<{ points: Map<string, ReflowPoint>; expires: number } | undefined>(undefined);

  const arm = (): void => {
    const element = container.current;
    if (element) pending.current = { points: measure(element).points, expires: performance.now() + ARM_TTL_MS };
  };

  useLayoutEffect(() => {
    const armed = pending.current;
    const root = container.current;
    if (!armed || !root) return;
    if (performance.now() > armed.expires) { pending.current = undefined; return; }
    for (const element of root.querySelectorAll<HTMLElement>("[data-reflow-key]")) {
      for (const animation of element.getAnimations?.() ?? []) if (animation.id === ANIMATION_ID) animation.cancel();
    }
    const { points, elements } = measure(root);
    const sources = new Map<string, string>();
    for (const [key, element] of elements) if (element.dataset.reflowSource) sources.set(key, element.dataset.reflowSource);
    const moves = planReflow(armed.points, points, sources);
    if (!moves.some((move) => move.kind !== "enter")) return;
    pending.current = undefined;

    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const top = root.scrollTop - root.clientHeight;
    const bottom = root.scrollTop + root.clientHeight * 2;
    for (const move of moves) {
      const element = elements.get(move.key);
      const point = points.get(move.key);
      if (!element || !point || typeof element.animate !== "function") continue;
      const from = move.kind === "enter" ? point.y : point.y + move.dy;
      if (Math.max(from, point.y) < top || Math.min(from, point.y) > bottom) continue;
      if (move.kind === "enter" || (reduced && move.kind === "fly")) {
        element.animate([{ opacity: 0 }, { opacity: 1 }], reduced
          ? { duration: 150, easing: "ease-out", id: ANIMATION_ID }
          : { delay: 120, duration: 140, easing: "ease-out", fill: "backwards", id: ANIMATION_ID });
        continue;
      }
      if (reduced) continue;
      const offset = `translate(${move.dx}px, ${move.dy}px)`;
      element.animate(move.kind === "fly"
        ? [{ transform: offset, position: "relative", zIndex: 2 }, { transform: "none", position: "relative", zIndex: 2 }]
        : [{ transform: offset }, { transform: "none" }],
      { duration: move.kind === "fly" ? 300 : 240, easing: "ease-in-out", id: ANIMATION_ID });
    }
  });

  return { arm };
}
